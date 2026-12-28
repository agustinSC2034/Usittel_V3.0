<?php
declare(strict_types=1);
namespace MiUsittel;
require_once __DIR__.'/InvoiceDocuments.php';
require_once __DIR__.'/Payments.php';
require_once __DIR__.'/Services.php';
require_once __DIR__.'/PaymentHistory.php';
require_once __DIR__.'/Wifi.php';
require_once __DIR__.'/ServiceRequests.php';
require_once __DIR__.'/Push.php';
require_once __DIR__.'/CentralChat.php';
require_once __DIR__.'/DebitRequests.php';
require_once __DIR__.'/DebitPortal.php';

function startSession(array $c,string $dir): void {
    ini_set('session.use_strict_mode','1'); ini_set('session.use_only_cookies','1'); ini_set('session.use_trans_sid','0');
    ini_set('session.gc_maxlifetime',(string)$c['max_seconds']);
    session_save_path($dir); session_name('MIUSITTEL_'.strtoupper($c['mode']));
    session_set_cookie_params(['lifetime'=>0,'path'=>sessionCookiePath(),'secure'=>(!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS']!=='off'), 'httponly'=>true,'samesite'=>'Strict']);
    session_start();
    $fingerprint=hash('sha256',json_encode([$c['mode'],$c['login_users']??[],$c['lab_users'],$c['phantom_url']??'',$c['api_user']??'',
        $c['customer_id_field']??null,$c['phantom_auth_mode']??null,'services-v3-global-login']));
    $now=time();
    if (isset($_SESSION['ida']) && (($_SESSION['config']??'')!==$fingerprint || $now-($_SESSION['last']??0)>=$c['idle_seconds'] || $now-($_SESSION['started']??0)>=$c['max_seconds'])) {
        $_SESSION=[]; session_regenerate_id(true);
    }
    $_SESSION['config']=$fingerprint;
    $_SESSION['csrf']??=bin2hex(random_bytes(32));
    if(isset($_SESSION['ida'])) $_SESSION['last']=$now;
}
function sessionCookiePath(): string {
    $path=parse_url($_SERVER['REQUEST_URI']??'/',PHP_URL_PATH);
    return is_string($path) && ($path==='/autogestion' || str_starts_with($path,'/autogestion/')) ? '/autogestion/' : '/';
}
function jsonReply(array $data,int $code=200): never {
    http_response_code($code); header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store, private'); header('Pragma: no-cache');
    echo json_encode($data,JSON_THROW_ON_ERROR|JSON_INVALID_UTF8_SUBSTITUTE); exit;
}
function body(): array {
    if(!str_starts_with($_SERVER['CONTENT_TYPE']??'','application/json')) throw new Failure('BAD_REQUEST',400);
    if((int)($_SERVER['CONTENT_LENGTH']??0)>4096) throw new Failure('BAD_REQUEST',400);
    $raw=file_get_contents('php://input',false,null,0,4097);
    if(strlen($raw)>4096) throw new Failure('BAD_REQUEST',400);
    try {$data=json_decode($raw,true,8,JSON_THROW_ON_ERROR);} catch(\JsonException) {throw new Failure('BAD_REQUEST',400);}
    if(!is_array($data) || array_is_list($data) && $data!==[]) throw new Failure('BAD_REQUEST',400);
    return $data;
}
function csrf(): void {
    $sent=$_SERVER['HTTP_X_CSRF_TOKEN']??'';
    if(!is_string($sent) || !hash_equals($_SESSION['csrf'],$sent)) throw new Failure('CSRF',403);
    if(isset($_SERVER['HTTP_ORIGIN'])) {
        $scheme=(!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS']!=='off')?'https':'http';
        if($_SERVER['HTTP_ORIGIN']!==$scheme.'://'.($_SERVER['HTTP_HOST']??'')) throw new Failure('CSRF',403);
    }
    if(($_SERVER['HTTP_SEC_FETCH_SITE']??'')==='cross-site') throw new Failure('CSRF',403);
}
function singlePayableInvoice(Phantom $ph,int $ida,array $first): ?string {
    $deadline=microtime(true)+4;
    $candidate=null;$previous=null;
    // Bound the optional background read. Incomplete or changing history falls back to Facturas.
    for($offset=0;$offset<1000 && microtime(true)<$deadline;$offset+=INVOICE_PAGE_SIZE) {
        $page=$ph->invoices($ida,$offset);
        if(!$offset && array_column($page['items'],'id')!==$first) return null;
        foreach($page['items'] as $item) {
            if($previous!==null && compareInvoiceIds($previous,$item['id'])<=0) return null;
            $previous=$item['id'];
            if($item['status']==='Pagada') continue;
            if($offset || $candidate || $item['status']!=='Pendiente') return null;
            $candidate=$item;
        }
        if(!$candidate) return null;
        if($page['endReached']) {
            $account=$ph->balance($ida);
            return $account['debt']>0 && !$account['credit'] &&
                paymentCents($candidate['amount'])===paymentCents($account['debt']) ? $candidate['id'] : null;
        }
    }
    return null;
}
function api(array $c,string $dir,Phantom $ph,string $route,?InvoiceDocumentSource $documents=null,?SiroGateway $siro=null,?PaymentHistorySource $paymentHistory=null): never {
    startSession($c,$dir);
    $method=$_SERVER['REQUEST_METHOD'];
    $expected=['bootstrap'=>'GET','login'=>'POST','logout'=>'POST','select-service'=>'POST','overview'=>'GET','invoices'=>'GET','invoice'=>'GET','invoice-document'=>'GET','payment-history'=>'GET','payment-receipt'=>'GET','payments'=>'GET','payment-create'=>'POST','payment-reconcile'=>'POST','payment-resume'=>'POST','payment-post'=>'POST'];
    $expected+=['direct-invoice'=>'GET','balance-check'=>'GET'];
    $expected+=['service-connection'=>'POST','speedtest-start'=>'POST'];
    $expected+=['wifi-prepare'=>'POST','wifi-change'=>'POST'];
    $expected+=['request-prepare'=>'POST','request-create'=>'POST','request-refresh'=>'POST','service-requests'=>'GET'];
    $expected+=['push-status'=>'GET','push-register'=>'POST','push-remove'=>'POST'];
    $expected+=['chat-entry'=>'POST','debit-status'=>'GET','debit-request'=>'POST'];
    $expected+=['debit-info'=>'POST','debit-issuer'=>'POST','debit-enroll'=>'POST','debit-cancel'=>'POST'];
    if(!isset($expected[$route])) throw new Failure('NOT_FOUND',404);
    if($method!==$expected[$route]) throw new Failure('METHOD',405);
    $allowedQuery=match($route) {'invoices'=>['offset'],'invoice','invoice-document','payment-receipt'=>['id'],default=>[]};
    if(array_diff(array_keys($_GET),$allowedQuery)) throw new Failure('BAD_REQUEST',400);
    if($route==='bootstrap') {
        $sessionIds=array_map('intval',array_column($_SESSION['authorized_services']??[],'id'));$selected=$_SESSION['selected_ida']??null;
        jsonReply(['debit_requests'=>debitEnabled($c),'mode'=>$c['mode'],'authenticated'=>isset($_SESSION['ida']),'csrf'=>$_SESSION['csrf'],
            'push_enabled'=>pushAllowed($c,(int)($_SESSION['authenticated_ida']??0)),
            'payments_enabled'=>siroServiceEnabled(siroConfig($c),$sessionIds,$selected),
            'phantom_posting_enabled'=>phantomPostingServiceEnabled(phantomPostingConfig($c),$sessionIds,$selected),
            'payment_history_enabled'=>paymentHistoryEnabledForSession(),
            'payment_history_unavailable'=>paymentHistoryUnavailableForSession(),
            'debit_enrollment'=>debitPortalEnabled($c,$selected)]+serviceSession());
    }
    if($method==='POST') csrf();
    if($route==='chat-entry') {
        if(body()!==[]) throw new Failure('BAD_REQUEST',400);
        session_write_close(); // A chat profile lookup must not hold up the rest of the portal.
        jsonReply(centralChatEntry($c,$ph));
    }
    if($route==='logout') {
        if(body()!==[]) throw new Failure('BAD_REQUEST',400);
        pushDetach($dir);
        $_SESSION=[]; session_destroy();
        $p=session_get_cookie_params(); setcookie(session_name(),'', ['expires'=>time()-3600,'path'=>$p['path'],'secure'=>$p['secure'],'httponly'=>true,'samesite'=>'Strict']);
        jsonReply(['ok'=>true]);
    }
    if($route==='login') {
        $b=body();
        if(array_diff(array_keys($b),['username','password']) || !is_string($b['username']??null) || !is_string($b['password']??null)
            || strlen($b['username'])>128 || strlen($b['password'])>512 || $b['username']==='' || $b['password']==='') throw new Failure('INVALID_CREDENTIALS',401);
        $candidate=resolveUser($b['username'],$c);
        $remote=$_SERVER['REMOTE_ADDR']??'unknown';
        rateLimitBegin($dir,$b['username'],$remote,$candidate);
        try {
            // Login eligibility is not session authorization: read only this candidate.
            if($c['mode']==='phantom' && $candidate!==null) $ph->scope([$candidate]);
            $valid=$c['mode']==='demo' ? hash_equals('agustin.demo',$b['username']) && hash_equals('usittel-demo',$b['password']) : $candidate!==null && $ph->verify($candidate,$b['username'],$b['password']);
        } catch(\Throwable $e) {
            // Provider/configuration failures are not credential failures.
            rateLimitRelease($dir,$b['username'],$remote,$candidate); unset($b); throw $e;
        }
        if(!$valid) { unset($b); throw new Failure('INVALID_CREDENTIALS',401); }
        rateLimitRelease($dir,$b['username'],$remote,$candidate);
        $portalState=null;
        if($c['mode']==='phantom' && $paymentHistory!==null) {
            try {$portalState=$paymentHistory->authenticate($b['username'],$b['password']);}
            catch(\Throwable $e) {diagnostic($e instanceof Failure?$e:new Failure('PAYMENT_PORTAL_AUTH'));}
        }
        unset($b);
        $discovery=$c['mode']==='phantom'?discoverServices($ph,$candidate):['services'=>[],'servicesUnavailable'=>false];
        pushDetach($dir,$candidate);
        $fingerprint=$_SESSION['config']; $_SESSION=[]; session_regenerate_id(true);
        $_SESSION=['ida'=>$c['mode']==='demo'?0:$candidate,'started'=>time(),'last'=>time(),'config'=>$fingerprint,'csrf'=>bin2hex(random_bytes(32))];
        if($c['mode']==='phantom') {
            $_SESSION['authenticated_ida']=$candidate;$_SESSION['selected_ida']=$candidate;
            $_SESSION['authorized_services']=$discovery['services'];$_SESSION['services_unavailable']=$discovery['servicesUnavailable'];
            $_SESSION['service_revision']=bin2hex(random_bytes(16));
            if(is_array($portalState)) $_SESSION['payment_portal']=['ida'=>$candidate,'state'=>$portalState];
            elseif($paymentHistory!==null) $_SESSION['payment_history_unavailable']=true;
        }
        $sessionIds=array_map('intval',array_column($_SESSION['authorized_services']??[],'id'));$selected=$_SESSION['selected_ida']??null;
        jsonReply(['authenticated'=>true,'csrf'=>$_SESSION['csrf'],
            'push_enabled'=>pushAllowed($c,(int)$candidate),
            'payments_enabled'=>siroServiceEnabled(siroConfig($c),$sessionIds,$selected),
            'phantom_posting_enabled'=>phantomPostingServiceEnabled(phantomPostingConfig($c),$sessionIds,$selected),
            'payment_history_enabled'=>paymentHistoryEnabledForSession(),
            'payment_history_unavailable'=>paymentHistoryUnavailableForSession(),
            'debit_enrollment'=>debitPortalEnabled($c,$selected)]+serviceSession());
    }
    if(!isset($_SESSION['ida'])) throw new Failure('UNAUTHENTICATED',401);
    if($c['mode']!=='phantom') throw new Failure('DEMO_ONLY',409);
    // Log only fixed technical categories, once per category per session.
    $event=$_SERVER['HTTP_X_PORTAL_EVENT']??null;
    if(in_array($event,['UI_ERROR','UI_ASYNC','UI_DOCUMENT','UI_CONNECTION','UI_TIMEOUT'],true)
        && !isset($_SESSION['diagnostic_events'][$event])) {
        $_SESSION['diagnostic_events'][$event]=true;
        diagnostic(new Failure($event));
    }
    if(str_starts_with($route,'push-')) pushEndpoint($c,$dir,$route);
    $context=serviceSession();
    $ids=array_map('intval',array_column($context['services'],'id'));
    $ph->scope($ids);$ida=$_SESSION['selected_ida'];
    // A revision is a precondition, never authorization. PHP's session lock serializes selection and reads.
    if(count($ids)>1 && ($_SERVER['HTTP_X_SERVICE_REVISION']??'')!==$_SESSION['service_revision']) throw new Failure('SERVICE_CHANGED',409);
    if(in_array($route,['debit-info','debit-issuer','debit-enroll','debit-cancel'],true)) {
        if(!in_array($ida,$ids,true) || !debitPortalEnabled($c,$ida)) throw new Failure('NOT_FOUND',404);
        if(($_SERVER['HTTP_X_SERVICE_REVISION']??'')!==($_SESSION['service_revision']??null))
            throw new Failure('SERVICE_CHANGED',409);
        set_time_limit(210);
        jsonReply(debitPortal($c,$dir,$ph,$ida,$route,body()));
    }
    if($route==='debit-status' || $route==='debit-request') {
        if(!debitEnabled($c) || !in_array($ida,$ids,true)) throw new Failure('NOT_FOUND',404);
        jsonReply(debitRequest($dir,$ida,$route==='debit-request'?body():null));
    }
    $requests=new ServiceRequests(new ServiceRequestStore($dir),new PhantomTickets($ph,$c),$c);
    if($route==='service-requests') jsonReply(['items'=>$requests->list($ida)]);
    if($route==='request-prepare') {
        $b=body();
        if(array_keys($b)!==['type'] || !is_string($b['type'])) throw new Failure('BAD_REQUEST',400);
        $m=ticketMapping($c,$ida,$b['type']);serviceReadLimit('request_prepared',5);
        $products=serviceProducts($ph->serviceRecord($ida),$c);
        if($b['type']!=='WIFI_HELP' && productContracted($products,$m)) throw new Failure('ALREADY_CONTRACTED',409);
        $challenge=['id'=>bin2hex(random_bytes(16)),'ida'=>$ida,'type'=>$b['type'],'until'=>time()+600];
        $_SESSION['request_challenge']=$challenge;
        jsonReply(['requestId'=>$challenge['id'],'name'=>REQUEST_NAMES[$b['type']],'availabilityUnknown'=>$products===null]);
    }
    if($route==='request-create') {
        if(!getenv('MI_USITTEL_RUNTIME')) throw new Failure('REQUEST_STORAGE');
        $b=body();$challenge=$_SESSION['request_challenge']??[];
        if(array_keys($b)!==['requestId','confirmed'] || !is_string($b['requestId']) || $b['confirmed']!==true) throw new Failure('BAD_REQUEST',400);
        if(($challenge['id']??null)!==$b['requestId'] || ($challenge['ida']??null)!==$ida || ($challenge['until']??0)<time()) throw new Failure('REQUEST_EXPIRED',409);
        jsonReply($requests->create($ida,$challenge['type'],$b['requestId'],fn()=>serviceProducts($ph->serviceRecord($ida),$c)));
    }
    if($route==='request-refresh') {
        $b=body();if(array_keys($b)!==['requestId'] || !is_string($b['requestId']) || !preg_match('/^[a-f0-9]{32}$/D',$b['requestId'])) throw new Failure('BAD_REQUEST',400);
        serviceReadLimit('request_checked',5);jsonReply($requests->refresh($ida,$b['requestId']));
    }
    if($route==='service-connection') {
        if(body()!==[]) throw new Failure('BAD_REQUEST',400);
        serviceReadLimit('connection_checked_'.$ida);
        jsonReply($ph->connection($ida));
    }
    if($route==='wifi-prepare') {
        if(body()!==[]) throw new Failure('BAD_REQUEST',400);
        if(($c['wifi']['enabled']??false)!==true) throw new Failure('WIFI_UNAVAILABLE',409);
        serviceReadLimit('wifi_prepared_'.$ida,10);
        $model=wifiDeviceModel($ph->serviceRecord($ida),$c);
        if(!wifiGate($c,$model)) throw new Failure('WIFI_UNAVAILABLE',409);
        $challenge=['id'=>bin2hex(random_bytes(16)),'ida'=>$ida,'model'=>$model,'dualBand'=>wifiDualBand($c,$model),'until'=>time()+600];
        $_SESSION['wifi_challenge']=$challenge;
        jsonReply(['requestId'=>$challenge['id'],'dualBand'=>$challenge['dualBand']]);
    }
    if($route==='wifi-change') {
        if(!getenv('MI_USITTEL_RUNTIME')) throw new Failure('WIFI_REVIEW',409);
        $b=body();$challenge=$_SESSION['wifi_challenge']??[];
        if(($challenge['id']??null)!==($b['requestId']??null) || ($challenge['ida']??null)!==$ida || ($challenge['until']??0)<time()) throw new Failure('WIFI_EXPIRED',409);
        $settings=wifiInput($b,$challenge['dualBand']);
        $model=wifiDeviceModel($ph->serviceRecord($ida),$c);
        if($model!==$challenge['model'] || !wifiGate($c,$model) || wifiDualBand($c,$model)!==$challenge['dualBand']) throw new Failure('WIFI_UNAVAILABLE',409);
        $payloadHash=hash_hmac('sha256',json_encode($settings,JSON_THROW_ON_ERROR),$c['api_pass']);
        $result=applyWifiOnce($dir,$ida,$b['requestId'],$payloadHash,fn()=>$ph->configureWifi($ida,$model,$settings));
        if($result['state']==='UNKNOWN') {
            // Fixed assistance text only: settings/password never enter the ticket service.
            try {if(!getenv('MI_USITTEL_RUNTIME')) throw new Failure('REQUEST_STORAGE');$help=$requests->create($ida,'WIFI_HELP',$b['requestId'],fn()=>null);$result['assistance']=$help;}
            catch(Failure $e) {if($e->kind!=='TICKETS_DISABLED') diagnostic($e);}
        }
        unset($b,$settings);jsonReply($result);
    }
    if($route==='speedtest-start') {
        if(body()!==[]) throw new Failure('BAD_REQUEST',400);
        $speed=speedtestConfig($c);
        if($speed===null) throw new Failure('SPEEDTEST_UNAVAILABLE',409);
        serviceReadLimit('speedtest_started',60);
        jsonReply(['server'=>$speed['base']]);
    }
    if($route==='select-service') {
        $b=body();$id=$b['serviceId']??null;
        if(array_keys($b)!==['serviceId'] || !is_string($id) || !preg_match('/^[1-9][0-9]{0,9}$/D',$id)) throw new Failure('BAD_REQUEST',400);
        if(!in_array((int)$id,$ids,true)) throw new Failure('FORBIDDEN',403);
        if((int)$id!==$ida) {
            $_SESSION['selected_ida']=(int)$id;$_SESSION['service_revision']=bin2hex(random_bytes(16));
            unset($_SESSION['invoice_history'],$_SESSION['wifi_challenge'],$_SESSION['request_challenge'],$_SESSION['debit_challenge']);
        }
        jsonReply(['payments_enabled'=>siroServiceEnabled(siroConfig($c),$ids,(int)$id),
            'phantom_posting_enabled'=>phantomPostingServiceEnabled(phantomPostingConfig($c),$ids,(int)$id),
            'payment_history_enabled'=>paymentHistoryEnabledForSession(),
            'payment_history_unavailable'=>paymentHistoryUnavailableForSession(),
            'debit_enrollment'=>debitPortalEnabled($c,(int)$id)]+serviceSession());
    }
    if(in_array($route,['payment-history','payment-receipt'],true)) {
        if($paymentHistory===null) throw new Failure('PAYMENT_HISTORY_DISABLED',409);
        if($route==='payment-history') jsonReply(['items'=>paymentHistoryForSession($paymentHistory)]);
        $id=$_GET['id']??null;if(!is_string($id))throw new Failure('BAD_REQUEST',400);
        paymentPdfReply($id,paymentReceiptForSession($paymentHistory,$id));
    }
    if(in_array($route,['payments','payment-create','payment-reconcile','payment-resume','payment-post'],true)) {
        $settings=siroConfig($c);
        if(!siroServiceEnabled($settings,$ids,$ida)) throw new Failure('SIRO_DISABLED',409);
        if($route==='payment-post') throw new Failure('PHANTOM_POSTING_DISABLED',409);
        if(!getenv('MI_USITTEL_RUNTIME')) throw new Failure('PAYMENT_STORAGE');
        set_time_limit(100);
        $payments=new Payments(new PaymentStore($dir),$siro??new SiroHttp($c,$settings),$settings,
            fn(int $customer,string $invoice)=>$ph->confirmedPaymentPromise($customer,$invoice));
        if($route==='payments') jsonReply(['items'=>$payments->list($ida,$ph->paymentInvoiceReader($ida))]);
        $b=body();$field=$route==='payment-create'?'idt':'attempt_id';
        if(array_keys($b)!==[$field] || !is_string($b[$field])) throw new Failure('BAD_REQUEST',400);
        $payableInvoice=static function(string $idt) use($ph,$ida,$route): array {
            // Only open() supplies an ID from a stored attempt owned by this service.
            $row=$route==='payment-resume' && !isset($_SESSION['invoice_history']['positions'][$idt])
                ? $ph->invoiceById($ida,$idt) : authorizedInvoice($ph,$ida,$idt);
            if(($row['Estado']??null)==='IMPAGA') {
                // A precondition only. The amount sent to SIRO always comes from Phantom.
                $displayed=$_SERVER['HTTP_X_DISPLAYED_CENTS']??'';
                if($displayed==='') throw new Failure('PAYMENT_REFRESH_REQUIRED',409);
                if(!is_string($displayed) || $displayed!==(string)paymentCents($row['Total']??null)) {
                    throw new Failure('PAYMENT_INVOICE_CHANGED',409);
                }
                try { $debt=$ph->balance($ida)['debt']; }
                catch (Failure $e) {
                    // create() checks the invoice before reserving or contacting SIRO.
                    if ($route!=='payment-create' || $e->http<500) throw $e;
                    diagnostic($e);
                    throw new Failure('PAYMENT_START_BALANCE_UNAVAILABLE',503);
                }
                // Balance is account-wide, not the amount attributable to this invoice.
                // SIRO settles the full invoice. Never substitute Balance for Total.
                if($debt<=0 || paymentCents($debt)<=0) {
                    throw new Failure('PAYMENT_BALANCE',409);
                }
            }
            return $row;
        };
        if($route==='payment-create') {
            if(!preg_match('/^[1-9][0-9]{0,19}$/D',$b['idt'])) throw new Failure('BAD_REQUEST',400);
            jsonReply($payments->create($ida,$b['idt'],fn()=>$payableInvoice($b['idt'])));
        }
        if($route==='payment-resume') jsonReply($payments->open($ida,$b['attempt_id'],$payableInvoice));
        $payments->reconcile($ida,$b['attempt_id']);
        $result=$payments->accreditation($ida,$b['attempt_id'],fn(string $idt)=>$ph->invoiceById($ida,$idt));
        $position=$_SESSION['invoice_history']['positions'][$result['idt']]??null;
        if($result['can_resume'] && ($position===null || $position>=INVOICE_PAGE_SIZE)) {
            try {
                $item=publicInvoice($position===null ? $ph->invoiceById($ida,$result['idt'])
                    : authorizedInvoice($ph,$ida,$result['idt']));
                $result['recoveryInvoice']=array_intersect_key($item,array_flip(['id','period','amount','status']));
                $result['can_resume']=$item['status']==='Pendiente' && paymentCents($item['amount'])===paymentCents($result['amount']);
            } catch(Failure $e) { $result['can_resume']=false; }
        }
        jsonReply($result);
    }
    if($route==='balance-check') jsonReply($ph->balance($ida));
    if($route==='direct-invoice') {
        // A hint only. Never extend the session's authorized pages or reserve a payment.
        $first=$_SESSION['invoice_history']['pages'][0]??[];
        if(count($first)!==INVOICE_PAGE_SIZE || !siroServiceEnabled(siroConfig($c),$ids,$ida)) jsonReply(['id'=>null]);
        if(session_status()===PHP_SESSION_ACTIVE) session_write_close();
        try { $id=singlePayableInvoice($ph,$ida,$first); }
        catch(Failure $e) { $id=null; }
        jsonReply(['id'=>$id]);
    }
    $documents??=new PhantomInvoiceDocuments($c);
    if(in_array($route,['invoice','invoice-document'],true)) {
        $id=$_GET['id']??null;
        if(!is_string($id) || !preg_match('/^[1-9][0-9]{0,19}$/D',$id)) throw new Failure('BAD_REQUEST',400);
        if($route==='invoice-document') pdfReply($id,invoiceDocument($ph,$documents,$ida,$id));
        $row=authorizedInvoice($ph,$ida,$id);$item=publicInvoice($row);
        $item['downloadAvailable']=$documents->available() && validInvoiceHash($row['Hash_Descarga']??null);
        jsonReply(['item'=>$item]);
    }
    if($route==='invoices') {
        $offset=$_GET['offset']??'0';
        if(!is_string($offset) || !preg_match('/^(0|[1-9][0-9]{0,5})$/D',$offset)) throw new Failure('BAD_REQUEST',400);
        checkInvoiceOffset((int)$offset);
        jsonReply(invoiceDocumentAvailability(rememberInvoicePage($ph->invoices($ida,(int)$offset)),$documents));
    }
    // Profile failure is recoverable, never replaced by fixtures. Optional sections
    // fail independently so an invoice outage cannot become a zero-debt account.
    $profileDetails=$ph->profileWithServiceEntries($ida);$profile=$profileDetails['profile'];$productEntries=$profileDetails['entries'];$warnings=[];
    try {$balance=$ph->balance($ida);} catch(Failure $e) {$balance=['balance'=>null,'debt'=>null,'credit'=>null];$warnings[]='BALANCE_UNAVAILABLE';diagnostic($e);}
    try {$invoices=invoiceDocumentAvailability(rememberInvoicePage($ph->invoices($ida),true),$documents);} catch(Failure $e) {unset($_SESSION['invoice_history']);$invoices=['items'=>[],'offset'=>0,'nextOffset'=>null,'endReached'=>false];$warnings[]='INVOICES_UNAVAILABLE';diagnostic($e);}
    if($balance['balance']===null && !in_array('BALANCE_UNAVAILABLE',$warnings,true)) $warnings[]='BALANCE_UNAVAILABLE';
    if($balance['debt']!==null && $balance['debt']==0 && array_filter($invoices['items'],fn($i)=>$i['status']==='Pendiente')) {
        $warnings[]='ACCOUNT_RECONCILIATION'; diagnostic(new Failure('ACCOUNT_RECONCILIATION'));
    }
    try {$requestList=$requests->list($ida);$requestListUnavailable=false;}
    catch(Failure $e) {$requestList=[];$requestListUnavailable=true;diagnostic($e);}
    try {$servicePresentation=serviceProductState($profile['products']??null,$c,$productEntries);$offers=commercialOffers($profile['plan']??null,$profile['products']??null,$c,$productEntries);}
    catch(Failure $e) {$servicePresentation=['known'=>false,'items'=>[]];$offers=[];$warnings[]='COMMERCIAL_UNAVAILABLE';diagnostic($e);}
    unset($servicePresentation['ids'],$servicePresentation['unmapped']);
    jsonReply(['customer'=>$profile,'account'=>$balance,'invoices'=>$invoices,'nextDue'=>null,'warnings'=>$warnings,
        'servicePresentation'=>$servicePresentation,'commercialOffers'=>$offers,
        'serviceOptions'=>requestOptions($c,$ida,$profile['products']??null),'serviceRequests'=>$requestList,'serviceRequestsUnavailable'=>$requestListUnavailable]);
}
function diagnostic(Failure $e): void { error_log('mi-usittel event='.$e->kind); }
function fail(\Throwable $e): never {
    $f=$e instanceof Failure?$e:new Failure('INTERNAL'); diagnostic($f);
    $message=match($f->kind) {
        'INVALID_CREDENTIALS'=>'Usuario o contraseña incorrectos.',
        'UNAUTHENTICATED'=>'Tu sesión venció. Volvé a ingresar.',
        'RATE_LIMIT'=>'Se alcanzó el límite de intentos. Intentá nuevamente en 15 minutos.',
        'LOGIN_NETWORK_LIMIT'=>'Muchos intentos desde esta red. Esperá 30 segundos y volvé a ingresar.',
        'CSRF'=>'La sesión del formulario cambió. Recargá la página.',
        'CONFIGURATION'=>'El entorno necesita completar su configuración privada.',
        'LAB_IDENTITY_PENDING'=>'Falta confirmar el identificador del cliente de laboratorio antes de ingresar.',
        'INVOICE_PAGE_SEQUENCE','INVOICE_HISTORY_CHANGED'=>'El historial cambió o la página ya no es válida. Recargá para volver a empezar.',
        'INVOICES_ORDER','INVOICES_DUPLICATE'=>'No pudimos validar el orden del historial. Recargá para volver a intentar.',
        'INVOICE_NOT_FOUND'=>'La factura no pertenece al historial consultado en esta sesión.',
        'DOCUMENT_NOT_CONFIGURED'=>'La descarga de facturas no está disponible por el momento.',
        'DOCUMENT_UNAVAILABLE'=>'Esta factura todavía no tiene un documento disponible.',
        'PAYMENT_HISTORY_DISABLED'=>'Los movimientos no están disponibles para este servicio.',
        'PAYMENT_PORTAL_EXPIRED'=>'Tu sesión venció. Volvé a ingresar.',
        'PAYMENT_RECEIPT_UNAVAILABLE'=>'Este movimiento no tiene un comprobante disponible.',
        'PAYMENT_RECEIPT_HTTP','PAYMENT_RECEIPT_FORMAT','PAYMENT_HISTORY_FORMAT','PAYMENT_HISTORY_SCHEMA','PAYMENT_HISTORY_DUPLICATE'=>'No pudimos consultar los movimientos. Volvé a intentar.',
        'SERVICE_CHANGED'=>'El servicio cambió en otra pestaña. Recargá para continuar.',
        'WIFI_UNAVAILABLE'=>'El cambio de Wi-Fi todavía no está habilitado para este equipo. Podemos ayudarte por WhatsApp.',
        'WIFI_INPUT'=>'Revisá el nombre de la red y la contraseña. Usá entre 8 y 20 caracteres en la clave. No se admiten espacios, # ni $.',
        'TICKETS_DISABLED','TICKETS_CONFIGURATION'=>'Esta solicitud todavía no está disponible desde tu cuenta.',
        'TICKETS_REVIEW'=>'Ya hay una solicitud que necesita revisión. Contactanos para continuar.',
        'REQUEST_EXPIRED'=>'Volvé a abrir la solicitud para continuar.',
        'ALREADY_CONTRACTED'=>'Este adicional ya figura entre tus servicios contratados.',
        'WIFI_EXPIRED'=>'Volvé a abrir la configuración de Wi-Fi para continuar.',
        'WIFI_REVIEW'=>'No pudimos confirmar el cambio anterior. Contactanos antes de volver a intentarlo.',
        'WIFI_RATE_LIMIT'=>'Esperá cinco minutos antes de realizar otro cambio de Wi-Fi.',
        'SERVICE_RATE_LIMIT'=>'Esperá unos segundos antes de volver a consultar.',
        'SPEEDTEST_UNAVAILABLE','SPEEDTEST_CONFIGURATION'=>'La prueba de velocidad todavía no está disponible. Volvé a intentar más adelante.',
        'BAD_REQUEST','FORBIDDEN'=>'La consulta no está permitida.',
        'PAYMENT_NOT_UNPAID'=>'Esta factura no está pendiente de pago.',
        'PAYMENT_INVOICE_CHANGED'=>'La factura cambió. No se inició un nuevo pago.',
        'PAYMENT_REFRESH_REQUIRED'=>'Actualizá la página para pagar.',
        'PAYMENT_BALANCE'=>'No tenés deuda. No hace falta pagar esta factura.',
        'PAYMENT_RATE_LIMIT'=>'Alcanzaste el límite de intentos. Revisá Movimientos y esperá 15 minutos.',
        'SIRO_DISABLED','SIRO_CONFIGURATION'=>'El portal de pagos no está disponible. Contactá a Soporte.',
        'PAYMENT_CPE','PAYMENT_AMOUNT'=>'Necesitamos revisar los datos de la factura. Contactá a Soporte con el período y el importe.',
        'PAYMENT_SEQUENCE_EXHAUSTED','PAYMENT_STORAGE_LIMIT','PAYMENT_STORAGE'=>'No pudimos habilitar el pago. Consultá Movimientos y contactá a Soporte.',
        'PAYMENT_NOT_CONFIRMED'=>'SIRO todavía no confirmó este pago.',
        'PHANTOM_POSTING_DISABLED','PHANTOM_POSTING_CONFIGURATION'=>'La actualización en Phantom no está habilitada en este laboratorio.',
        'PHANTOM_PAYMENT_REJECTED','PHANTOM_PAYMENT_HTTP'=>'Phantom no confirmó la actualización. El pago queda pendiente de revisión.',
        default=>'No pudimos consultar la información. Podés volver a intentar.',
    };
    if($f->http===429) header('Retry-After: 900');
    jsonReply(['error'=>['code'=>$f->kind,'message'=>$message]],$f->http);
}
