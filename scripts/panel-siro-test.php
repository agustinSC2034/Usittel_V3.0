<?php
declare(strict_types=1);
namespace Panel;
if (PHP_SAPI!=='cli') exit;
require dirname(__DIR__).'/usittel-pagos-panel/monitor.php';
require dirname(__DIR__).'/autogestion/server/Core.php';
require dirname(__DIR__).'/autogestion/server/Payments.php';
require __DIR__.'/panel-siro.php';
date_default_timezone_set('America/Argentina/Buenos_Aires');
function test(bool $v,string $name):void {
    if (!$v) throw new \RuntimeException($name);
    echo "OK $name\n";
}
$id=str_repeat('f',32);
$a=['attempt_id'=>$id,'ida'=>1,'idt'=>'123','cpe'=>str_repeat('2',19),'receipt'=>str_repeat('3',20),'reference'=>'123;121.00;',
    'hash'=>str_repeat('a',64),'cents'=>12100,'state'=>'PENDING','created_at'=>gmdate('c',time()-600)];
$s=['return_base'=>'https://example.test'];
$row=['IdOperacion'=>'12345678-1234-1234-1234-123456789abc','Request'=>\MiUsittel\paymentRequest($a,$s),
    'IdReferenciaOperacion'=>$a['reference'],'PagoExitoso'=>true,'Estado'=>'PROCESADA'];
$consult=fn()=>[$row];$detail=fn()=>$row;
test(queryAttempt($a,$s,$consult,$detail)[0]==='CONFIRMED','matched result');
test(queryAttempt($a,$s,fn()=>[],$detail)[1]==='CONSULT_NO_MATCH','no match');
test(queryAttempt($a,$s,fn()=>[$row,$row],$detail)[1]==='CONSULT_PAYMENT_AMBIGUOUS','ambiguous');
$bad=$row;$bad['Request']['Importe']=122;
test(queryAttempt($a,$s,$consult,fn()=>$bad)[1]==='RESULT_PAYMENT_MISMATCH','wrong amount');
$bad=$row;$bad['Request']['nro_comprobante']='other';
test(queryAttempt($a,$s,fn()=>[$bad],$detail)[0]==='UNCONFIRMED','wrong receipt');
$cancel=['Estado'=>'CANCELADA','PagoExitoso'=>false]+$row;
test(queryAttempt($a,$s,$consult,fn()=>$cancel)[0]==='UNCONFIRMED','conflicting evidence');
test(queryAttempt($a,$s,fn()=>[$cancel],fn()=>$cancel)[0]==='CANCELLED','cancelled');
$timeout=fn()=>throw new \MiUsittel\Failure('SIRO_TIMEOUT');
test(queryAttempt($a,$s,$consult,$timeout)[1]==='RESULT_SIRO_TIMEOUT','timeout');
$data=['version'=>1,'attempts'=>[$id=>$a]];
foreach (['CONFIRMED','CANCELLED','REJECTED'] as $state) {
    $copy=$data;$copy['attempts'][$id]['state']=$state;
    test(!pendingQueue($copy,[],time()),"skip $state");
}
test(!pendingQueue($data,[],time()-590),'wait for SIRO');
test(!pendingQueue($data,[],time()+91*86400),'limit old attempts');
$dir=sys_get_temp_dir().'/siro-test-'.bin2hex(random_bytes(6));
mkdir($dir.'/runtime',0700,true);
$source=$dir.'/runtime/siro-attempts.json';
$path=$dir.'/panel-siro.json';
try {
    file_put_contents($source,json_encode($data));
    $before=hash_file('sha256',$source);
    $lock=fopen($dir.'/panel-siro.lock','c');
    flock($lock,LOCK_EX);
    test(syncPanel($dir,$s,$consult,$detail)===null,'concurrent job skipped');
    fclose($lock);
    test(syncPanel($dir,$s,$consult,$detail)['checked']===1,'single check');
    $json=file_get_contents($path);
    test(!str_contains($json,$a['hash'])&&!str_contains($json,$a['receipt'])&&!str_contains($json,$a['reference']),'minimal private cache');
    test(syncPanel($dir,$s,$timeout,$timeout)['checked']===0,'confirmed never polled again');
    $snap=json_decode($json,true);
    $copy=$data;overlayStatus($copy,$snap);
    test($copy['attempts'][$id]['state']==='CONFIRMED','dashboard confirmed');
    $copy=$data;$copy['attempts'][$id]['cents']++;overlayStatus($copy,$snap);
    test($copy['attempts'][$id]['state']==='PENDING','different amount ignored');
    test(hash_file('sha256',$source)===$before,'original store unchanged');
    $items=[];
    for ($i=0;$i<15;$i++) {
        $key=sprintf('%032x',$i);
        $items[$key]=['attempt_id'=>$key]+$a;
    }
    file_put_contents($source,json_encode(['version'=>1,'attempts'=>$items]));
    $run=syncPanel($dir,$s,$timeout,$detail);
    test($run['errors']===3 && $run['remaining']===12,'back off after repeated errors');
    $snap=json_decode(file_get_contents($path),true);
    test(count(pendingQueue(['attempts'=>$items],$snap['items'],time()))===12,'do not retry immediately');
    test(count(pendingQueue(['attempts'=>$items],$snap['items'],time()+320))===15,'retry later');
} finally {
    foreach ([$source,$path,$dir.'/panel-siro.lock'] as $f) if(is_file($f)) unlink($f);
    rmdir($dir.'/runtime');rmdir($dir);
}
