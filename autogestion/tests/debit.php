<?php
declare(strict_types=1);
namespace MiUsittel;
require_once __DIR__.'/../server/Core.php';
require_once __DIR__.'/../server/DebitRequests.php';
function verify(bool $ok):void { if(!$ok) throw new \RuntimeException('Falló el control de solicitudes'); }
$d=sys_get_temp_dir().'/mi-debit-'.bin2hex(random_bytes(8));
mkdir($d,0700);
try {
    verify(!debitEnabled(['mode'=>'phantom']));
    verify(debitRequest($d,1,null)===['state'=>'none']);
    $request=['method'=>'card','consent'=>true];
    foreach([[],['method'=>'card','consent'=>false],['method'=>'other','consent'=>true],$request+['pan'=>'invalid'],$request+['ida'=>2]] as $invalid) {
        try { debitRequest($d,1,$invalid); verify(false); } catch(Failure $f) { verify($f->http===400); }
    }
    verify(debitRequest($d,1,$request)===['state'=>'requested']);
    $first=file_get_contents($d.'/debit-1.json');
    debitRequest($d,1,['method'=>'account','consent'=>true]);
    verify(file_get_contents($d.'/debit-1.json')===$first);
    verify(array_keys(json_decode($first,true))===['ida','state','method','consent','created_at']);
    verify(debitRequest($d,1,null)===['state'=>'requested']);
    verify(debitRequest($d,5,null)===['state'=>'none']);
    verify(debitRequest($d,5,['method'=>'account','consent'=>true])===['state'=>'requested']);
    $second=json_decode(file_get_contents($d.'/debit-5.json'),true,8,JSON_THROW_ON_ERROR);
    verify($second['ida']===5 && $second['method']==='account');
    verify(file_get_contents($d.'/debit-1.json')===$first);
    echo "OK - consentimiento, datos mínimos, aislamiento de ID 1 y 5 y reintentos\n";
} finally {
    foreach(glob($d.'/debit-*') as $p) unlink($p);
    rmdir($d);
}
