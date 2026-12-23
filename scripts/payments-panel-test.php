<?php
declare(strict_types=1);
namespace Panel;
require dirname(__DIR__).'/usittel-pagos-panel/monitor.php';
date_default_timezone_set('America/Argentina/Buenos_Aires');
function check(bool $b,string $name): void {
    if (!$b) throw new \RuntimeException($name);
    echo "OK $name\n";
}
$key=openssl_pkey_new(['private_key_bits'=>2048]);
$pub=openssl_pkey_get_details($key)['key'];
function encode(array $v): string {return rtrim(strtr(base64_encode(json_encode($v)),'+/','-_'),'=');}
$claims=['aud'=>CLIENT,'email'=>'example@gmail.com','email_verified'=>true,'nonce'=>'test','iat'=>time(),'exp'=>time()+300,'iss'=>'https://accounts.google.com'];
$login=function(array $replace,bool $bad=false) use($key,$pub,$claims) {
    $input=encode(['alg'=>'RS256','kid'=>'sample']).'.'.encode($replace+$claims);
    openssl_sign($input,$signature,$key,OPENSSL_ALGO_SHA256);
    return verify($input.'.'.rtrim(strtr(base64_encode($bad?'invalid':$signature),'+/','-_'),'='),'test',fn()=>['sample'=>$pub]);
};
check(!$login([]),'deny personal Google accounts');
$org=['email'=>'test@it-tel.com.ar','hd'=>'it-tel.com.ar'];
check($login($org),'workspace');
check(!$login($org,true),'invalid signature');
foreach ([['aud'=>'other'],['iss'=>'other'],['nonce'=>'other'],['exp'=>time()-1],['email_verified'=>false],
    ['email'=>'other@gmail.com'],['email'=>'test@it-tel.com.ar','hd'=>''],['hd'=>'other']+$org,['email'=>'test@it-tel.com.ar.fake']+$org] as $i=>$change) {
    check(!$login($change+$org),"denied $i");
}
$a=['ida'=>5,'idt'=>'123','cents'=>12100,'created_at'=>gmdate('c'),'attempt_id'=>str_repeat('a',32),'hash'=>'secret'];
$data=['version'=>1,'attempts'=>[]];
foreach (['REJECTED','CONFIRMED','CONFIRMED','CANCELLED','UNCONFIRMED','PENDING'] as $i=>$state) {
    $data['attempts'][]=['state'=>$state,'ida'=>$i<3?5:7,'idt'=>$i<2?'123':(string)$i]+$a;
}
$data['attempts'][]=['created_at'=>gmdate('c',time()-86400*9),'state'=>'CONFIRMED','ida'=>9]+$a;
$r=report($data,7,'','',1);
check($r['services']===2 && $r['paid']===1,'services');
check($r['bills']===5 && $r['completed']===2,'invoice retries');
check(count($r['trend'])===7 && array_sum(array_column($r['trend'],0))===5 && array_sum(array_column($r['trend'],1))===2,'daily totals');
$cohort=['version'=>1,'attempts'=>[
    ['state'=>'CONFIRMED']+$a,
    ['state'=>'REJECTED','created_at'=>date('c',strtotime('yesterday noon'))]+$a
]];
check(array_values(report($cohort,2,'Rechazado','',1)['trend'])===[[1,1],[0,0]],'later confirmation attributed to first day');
check(count(report($data,90,'','',1)['trend'])===90,'complete date axis');
check($r['total']===6 && $r['counts']['Rechazado']===1 && $r['counts']['En revisión']===1,'status separation');
check(!str_contains(json_encode($r),'secret'),'no checkout');
check(report($data,7,'Confirmado','123',1)['total']===1,'filter');
check(report($data,30,'','',1)['total']===7,'date');
check(report(['version'=>1,'attempts'=>[]],1,'','',1)['total']===0,'empty');
$data['attempts']=array_fill(0,65,$data['attempts'][0]);
check(count(report($data,7,'','',3)['rows'])===5,'paging');
check(reason(['state'=>'UNCONFIRMED','failure'=>'SIRO_TIMEOUT'])==='Inicio · Tiempo agotado','creation reason');
$case=['attempts'=>[['state'=>'PENDING']+$a],'version'=>1];
$checks=['aaaaaaaaaa'=>date('Y-m-d H:i',strtotime($a['created_at']))];
$collision=$case;
$collision['attempts'][]=$case['attempts'][0];
check(applyChecks($collision,$checks)===0,'ignore ambiguous references');
check(applyChecks($case,['aaaaaaaaaa'=>'2020-01-01 09:00'])===0,'date must match');
check(applyChecks($case,$checks)===1 && report($case,7,'Confirmado','',1)['completed']===1,'read-only SIRO confirmation');
check(applyChecks($case,$checks)===0,'no double count');
$case['attempts'][0]['state']='REJECTED';
check(applyChecks($case,$checks)===0,'do not overwrite conflicting state');
