<?php
declare(strict_types=1);
namespace MiUsittel;
require_once __DIR__.'/DebitEnrollment.php';

function debitPortalEnabled(array $c,?int $selected): bool {
    $d=$c['debit_enrollment']??null;
    return $selected!==null && $selected>0 && ($c['mode']??null)==='phantom' && is_array($d)
        && ($d['enabled']??false)===true && ($d['environment']??null)==='produccion'
        && ((($d['all_services']??false)===true) || in_array($selected,is_array($d['allowed_idas']??null)?$d['allowed_idas']:[],true))
        && !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS']!=='off'
        && is_string($d['journal_key']??null) && strlen($d['journal_key'])>=32
        && is_string($d['agreement']??null) && preg_match('/^\d{10}$/D',$d['agreement'])
        && is_string($d['admin']??null) && preg_match('/^\d{11}$/D',$d['admin'])
        && (bool)getenv('MI_USITTEL_RUNTIME');
}

// A separately provisioned private file. Reject stale, changed or synthetic issuer data.
function debitCatalog(array $d): array {
    if(($d['issuer_approved']??false)!==true || !is_string($d['issuer_file']??null) ||
        !is_string($d['issuer_sha256']??null) || !preg_match('/^[a-f0-9]{64}$/D',$d['issuer_sha256'])) return [];
    $path=realpath($d['issuer_file']);
    if(!$path || insideRepo($path) || !is_file($path) || !is_readable($path) ||
        filesize($path)>16777216) return [];
    $text=file_get_contents($path);
    if($text===false || !hash_equals($d['issuer_sha256'],hash('sha256',$text))) return [];
    $dataset=json_decode($text,true,6);
    if(!is_array($dataset) || !is_int($dataset['expires']??null) || $dataset['expires']<=time() ||
        ($dataset['environment']??null)!=='produccion' || !is_array($dataset['prefixes']??null) ||
        !is_string($dataset['source']??null) || trim($dataset['source'])==='') return [];
    return $dataset['prefixes'];
}

function debitPortal(array $c,string $dir,Phantom $ph,int $ida,string $route,#[\SensitiveParameter] array $payload): array {
    if(!debitPortalEnabled($c,$ida)) throw new Failure('NOT_FOUND',404);
    $d=$c['debit_enrollment'];
    $canWrite=($d['allow_enroll']??false)===true && ($d['capture_approved']??false)===true
        && ($d['billing_approved']??false)===true;
    $catalog=$canWrite?debitCatalog($d):[];
    $methods=[];
    $verifyAtBank=($d['verify_card_at_bank']??false)===true;
    if ($canWrite && ($catalog!==[] || $verifyAtBank)) $methods[]='card';
    if ($canWrite && ($d['cbu_approved']??false)===true) $methods[]='account';
    $canWrite=$methods!==[];
    if($route!=='debit-info' && !$canWrite) throw new Failure('FORBIDDEN',403);
    if ($route==='debit-enroll' && !in_array($payload['method']??null,$methods,true)) throw new Failure('FORBIDDEN',403);
    serviceReadLimit('debit_'.$route.'_'.$ida,2);
    $customer=$ph->customer($ida);
    if(strtoupper(trim((string)($customer['Estado_Servicio']??'')))!=='ACTIVO') throw new Failure('DEBIT_SERVICE',409);
    $cpe=debitCpe($ida,$ph->invoiceRows($ida),$d['agreement']);
    $bank=new DebitSiroHttp(['environment'=>'produccion','allow_enroll'=>$canWrite,
        'user'=>$c['siro']['user']??null,'password'=>$c['siro']['password']??null,
        'agreement'=>$d['agreement'],'admin'=>$d['admin'],'ca_file'=>$c['ca_file']??null]);
    $flow=new DebitEnrollment($bank,$dir,$ida,$cpe,$d['agreement'],'produccion',$d['journal_key'],$canWrite,debitPreferred($customer));
    $scope=hash('sha256',implode('|',[(string)$ida,$cpe,$_SESSION['service_revision'],$d['admin']]));
    if($route==='debit-issuer' && (($_SESSION['debit_challenge']['scope']??null)!==$scope ||
       ($_SESSION['debit_challenge']['until']??0)<time())) throw new Failure('DEBIT_EXPIRED',409);
    if ($route==='debit-cancel') {
        $challenge=$_SESSION['debit_cancel']??[];
        unset($_SESSION['debit_cancel']);
        if (count($payload)!==2 || ($payload['consent']??null)!==true || !is_string($payload['nonce']??null) ||
            ($challenge['scope']??null)!==$scope || ($challenge['until']??0)<time() ||
            !hash_equals($challenge['nonce'],$payload['nonce'])) throw new Failure('DEBIT_EXPIRED',409);
        return $flow->cancel($challenge['mandate']);
    }
    if ($route==='debit-info') unset($_SESSION['debit_cancel']);
    $result=debitAction($route,$payload,$flow,$scope,$catalog,null,$verifyAtBank);
    if ($route==='debit-info') $result['methods']=$methods;
    if ($canWrite && ($result['state']??null)==='registered') {
        $nonce=bin2hex(random_bytes(32));
        $_SESSION['debit_cancel']=['nonce'=>$nonce,'scope'=>$scope,'until'=>time()+300,'mandate'=>$result];
        $result['cancelNonce']=$nonce;
    }
    return $result;
}
