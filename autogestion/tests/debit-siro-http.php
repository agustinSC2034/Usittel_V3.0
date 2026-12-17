<?php
declare(strict_types=1);
namespace MiUsittel;
if (PHP_SAPI !== 'cli' || getenv('MI_USITTEL_TEST') !== '1') exit(2);
require __DIR__.'/../server/Core.php';
require __DIR__.'/../server/DebitSiroHttp.php';

// No real CurlHandle is ever created. Each scenario consumes exactly one scripted sequence.
const AGREEMENT = '1234567890';
const ADMIN = '12345678901';
const TARGET = '000000001'.AGREEMENT;
const CONTROL = '000000005'.AGREEMENT;
const CARD = '4000000000000002';
const FIXTURE = [
    'user'=>'fixture-user', 'password'=>'fixture-secret', 'environment'=>'homologacion',
    'agreement'=>AGREEMENT, 'admin'=>ADMIN, 'allow_enroll'=>true, 'ca_file'=>__FILE__,
];
const LOGIN = ['Usuario'=>FIXTURE['user'], 'Password'=>FIXTURE['password']];
const SESSION = ['access_token'=>'fixture-token'];
const CONTRACTS = [['nro_empresa'=>1234567890, 'cuit_administrador'=>ADMIN]];
const VISA = ['numeroAdhesion'=>CARD, 'numeroClienteEmpresa'=>TARGET, 'tipoAdhesion'=>'VS'];
const ACTIVE = ['fechaAlta'=>'2026-01-01T11:00:00', 'fechaBaja'=>null];
const CONTROL_ROW = ['numeroClienteEmpresa'=>CONTROL] + ACTIVE;
const LOOKUP = 'Adhesiones/'.TARGET;
const POSITIVE = 'Adhesiones/'.CONTROL;
const LISTING = 'Adhesiones/Vigentes?cuit_admin='.ADMIN.'&nro_empresa='.AGREEMENT.'&nro_pag=1';
const PAGE = ['datos'=>[CONTROL_ROW]];
const AUTHORIZATION = [['session',200,SESSION,LOGIN], ['Convenios',200,CONTRACTS]];
const EMPTY_LOOKUP = [LOOKUP,404,''];
const PAGE_OK = [LISTING,200,PAGE];
const CONTROL_OK = [POSITIVE,200,[CONTROL_ROW]];

function curl_init(string $url): object {
    $step = array_shift($GLOBALS['script']);
    if (!$step) {
        $GLOBALS['invalid'] = true;
        throw new \LogicException('Unexpected request');
    }
    [$path,$status,$payload] = $step;
    $identity = $GLOBALS['liveHost'] ? 'https://apisesion.bancoroela.com.ar/' : 'https://apisesionh.bancoroela.com.ar/';
    $bank = $GLOBALS['liveHost'] ? 'https://apisiro.bancoroela.com.ar/' : 'https://apisiroh.bancoroela.com.ar/';
    if ($url !== ($path === 'session' ? $identity.'auth/Sesion' : $bank.'siro/'.$path)) $GLOBALS['invalid'] = true;
    return (object)['status'=>$status, 'payload'=>$payload, 'path'=>$path, 'body'=>$step[3] ?? null];
}
function curl_setopt_array(object $ch, array $options): bool {
    $headers = ['Accept: application/json', 'Content-Type: application/json'];
    if ($ch->path !== 'session') $headers[] = 'Authorization: Bearer fixture-token';
    $valid = $options[CURLOPT_FOLLOWLOCATION] === false && $options[CURLOPT_SSL_VERIFYPEER] === true
        && $options[CURLOPT_SSL_VERIFYHOST] === 2 && $options[CURLOPT_PROTOCOLS] === CURLPROTO_HTTPS
        && $options[CURLOPT_CONNECTTIMEOUT] > 0 && $options[CURLOPT_TIMEOUT] > 0 && $options[CURLOPT_VERBOSE] === false
        && $options[CURLOPT_HTTPHEADER] === $headers && ($options[CURLOPT_CAINFO] ?? null) === $GLOBALS['expectedCa'];
    if ($ch->body === null) {
        $valid = $valid && $options[CURLOPT_HTTPGET] === true && !isset($options[CURLOPT_POSTFIELDS]) && !isset($options[CURLOPT_POST]);
    } else {
        $valid = $valid && $options[CURLOPT_POST] === true && !isset($options[CURLOPT_HTTPGET])
            && json_decode($options[CURLOPT_POSTFIELDS], true) === $ch->body;
    }
    if (!$valid) $GLOBALS['invalid'] = true;
    $ch->write = $options[CURLOPT_WRITEFUNCTION];
    return true;
}
function curl_exec(object $ch): bool {
    if ($ch->status === 0) return false;
    if ($ch->status === -1) throw new \RuntimeException('fixture-secret');
    $string = is_string($ch->payload) ? $ch->payload : json_encode($ch->payload, JSON_THROW_ON_ERROR);
    foreach (str_split($string, 32768) as $chunk) {
        if (($ch->write)($ch, $chunk) !== strlen($chunk)) return false;
    }
    return true;
}
function curl_getinfo(object $ch, int $option): int {
    if ($option !== CURLINFO_RESPONSE_CODE) $GLOBALS['invalid'] = true;
    return $ch->status;
}
function curl_errno(object $ch): int { return CURLE_OPERATION_TIMEDOUT; }

$count = 0;
function scenario(string $name, array $steps, callable $action, mixed $expected, array $override = []): void {
    global $count, $script, $invalid, $liveHost, $expectedCa;
    $settings = $override + FIXTURE;
    $liveHost = $settings['environment'] === 'produccion';
    $expectedCa = $settings['ca_file'];
    $script = $steps;
    $invalid = false;
    try {
        $actual = $action(new DebitSiroHttp($settings));
    } catch (Failure $e) {
        $actual = $e->kind;
        if ($e->getMessage() !== $e->kind || $e->getPrevious() !== null || $e->safeDiagnostic !== null) $invalid = true;
    }
    if ($script || $invalid || $actual !== $expected) throw new \RuntimeException('Failed transport scenario '.$name.' invalid='.(int)$invalid.' remaining='.count($script).' outcome='.(is_string($actual)?$actual:get_debug_type($actual)));
    ++$count;
}

$authorize = static fn(DebitBank $bank) => $bank->authorized(AGREEMENT);
$lookup = static fn(DebitBank $bank) => $bank->lookup(TARGET);
$enroll = static fn(DebitBank $bank) => $bank->enroll(TARGET, 'VS', CARD);
scenario('fixed hosts', [], $authorize, 'DEBIT_CONFIGURATION', ['environment'=>'other']);
scenario('no implicit conversion', [], $authorize, 'DEBIT_CONFIGURATION', ['agreement'=>1234567890]);
scenario('local scope', [], static fn($b) => $b->authorized('9999999999'), false);
scenario('foreign CPE', [], static fn($b) => $b->lookup('0000000019999999999'), 'DEBIT_SCOPE');
scenario('route injection', [], static fn($b) => $b->lookup(TARGET.'?'), 'DEBIT_SCOPE');
scenario('wrong administrator', AUTHORIZATION, $authorize, false, ['admin'=>'99999999999']);
scenario('wrong administrator blocks post', AUTHORIZATION, $enroll, 'DEBIT_SCOPE', ['admin'=>'99999999999']);
scenario('live read only', AUTHORIZATION, $authorize, true, ['environment'=>'produccion','ca_file'=>null,'allow_enroll'=>false]);
scenario('production disabled', [], $enroll, 'DEBIT_DISABLED', ['environment'=>'produccion','allow_enroll'=>false]);
scenario('boolean required', [], $enroll, 'DEBIT_DISABLED', ['environment'=>'produccion','allow_enroll'=>'true']);
scenario('lab disabled', [], $enroll, 'DEBIT_DISABLED', ['allow_enroll'=>false]);
scenario('invalid type', [], static fn($b) => $b->enroll(TARGET, 'XX', CARD), 'DEBIT_FORMAT');
scenario('invalid CBU length', [], static fn($b) => $b->enroll(TARGET, 'DD', CARD), 'DEBIT_FORMAT');
scenario('token injection', [['session',200,['access_token'=>"token\r\nheader"],LOGIN]], $authorize, 'DEBIT_SESSION');
scenario('session error', [['session',400,'fixture-secret',LOGIN]], $authorize, 'DEBIT_HTTP');
scenario('contract shape', [AUTHORIZATION[0],['Convenios',200,'{}']], $authorize, 'DEBIT_FORMAT');
scenario('single session and matching records', [...AUTHORIZATION,[LOOKUP,200,[VISA + ACTIVE]]],
    static fn($b) => $b->authorized(AGREEMENT) ? $b->lookup(TARGET) : null, [VISA + ACTIVE]);
scenario('explicit empty list', [...AUTHORIZATION,[LOOKUP,200,"\xEF\xBB\xBF[]"]], $lookup, []);
scenario('other CPE', [...AUTHORIZATION,[LOOKUP,200,[CONTROL_ROW]]], $lookup, 'DEBIT_FORMAT');
scenario('404 verified', [...AUTHORIZATION,EMPTY_LOOKUP,PAGE_OK,CONTROL_OK,EMPTY_LOOKUP], $lookup, []);
scenario('404 with body', [...AUTHORIZATION,[LOOKUP,404,'null']], $lookup, 'DEBIT_HTTP');
scenario('legacy and control', [...AUTHORIZATION,EMPTY_LOOKUP,[LISTING,200,['datos'=>[['numeroClienteEmpresa'=>'123'],CONTROL_ROW]]],CONTROL_OK,EMPTY_LOOKUP], $lookup, []);
scenario('legacy target', [...AUTHORIZATION,EMPTY_LOOKUP,[LISTING,200,['datos'=>[CONTROL_ROW,['numeroClienteEmpresa'=>ltrim(TARGET,'0')]]]]], $lookup, 'DEBIT_INCONCLUSIVE');
scenario('missing positive', [...AUTHORIZATION,EMPTY_LOOKUP,[LISTING,200,['datos'=>[]]]], $lookup, 'DEBIT_INCONCLUSIVE');
scenario('target listed', [...AUTHORIZATION,EMPTY_LOOKUP,[LISTING,200,['datos'=>[CONTROL_ROW,VISA + ACTIVE]]]], $lookup, 'DEBIT_INCONCLUSIVE');
scenario('foreign page', [...AUTHORIZATION,EMPTY_LOOKUP,[LISTING,200,['datos'=>[['numeroClienteEmpresa'=>str_repeat('9',19)]]]]], $lookup, 'DEBIT_INCONCLUSIVE');
scenario('control missing', [...AUTHORIZATION,EMPTY_LOOKUP,PAGE_OK,[POSITIVE,404,'']], $lookup, 'DEBIT_INCONCLUSIVE');
scenario('control cancelled', [...AUTHORIZATION,EMPTY_LOOKUP,PAGE_OK,[POSITIVE,200,[['fechaBaja'=>'2026-01-02'] + CONTROL_ROW]]], $lookup, 'DEBIT_INCONCLUSIVE');
scenario('control ambiguous', [...AUTHORIZATION,EMPTY_LOOKUP,PAGE_OK,[POSITIVE,200,[['numeroClienteEmpresa'=>CONTROL,'fechaAlta'=>ACTIVE['fechaAlta']]]]], $lookup, 'DEBIT_INCONCLUSIVE');
scenario('inconsistent 404', [...AUTHORIZATION,EMPTY_LOOKUP,PAGE_OK,CONTROL_OK,[LOOKUP,200,[]]], $lookup, 'DEBIT_INCONCLUSIVE');
scenario('concurrent enrollment', [...AUTHORIZATION,EMPTY_LOOKUP,PAGE_OK,CONTROL_OK,[LOOKUP,200,[VISA + ACTIVE]]], $lookup, 'DEBIT_INCONCLUSIVE');
foreach (['{}','null','[null]','<html>fixture-secret</html>',str_repeat('a',2000000)] as $i=>$payload) {
    scenario('bad response '.$i, [...AUTHORIZATION,[LOOKUP,200,$payload]], $lookup, 'DEBIT_FORMAT');
}
foreach ([VISA, ['tipoAdhesion'=>'MC','numeroAdhesion'=>'5100000000000008'] + VISA,
    ['tipoAdhesion'=>'DD','numeroAdhesion'=>'2850001012345678901233'] + VISA] as $request) {
    $body = array_replace(VISA, $request);
    scenario('single post '.$body['tipoAdhesion'], [...AUTHORIZATION,['Adhesiones',200,$body + ACTIVE,$body]],
        static fn($b) => $b->enroll(TARGET, $body['tipoAdhesion'], $body['numeroAdhesion']), $body + ACTIVE);
}
foreach ([0=>'DEBIT_TIMEOUT', -1=>'DEBIT_NETWORK', 302=>'DEBIT_HTTP', 400=>'DEBIT_REJECTED',
    401=>'DEBIT_SESSION',403=>'DEBIT_SESSION',404=>'DEBIT_HTTP',500=>'DEBIT_HTTP'] as $http=>$kind) {
    scenario('never retry '.$http, [...AUTHORIZATION,['Adhesiones',$http,'fixture-secret',VISA]], $enroll, $kind);
}
scenario('unexpected list on post', [...AUTHORIZATION,['Adhesiones',200,[VISA],VISA]], $enroll, 'DEBIT_FORMAT');
scenario('unrelated response', [...AUTHORIZATION,['Adhesiones',200,CONTROL_ROW + VISA,VISA]], $enroll, 'DEBIT_FORMAT');

// Full private portal, with synthetic Phantom records and the scripted cURL transport above.
require_once __DIR__.'/../server/Phantom.php';
require_once __DIR__.'/../server/DebitPortal.php';
final class FixtureSubscriber implements Transport {
    public function authenticate(string $url,array $credentials): array { return ['token'=>'fake']; }
    public function post(string $url,array $body): array {
        parse_str(parse_url($url,PHP_URL_QUERY),$args);
        if($args['IDA']!=='1') throw new \LogicException('wrong subscriber');
        return match($args['action']) {
            'Consulta_Cliente_Avanzada'=>[['ID'=>'1','Estado_Servicio'=>'Activo','MedioPagoPreferido'=>'']],
            'Phantom_Ultima_Factura'=>[['IDA'=>1,'IDT'=>10,'Tipo'=>'Factura B','SIRO_CE'=>TARGET,'Estado'=>'PAGADA']],
        };
    }
}
$temp=sys_get_temp_dir().'/mi-debit-flow-'.bin2hex(random_bytes(12));
mkdir($temp,0700);
try {
    putenv('MI_USITTEL_RUNTIME='.$temp);
    $_SESSION=['service_revision'=>'test'];
    $issuerPath=$temp.'/issuers.json';
    $feed=['expires'=>time()+3600,'source'=>'fixture','environment'=>'produccion',
        'prefixes'=>[40000000=>['brand'=>'Visa','type'=>'credit','bank'=>true]]];
    file_put_contents($issuerPath,json_encode($feed));
    $d=['enabled'=>true,'allowed_idas'=>[1],'journal_key'=>str_repeat('x',32),'agreement'=>AGREEMENT,'admin'=>ADMIN,
        'issuer_file'=>$issuerPath,'issuer_sha256'=>hash_file('sha256',$issuerPath),'issuer_approved'=>true,
        'allow_enroll'=>true,'capture_approved'=>true,'billing_approved'=>true,'cbu_approved'=>false,'environment'=>'produccion'];
    $cfg=['mode'=>'phantom','ca_file'=>__FILE__,'siro'=>FIXTURE,'debit_enrollment'=>$d,
        'customer_id_field'=>'ID','api_user'=>'fixture','api_pass'=>'fixture','phantom_url'=>'https://fixture.invalid'];
    $ph=new Phantom($cfg,$temp,new FixtureSubscriber());
    $ph->scope([1]);
    $production=['environment'=>'produccion'];
    $action=static function(string $route,array $data,array $edit=[]) use($ph,$cfg,$temp) {
        $c=$cfg;
        $c['debit_enrollment']=$edit+$c['debit_enrollment'];
        return debitPortal($c,$temp,$ph,1,$route,$data);
    };
    unset($_SERVER['HTTPS']);
    scenario('reject plain HTTP',[],fn()=>$action('debit-info',[]),'NOT_FOUND',$production);
    $_SERVER['HTTPS']='on';
    foreach ([1=>true,5=>true,725=>true,0=>false] as $id=>$expected) {
        $general=$cfg;
        $general['debit_enrollment']['all_services']=true;
        if (debitPortalEnabled($general,$id)!==$expected) throw new \LogicException('general access');
        ++$count;
    }
    foreach([['allowed_idas'=>[5]],['enabled'=>false],['environment'=>'homologacion'],['journal_key'=>'']] as $edit)
        scenario('reject unapproved service',[],fn()=>$action('debit-info',[],$edit),'NOT_FOUND',$production);
    foreach(['allow_enroll','capture_approved','billing_approved','issuer_approved'] as $key)
        scenario('gates '.$key,[],fn()=>$action('debit-enroll',[],[$key=>false]),'FORBIDDEN',$production);
    scenario('CBU excluded from pilot',[],fn()=>$action('debit-enroll',['method'=>'account']),'FORBIDDEN',$production);
    scenario('catalog hash',[],fn()=>$action('debit-enroll',[],['issuer_sha256'=>str_repeat('0',64)]),'FORBIDDEN',$production);
    $empty=[...AUTHORIZATION,EMPTY_LOOKUP,PAGE_OK,CONTROL_OK,EMPTY_LOOKUP];
    scenario('both pilot methods available',$empty,fn()=>$action('debit-info',[],['cbu_approved'=>true])['methods'],['card','account'],$production);
    scenario('BIN lookup',[],fn()=>$action('debit-issuer',['prefix'=>substr(CARD,0,8)]),['type'=>'VS'],$production);
    $send=['consent'=>true,'nonce'=>$_SESSION['debit_challenge']['nonce'],'method'=>'card','number'=>CARD];
    scenario('approved production configuration with mock only',
        [...$empty,['Adhesiones',200,VISA+ACTIVE,VISA],[LOOKUP,200,[VISA+ACTIVE]]],
        fn()=>array_diff_key($action('debit-enroll',$send),['cancelNonce'=>1]),['state'=>'registered','type'=>'VS','last'=>'0002','date'=>ACTIVE['fechaAlta']],$production);
    scenario('immediate replay',[],fn()=>$action('debit-enroll',$send),'SERVICE_RATE_LIMIT',$production);
    $original=$_SESSION['debit_cancel'];
    $confirm=['consent'=>true,'nonce'=>$original['nonce']];
    foreach (['declined','service changed','expired','missing confirmation'] as $invalidCase) {
        $_SESSION['debit_cancel']=$original;
        $body=$confirm;
        if ($invalidCase==='declined') $body['consent']=false;
        if ($invalidCase==='service changed') $_SESSION['debit_cancel']['scope']='previous-service';
        if ($invalidCase==='expired') $_SESSION['debit_cancel']['until']=time()-1;
        if ($invalidCase==='missing confirmation') unset($body['nonce']);
        unset($_SESSION['debit_debit-cancel_1']);
        scenario($invalidCase.' prevents bank request',[],fn()=>$action('debit-cancel',$body),'DEBIT_EXPIRED',$production);
    }
    $activeLookup=[LOOKUP,200,[VISA+ACTIVE]];
    $closedRow=['fechaBaja'=>'2026-12-17T00:00:00']+VISA+ACTIVE;
    $timedOut=['Adhesiones/Desactivar/'.TARGET,0,null,['nro_cpe'=>TARGET]];
    foreach ([
        'timeout but cancellation recorded'=>[[LOOKUP,200,[$closedRow]],['state'=>'cancelled']],
        'timeout while still active'=>[$activeLookup,['state'=>'cancel_unconfirmed']],
        'empty lookup without dated cancellation'=>[[LOOKUP,200,[]],['state'=>'cancel_unconfirmed']],
        'bank unavailable on verification'=>[[LOOKUP,503,[]],'DEBIT_HTTP']
    ] as $case=>[$after,$expected]) {
        $_SESSION['debit_cancel']=$original;
        unset($_SESSION['debit_debit-cancel_1']);
        scenario($case,[...AUTHORIZATION,$activeLookup,$timedOut,$after],fn()=>$action('debit-cancel',$confirm),$expected,$production);
    }
    $_SESSION['debit_cancel']=$original;
    unset($_SESSION['debit_debit-cancel_1']);
    $cancel=['consent'=>true,'nonce'=>$_SESSION['debit_cancel']['nonce']];
    $closed=['fechaBaja'=>'2026-12-17T00:00:00']+VISA+ACTIVE;
    scenario('cancel with explicit confirmation and independent lookup',
        [...AUTHORIZATION,[LOOKUP,200,[VISA+ACTIVE]],['Adhesiones/Desactivar/'.TARGET,200,$closed,['nro_cpe'=>TARGET]],[LOOKUP,200,[$closed]]],
        fn()=>$action('debit-cancel',$cancel),['state'=>'cancelled'],$production);
    unset($_SESSION['debit_debit-cancel_1']);
    scenario('spent confirmation cannot replay',[],fn()=>$action('debit-cancel',$cancel),'DEBIT_EXPIRED',$production);
    foreach([['expires'=>time()-1],['environment'=>'homologacion'],['source'=>'']] as $edit) {
        file_put_contents($issuerPath,json_encode($edit+$feed));
        if(debitCatalog(['issuer_sha256'=>hash_file('sha256',$issuerPath)]+$d)!==[]) throw new \LogicException('unsafe catalog');
        $count++;
    }
} finally {
    foreach(glob($temp.'/*') as $file) if(is_file($file)) unlink($file);
    rmdir($temp);
}
echo $count;
