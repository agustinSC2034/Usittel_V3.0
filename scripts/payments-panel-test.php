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
check($r['total']===6 && $r['counts']['Rechazado']===1 && $r['counts']['En revisión']===1,'status separation');
check(!str_contains(json_encode($r),'secret'),'no checkout');
check(report($data,7,'Confirmado','123',1)['total']===1,'filter');
check(report($data,30,'','',1)['total']===7,'date');
check(report(['version'=>1,'attempts'=>[]],1,'','',1)['total']===0,'empty');
$data['attempts']=array_fill(0,65,$data['attempts'][0]);
check(count(report($data,7,'','',3)['rows'])===5,'paging');
check(reason(['state'=>'UNCONFIRMED','failure'=>'SIRO_TIMEOUT'])==='Inicio · Tiempo agotado','creation reason');
