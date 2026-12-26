<?php
declare(strict_types=1);
namespace MiUsittel;
require_once __DIR__.'/Siro.php';

interface PaymentAttempts {
    // Callback receives state and a durable save operation inside one exclusive transaction.
    public function transaction(callable $callback): mixed;
}
final class PaymentStore implements PaymentAttempts {
    public function __construct(private string $dir) {}
    // Serialize concurrent SIRO checks for the same operation without keeping
    // the entire payments file locked. Use a bounded number of lock files.
    public function checking(string $id,callable $callback): array {
        return locked($this->dir.'/siro-check-'.substr($id,0,2).'.lock',$callback);
    }
    public function transaction(callable $callback): mixed {
        return locked($this->dir.'/siro-attempts.lock',function() use ($callback) {
            $path=$this->dir.'/siro-attempts.json';
            try {$state=is_file($path)?json_decode(file_get_contents($path),true,64,JSON_THROW_ON_ERROR):['version'=>1,'attempts'=>[],'counters'=>[]];}
            catch(\Throwable) {throw new Failure('PAYMENT_STORAGE');}
            if(($state['version']??null)!==1 || !is_array($state['attempts']??null) || !is_array($state['counters']??null)) throw new Failure('PAYMENT_STORAGE');
            $save=function() use (&$state,$path) {
                $temp=$path.'.'.bin2hex(random_bytes(8)).'.tmp';$h=null;
                try {
                    $json=json_encode($state,JSON_THROW_ON_ERROR);$h=fopen($temp,'xb');
                    if(!$h || !chmod($temp,0600) || fwrite($h,$json)!==strlen($json) || !fflush($h) || !fsync($h)) throw new Failure('PAYMENT_STORAGE');
                    fclose($h);$h=null;if(!rename($temp,$path)) throw new Failure('PAYMENT_STORAGE');
                } finally {if(is_resource($h))fclose($h);if(is_file($temp))unlink($temp);}
            };
            return $callback($state,$save);
        });
    }
}
function paymentRequest(array $a,array $s): array {
    $returnBase=rtrim($s['return_base'],'/');
    $returnQuery='route=payment-return&attempt='.$a['attempt_id'];
    return ['nro_cliente_empresa'=>$a['cpe'],'nro_comprobante'=>$a['receipt'],'Concepto'=>'Factura'.$a['idt'],
        'Importe'=>$a['cents']/100,'URL_OK'=>$returnBase.'/api.php?'.$returnQuery.'&result=ok',
        'URL_ERROR'=>$returnBase.'/api.php?'.$returnQuery.'&result=error','IdReferenciaOperacion'=>$a['reference']];
}
function paymentBinRejected(array $row): bool {
    $message=$row['MensajeResultado']??null;
    return ($row['Estado']??null)==='ERROR' && ($row['PagoExitoso']??null)===false
        && array_key_exists('FechaOperacion',$row) && $row['FechaOperacion']===null
        && is_string($message) && preg_match('/^par[aá]metro no v[aá]lido: bin$/iuD',trim($message))===1;
}
function noCompetingSiroPayment(array $rows,array $attempt): bool {
    foreach($rows as $row) {
        $request=$row['Request'];
        if(($request['nro_comprobante']??null)===$attempt['receipt']) continue;
        if(($request['nro_cliente_empresa']??null)!==$attempt['cpe'] || ($row['PagoExitoso']??null)!==false
            || !array_key_exists('FechaOperacion',$row) || $row['FechaOperacion']!==null) return false;
        if(in_array($row['Estado']??null,['CANCELADA','RECHAZADA'],true) || paymentBinRejected($row)) continue;
        // SIRO gives an unstarted checkout without a custom deadline 15 minutes.
        $registered=$row['FechaRegistro']??null;
        if(($row['Estado']??null)!=='GENERADA' || !array_key_exists('FechaExpiracion',$request)
            || $request['FechaExpiracion']!==null || ($request['UsarVencimientosComprobante']??false)!==false
            || !is_string($registered) || !preg_match('/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,7})?$/D',$registered,$date)) return false;
        $created=\DateTimeImmutable::createFromFormat('!Y-m-d\TH:i:s',$date[1],new \DateTimeZone('America/Argentina/Buenos_Aires'));
        if(!$created || $created->format('Y-m-d\TH:i:s')!==$date[1] || $created->getTimestamp()>=time()-900) return false;
    }
    return true;
}
function paymentPublic(array $a,bool $checkout=false): array {
    $posting=$a['posting_state']??'NOT_POSTED';
    // Reopening this exact SIRO hash is not a second creation. SIRO owns the
    // single-use checkout protection, including delayed/in-flight results.
    $resumable=in_array($a['state'],['PENDING','UNCONFIRMED'],true) && $posting==='NOT_POSTED' && ($a['check_reason']??null)!=='VERIFIED_BIN_BLOCKED'
        && is_string($a['hash']??null) && preg_match('/^[a-f0-9]{64}$/D',$a['hash'])===1;
    $r=['attempt_id'=>$a['attempt_id'],'idt'=>$a['idt'],'amount'=>$a['cents']/100,'state'=>$a['state'],
        'intent_created'=>$a['hash']!==null,'siro_payment_confirmed'=>$a['state']==='CONFIRMED','phantom_payment_posted'=>$posting==='POSTED',
        'phantom_posting_state'=>$posting,'can_post_to_phantom'=>false,
        'accreditation_state'=>$a['accreditation_state']??'WAITING',
        'created_at'=>$a['created_at'],'updated_at'=>$a['updated_at'],'can_resume'=>$resumable,
        'phase'=>match($a['state']) {'CREATING'=>'SIRO_INTENT_CREATING','PENDING'=>'SIRO_PENDING','CONFIRMED'=>'SIRO_CONFIRMED','CANCELLED'=>'SIRO_CANCELLED','REJECTED'=>'SIRO_REJECTED',default=>'SIRO_UNKNOWN'}];
    if($checkout && $r['can_resume']) $r['checkout_url']=siroCheckout($a['hash']);
    return $r;
}
function paymentResult(array $row,array $a,array $s): array {
    $request=$row['Request']??null;
    if(!is_array($request) || array_is_list($request) || !is_bool($row['PagoExitoso']??null) || !is_string($row['Estado']??null)
        || !is_string($row['IdOperacion']??null) || !preg_match('/^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$/D',$row['IdOperacion'])) throw new Failure('SIRO_FORMAT');
    $ref=$row['idReferenciaOperacion']??$row['IdReferenciaOperacion']??null;
    if($ref!==$a['reference'] || (isset($row['IdReferenciaOperacion']) && $row['IdReferenciaOperacion']!==$a['reference'])) throw new Failure('PAYMENT_MISMATCH');
    $expected=paymentRequest($a,$s);
    foreach(['nro_cliente_empresa','nro_comprobante','IdReferenciaOperacion','URL_OK','URL_ERROR'] as $field) if(($request[$field]??null)!==$expected[$field]) throw new Failure('PAYMENT_MISMATCH');
    if(paymentCents($request['Importe']??null)!==$a['cents'] || (isset($row['Hash']) && $a['hash']!==null && $row['Hash']!==$a['hash'])) throw new Failure('PAYMENT_MISMATCH');
    $state=match(true) {
        $row['PagoExitoso']===true && $row['Estado']==='PROCESADA'=>'CONFIRMED',
        $row['PagoExitoso']===false && $row['Estado']==='CANCELADA'=>'CANCELLED',
        $row['PagoExitoso']===false && $row['Estado']==='RECHAZADA'=>'REJECTED',
        $row['PagoExitoso']===false && in_array($row['Estado'],['GENERADA','REGISTRADA'],true)=>'PENDING',
        default=>'UNCONFIRMED',
    };
    return ['state'=>$state,'result_id'=>$row['IdOperacion']];
}
final class Payments {
    public function __construct(private PaymentAttempts $store,private SiroGateway $siro,private array $s,private ?\Closure $promise=null) {}
    // Called with the attempt-store lock held. Persist before the external write:
    // an uncertain response or crashed worker must never extend/repeat a promise.
    private function confirmedPromise(array &$state,array &$a,callable $save): void {
        if($this->promise===null || $a['state']!=='CONFIRMED' || ($a['auto_promise_eligible']??false)!==true || isset($a['auto_promise'])) return;
        foreach($state['attempts'] as $other) {
            $previous=$other['auto_promise']??[];
            if($other['attempt_id']!==$a['attempt_id'] && $other['ida']===$a['ida']
                && in_array($previous['state']??null,['CREATED','REQUESTING','REVIEW_REQUIRED'],true)
                && strtotime($previous['requested_at']??'1970-01-01')>time()-72*3600) {
                $a['auto_promise']=['state'=>'EXISTING_REQUEST'];$state['attempts'][$a['attempt_id']]=$a;$save();return;
            }
            if($other['attempt_id']!==$a['attempt_id'] && ($other['result_id']??null)===$a['result_id'] && isset($other['auto_promise'])) {
                $a['auto_promise']=['state'=>'DUPLICATE_OPERATION'];$state['attempts'][$a['attempt_id']]=$a;$save();return;
            }
        }
        $a['auto_promise']=['state'=>'REQUESTING','hours'=>72,'requested_at'=>gmdate('c')];
        $state['attempts'][$a['attempt_id']]=$a;$save();
        try {
            $result=($this->promise)($a['ida'],$a['idt']);
            if(!in_array($result,['CREATED','NOT_SUSPENDED','ALREADY_SETTLED'],true)) throw new Failure('PROMISE_RESPONSE');
            $a['auto_promise']['state']=$result;
        } catch(\Throwable) {
            $a['auto_promise']['state']='REVIEW_REQUIRED';
            error_log('mi-usittel event=AUTO_PROMISE_REVIEW_REQUIRED');
        }
        $state['attempts'][$a['attempt_id']]=$a;$save();
    }
    public function list(int $ida,?callable $invoice=null): array {
        $items=$this->store->transaction(fn($state)=>array_filter($state['attempts'],fn($a)=>$a['ida']===$ida));
        if($invoice!==null) {
            $pending=array_filter($items,static fn($a)=>$a['state']==='CONFIRMED' && ($a['accreditation_state']??null)!=='SETTLED');
            $items=array_replace($items,$this->checkAccreditations($pending,$invoice));
        }
        return array_map(__NAMESPACE__.'\\paymentPublic',array_reverse(array_values($items)));
    }
    // Read invoice settlement only; never creates a receipt or attributes a bank operation.
    public function accreditation(int $ida,string $id,callable $invoice): array {
        $a=$this->store->transaction(function($state) use($ida,$id) {
            $a=$state['attempts'][$id]??null;
            if(!$a || $a['ida']!==$ida) throw new Failure('PAYMENT_NOT_FOUND',404);
            return $a;
        });
        return paymentPublic($this->checkAccreditations([$id=>$a],$invoice)[$id]);
    }
    private function checkAccreditations(array $snapshot,callable $invoice): array {
        // External reads run outside the journal lock. Commit all observations
        // together without overwriting an attempt updated by another request.
        $updates=[];
        foreach($snapshot as $id=>$a) {
            if($a['state']!=='CONFIRMED' || time()-($a['accreditation_checked_at']??0)<5) continue;
            try {
                $row=$invoice($a['idt']);
                $this->assertPostingInvoice($row,$a,$a['ida']);
                $a['accreditation_state']=$row['Estado']==='PAGADA'?'SETTLED':'WAITING';
            } catch(\Throwable) {
                $a['accreditation_state']='UNKNOWN';
            }
            $a['accreditation_checked_at']=time();
            $updates[$id]=$a;
        }
        if(!$updates) return $snapshot;
        return $this->store->transaction(static function(&$state,$save) use($snapshot,$updates) {
            $changed=false;
            foreach($updates as $id=>$a) {
                $current=$state['attempts'][$id]??null;
                if(!$current || $current['ida']!==$a['ida']) throw new Failure('PAYMENT_NOT_FOUND',404);
                if($current!==$snapshot[$id]) {
                    $snapshot[$id]=$current;
                    continue;
                }
                $snapshot[$id]=$state['attempts'][$id]=$a;
                $changed=true;
            }
            if($changed) $save();
            return $snapshot;
        });
    }
    public function create(int $ida,string $idt,callable $invoice): array {
        if($ida<1) throw new Failure('FORBIDDEN',403);
        $row=$invoice();
        $result=$this->store->transaction(function(&$state,$save) use($ida,$idt,$row) {
            // Never clear a pending/unknown/confirmed attempt merely because Phantom is still IMPAGA.
            if(invoiceId($row['IDT']??null)!==$idt || (isset($row['IDA']) && !in_array($row['IDA'],[$ida,(string)$ida],true))) throw new Failure('INVOICE_OWNERSHIP',403);
            if(($row['Estado']??null)!=='IMPAGA') throw new Failure('PAYMENT_NOT_UNPAID',409);
            $cents=paymentCents($row['Total']??null);$cpe=$row['SIRO_CE']??null;
            if(!is_string($cpe) || !preg_match('/^[0-9]{19}$/D',$cpe)) throw new Failure('PAYMENT_CPE');
            // A later non-terminal record must never hide an already confirmed payment.
            foreach($state['attempts'] as $a) if($a['ida']===$ida && $a['idt']===$idt && $a['state']==='CONFIRMED') {
                if($a['cents']!==$cents || $a['cpe']!==$cpe) throw new Failure('PAYMENT_INVOICE_CHANGED',409);
                return paymentPublic($a);
            }
            foreach(array_reverse($state['attempts']) as $a) if($a['ida']===$ida && $a['idt']===$idt && !in_array($a['state'],['CANCELLED','REJECTED'],true)) {
                if($a['cents']!==$cents || $a['cpe']!==$cpe) throw new Failure('PAYMENT_INVOICE_CHANGED',409);
                return paymentPublic($a); // Existing checkout must pass resume's fresh checks.
            }
            // Keep all reservations, including uncertain attempts. Leave headroom
            // for JSON decoding and atomic saves on this single PHP host.
            $count=count($state['attempts']);
            if($count>=8000 && $count%500===0) error_log('mi-usittel event=PAYMENT_STORAGE_HIGH attempts='.$count);
            $memory=ini_parse_quantity(ini_get('memory_limit'));
            if($memory>0 && memory_get_usage(true)>$memory*0.65) throw new Failure('PAYMENT_STORAGE_LIMIT');
            $recent=array_filter($state['attempts'],fn($a)=>$a['ida']===$ida && strtotime($a['created_at'])>time()-900);
            if(count($recent)>=5) throw new Failure('PAYMENT_RATE_LIMIT',429);
            $next=max($this->s['receipt_start'],($state['counters'][$cpe]??($this->s['receipt_start']-1))+1);
            if($next>$this->s['receipt_end']) throw new Failure('PAYMENT_SEQUENCE_EXHAUSTED');
            if($this->s['receipt_end']-$next<5) error_log('mi-usittel event=PAYMENT_SEQUENCE_LOW');
            do {$id=bin2hex(random_bytes(16));} while(isset($state['attempts'][$id]));
            do {$receipt=(string)random_int(100000000000000,999999999999999).str_pad((string)$next,5,'0',STR_PAD_LEFT);} while(in_array($receipt,array_column($state['attempts'],'receipt'),true));
            $now=gmdate('c');$a=['attempt_id'=>$id,'ida'=>$ida,'idt'=>$idt,'cents'=>$cents,'cpe'=>$cpe,'receipt'=>$receipt,
                'reference'=>$idt.';'.paymentDecimal($cents).';','hash'=>null,'result_id'=>null,'state'=>'CREATING','posting_state'=>'NOT_POSTED',
                'posting_reference'=>null,'posted_at'=>null,'created_at'=>$now,'updated_at'=>$now,'checked_at'=>0,
                'auto_promise_eligible'=>$this->promise!==null];
            $state['counters'][$cpe]=$next;$state['attempts'][$id]=$a;$save(); // Durable reservation BEFORE the external POST.
            return ['reservation'=>$a];
        });
        if(!isset($result['reservation'])) {
            return $result['can_resume'] ? $this->resume($ida,$result['attempt_id'],$invoice) : $result;
        }
        // Only the creator of the durable reservation can send this POST.
        $reservation=$result['reservation'];
        $a=$reservation;
        try {
            $r=$this->siro->create(paymentRequest($a,$this->s));
            $hash=$r['Hash']??null;$url=$r['Url']??$r['URL']??null;
            if(!is_string($hash) || !is_string($url) || $url!==siroCheckout($hash)) throw new Failure('SIRO_CHECKOUT');
            $a['hash']=$hash;$a['state']='PENDING';
        } catch(\Throwable $error) {
            $a['state']='UNCONFIRMED';
            $reason=$error instanceof Failure && in_array($error->kind,['SIRO_SESSION','SIRO_TIMEOUT','SIRO_NETWORK','SIRO_HTTP','SIRO_FORMAT','SIRO_CHECKOUT'],true) ? $error->kind : 'UNEXPECTED';
            error_log('mi-usittel event=SIRO_CREATE_'.$reason.' ref='.substr($a['attempt_id'],0,10));
        }
        return $this->store->transaction(function(&$state,$save) use($reservation,$a) {
            $id=$a['attempt_id'];
            if($state['attempts'][$id]!==$reservation) return paymentPublic($state['attempts'][$id]);
            $a['updated_at']=gmdate('c');
            $state['attempts'][$id]=$a;
            $save();
            return paymentPublic($a,true);
        });
    }
    public function reconcile(int $ida,string $id,bool $force=false): array {
        if($ida<1 || !preg_match('/^[a-f0-9]{32}$/D',$id)) throw new Failure('FORBIDDEN',403);
        $check=fn()=>$this->checkAttempt($ida,$id,$force);
        return $this->store instanceof PaymentStore ? $this->store->checking($id,$check) : $check();
    }
    private function checkAttempt(int $ida,string $id,bool $force): array {
        $snapshot=$this->store->transaction(function(&$state,$save) use($ida,$id,$force) {
            $a=$state['attempts'][$id]??null;
            if(!$a || $a['ida']!==$ida) throw new Failure('PAYMENT_NOT_FOUND',404);
            if($a['state']==='CONFIRMED') {
                $this->confirmedPromise($state,$a,$save);return paymentPublic($a);
            }
            if(!$force && time()-$a['checked_at']<5) return paymentPublic($a);
            // A concurrent create owns the POST until its transport timeout.
            if($a['state']==='CREATING' && strtotime($a['created_at'])>time()-110) return paymentPublic($a);
            return ['attempt'=>$a];
        });
        if(!isset($snapshot['attempt'])) return $snapshot;
        $previous=$snapshot['attempt'];
        $a=$this->queryStatus($previous);
        return $this->store->transaction(function(&$state,$save) use($id,$previous,$a) {
            // Ignore late replies when another request already updated this attempt.
            if($state['attempts'][$id]!==$previous) return paymentPublic($state['attempts'][$id]);
            $a['checked_at']=time();
            $a['updated_at']=gmdate('c');
            $state['attempts'][$id]=$a;
            $save();
            $this->confirmedPromise($state,$a,$save);
            return paymentPublic($a);
        });
    }
    private function queryStatus(array $a): array {
        $stage='CONSULT';
        try {
            $rows=$this->siro->consult($a);
            if(!array_is_list($rows) || count($rows)>100) throw new Failure('SIRO_FORMAT');
            $matches=[];
            foreach($rows as $row) {
                if(!is_array($row) || !is_array($row['Request']??null)) throw new Failure('SIRO_FORMAT');
                if(($row['Request']['nro_comprobante']??null)===$a['receipt']) $matches[]=$row;
            }
            if(count($matches)>1) throw new Failure('PAYMENT_AMBIGUOUS');
            if(count($matches)===1) {
                $v=paymentResult($matches[0],$a,$this->s);
                $a['check_reason']='VERIFIED';
                if($a['hash']!==null) {
                    $stage='RESULT';
                    $result=$this->siro->result($a['hash'],$v['result_id']);
                    $verified=paymentResult($result,$a,$this->s);
                    if($verified['result_id']!==$v['result_id'] || ($v['state']==='CONFIRMED' && $verified['state']!=='CONFIRMED')) throw new Failure('PAYMENT_MISMATCH');
                    $v=$verified;
                    if(paymentBinRejected($matches[0]) && paymentBinRejected($result)) {
                        $safeToRetry=noCompetingSiroPayment($rows,$a);
                        $v['state']=$safeToRetry?'REJECTED':'UNCONFIRMED';
                        $a['check_reason']=$safeToRetry?'VERIFIED_BIN_REJECTED':'VERIFIED_BIN_BLOCKED';
                    }
                }
                $a['state']=$v['state'];$a['result_id']=$v['result_id'];
            } else {$a['state']='UNCONFIRMED';$a['check_reason']='CONSULT_NO_MATCH';} // Absence never authorizes a new intent.
        } catch(\Throwable $error) {
            $a['state']='UNCONFIRMED';
            $codes=['SIRO_FORMAT','SIRO_TIMEOUT','SIRO_NETWORK','SIRO_HTTP','SIRO_SESSION','SIRO_DATE','PAYMENT_MISMATCH','PAYMENT_AMBIGUOUS','PAYMENT_AMOUNT'];
            $code=$error instanceof Failure && in_array($error->kind,$codes,true)?$error->kind:'UNEXPECTED';
            $a['check_reason']=$stage.'_'.$code; // Fixed codes only; no raw response or sensitive data.
        }
        if ($a['state']==='UNCONFIRMED') error_log('mi-usittel event=SIRO_CHECK_'.$a['check_reason'].' ref='.substr($a['attempt_id'],0,10));
        return $a;
    }
    // Called only by the explicit Pagar action. A verified cancellation can
    // replace a dead checkout; load/reconcile never creates a payment intent.
    public function open(int $ida,string $id,callable $invoice): array {
        $existing=$this->store->transaction(function(&$state) use($ida,$id) {
            if($ida<1 || !preg_match('/^[a-f0-9]{32}$/D',$id) || !isset($state['attempts'][$id]) || $state['attempts'][$id]['ida']!==$ida) throw new Failure('PAYMENT_NOT_FOUND',404);
            return paymentPublic($state['attempts'][$id]);
        });
        $result=in_array($existing['state'],['CANCELLED','REJECTED'],true)
            ? $this->reconcile($ida,$id,true) : $this->resume($ida,$id,$invoice);
        if(!in_array($result['state'],['CANCELLED','REJECTED'],true) || $result['phantom_posting_state']!=='NOT_POSTED') return $result;
        // create() serializes reservations and reuses any concurrent active
        // attempt instead of creating twice. Revalidate the exact invoice.
        return $this->create($ida,$result['idt'],fn()=>$invoice($result['idt']));
    }
    public function resume(int $ida,string $id,callable $invoice): array {
        if($ida<1 || !preg_match('/^[a-f0-9]{32}$/D',$id)) throw new Failure('FORBIDDEN',403);
        $existing=$this->store->transaction(function(&$state) use($ida,$id) {
            $a=$state['attempts'][$id]??null;
            if(!$a || $a['ida']!==$ida) throw new Failure('PAYMENT_NOT_FOUND',404);
            return paymentPublic($a);
        });
        if(!$existing['can_resume']) return $existing;
        // Check for a confirmed payment before reopening the SAME checkout.
        // Empty/failed queries remain unknown, never evidence for a new intent.
        $verified=$this->reconcile($ida,$id,true);
        if(!$verified['can_resume']) return $verified;
        $row=$invoice($verified['idt']);
        return $this->store->transaction(function(&$state) use($ida,$id,$row) {
            $a=$state['attempts'][$id]??null;
            if(!$a || $a['ida']!==$ida) throw new Failure('PAYMENT_NOT_FOUND',404);
            if(!paymentPublic($a)['can_resume']) return paymentPublic($a);
            foreach($state['attempts'] as $other) {
                if($other['ida']===$ida && $other['idt']===$a['idt'] && $other['state']==='CONFIRMED') return paymentPublic($other);
            }
            if(invoiceId($row['IDT']??null)!==$a['idt'] || (isset($row['IDA']) && !in_array($row['IDA'],[$ida,(string)$ida],true))) throw new Failure('INVOICE_OWNERSHIP',403);
            if(($row['Estado']??null)!=='IMPAGA') throw new Failure('PAYMENT_NOT_UNPAID',409);
            if(paymentCents($row['Total']??null)!==$a['cents'] || ($row['SIRO_CE']??null)!==$a['cpe']) throw new Failure('PAYMENT_INVOICE_CHANGED',409);
            return paymentPublic($a,true);
        });
    }
    public function postingPreflight(int $ida,callable $invoice,callable $crmUnpaid): array {
        if($ida<1) throw new Failure('FORBIDDEN',403);
        return $this->store->transaction(function(&$state) use($ida,$invoice,$crmUnpaid) {
            $candidates=array_values(array_filter($state['attempts'],static fn($a)=>($a['ida']??null)===$ida && ($a['state']??null)==='CONFIRMED'
                && ($a['posting_state']??'NOT_POSTED')==='NOT_POSTED'));
            if($candidates===[]) throw new Failure('CANDIDATE_NOT_FOUND',404);
            if(count($candidates)!==1) throw new Failure('CANDIDATE_AMBIGUOUS',409);
            $a=$candidates[0];
            $this->assertConfirmedAttempt($a);
            $row=$invoice($a['idt']);$this->assertPostingInvoice($row,$a,$ida);
            if(($row['Estado']??null)!=='IMPAGA') throw new Failure('PHANTOM_ALREADY_SETTLED',409);
            phantomCrmUnpaidRecord($crmUnpaid($a['idt']),$a['idt'],$ida,$a['cents']);
            return ['siro_confirmed'=>true,'rest_unpaid'=>true,'crm_unpaid'=>true,'ida_matches'=>true,
                'idt_matches'=>true,'amount_matches'=>true,'posting_previous'=>false,'code'=>'READY_FOR_CONTROLLED_POST'];
        });
    }
    public function postToPhantom(int $ida,string $id,callable $invoice,callable $crmUnpaid,callable $post): array {
        if($ida<1 || !preg_match('/^[a-f0-9]{32}$/D',$id)) throw new Failure('FORBIDDEN',403);
        return $this->store->transaction(function(&$state,$save) use($ida,$id,$invoice,$crmUnpaid,$post) {
            $a=$state['attempts'][$id]??null;
            if(!$a || $a['ida']!==$ida) throw new Failure('PAYMENT_NOT_FOUND',404);
            $a['posting_state']??='NOT_POSTED';$a['posting_reference']??=null;$a['posted_at']??=null;
            if($a['posting_state']==='POSTED') return paymentPublic($a);
            $this->assertConfirmedAttempt($a);
            $row=$invoice($a['idt']);$this->assertPostingInvoice($row,$a,$ida);
            if(($row['Estado']??null)!=='IMPAGA') {
                if(in_array($a['posting_state'],['POSTING','POST_UNCONFIRMED'],true)) {
                    try {$a['posting_state']=$crmUnpaid($a['idt'])===[]?'POSTED':'POST_UNCONFIRMED';}
                    catch(\Throwable) {$a['posting_state']='POST_UNCONFIRMED';}
                } else $a['posting_state']='ALREADY_SETTLED';
                if($a['posting_state']==='POSTED')$a['posted_at']=gmdate('c');
                $a['updated_at']=gmdate('c');$state['attempts'][$id]=$a;$save();return paymentPublic($a);
            }
            // An uncertain previous POST is reconciled by reading Phantom; it is never repeated blindly.
            if(in_array($a['posting_state'],['POSTING','POST_UNCONFIRMED','NEEDS_REVIEW','ALREADY_SETTLED'],true)) return paymentPublic($a);
            try {phantomCrmUnpaidRecord($crmUnpaid($a['idt']),$a['idt'],$ida,$a['cents']);}
            catch(\Throwable) {$a['posting_state']='NEEDS_REVIEW';$a['updated_at']=gmdate('c');$state['attempts'][$id]=$a;$save();return paymentPublic($a);}
            $a['posting_reference']='SIRO '.strtolower($a['result_id']);$a['posting_state']='POSTING';$a['updated_at']=gmdate('c');
            $state['attempts'][$id]=$a;$save();
            $ack='UNKNOWN';$transportFailed=false;
            try {$ack=$post($a['idt'],$a['cents'],$a['posting_reference']);}
            catch(\Throwable) {$transportFailed=true;}
            try {
                $after=$invoice($a['idt']);$this->assertPostingInvoice($after,$a,$ida);
                if(($after['Estado']??null)!=='IMPAGA') {
                    $rows=$crmUnpaid($a['idt']);
                    $a['posting_state']=$rows===[]?'POSTED':'POST_UNCONFIRMED';
                } else $a['posting_state']=$ack==='ERROR' && !$transportFailed?'NEEDS_REVIEW':'POST_UNCONFIRMED';
            } catch(\Throwable) {$a['posting_state']='POST_UNCONFIRMED';}
            if($a['posting_state']==='POSTED')$a['posted_at']=gmdate('c');
            $a['updated_at']=gmdate('c');$state['attempts'][$id]=$a;$save();return paymentPublic($a);
        });
    }
    private function assertConfirmedAttempt(array $a): void {
        if(($a['state']??null)!=='CONFIRMED' || !is_string($a['hash']??null) || !is_string($a['result_id']??null)) throw new Failure('PAYMENT_NOT_CONFIRMED',409);
        $verified=paymentResult($this->siro->result($a['hash'],$a['result_id']),$a,$this->s);
        if($verified['state']!=='CONFIRMED' || $verified['result_id']!==$a['result_id']) throw new Failure('PAYMENT_NOT_CONFIRMED',409);
    }
    private function assertPostingInvoice(array $row,array $a,int $ida): void {
        if(invoiceId($row['IDT']??null)!==$a['idt'] || (isset($row['IDA']) && !in_array($row['IDA'],[$ida,(string)$ida],true))) throw new Failure('INVOICE_OWNERSHIP',403);
        if(paymentCents($row['Total']??null)!==$a['cents']) throw new Failure('PAYMENT_INVOICE_CHANGED',409);
        if(!is_string($row['Estado']??null) || !in_array($row['Estado'],['IMPAGA','PAGADA'],true)) throw new Failure('PAYMENT_INVOICE_CHANGED',409);
    }
}
