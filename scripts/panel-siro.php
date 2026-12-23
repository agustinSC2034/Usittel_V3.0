<?php
declare(strict_types=1);
namespace Panel;

// Installed outside public_html. No HTTP invocation, no customer session.
if (PHP_SAPI!=='cli') exit;
use MiUsittel\{Failure,SiroHttp};
use function MiUsittel\{paymentResult,paymentBinRejected};

function queryAttempt(array $a,array $settings,callable $consult,callable $result): array {
    $stage='CONSULT';
    try {
        $rows=$consult($a);
        if (!array_is_list($rows) || count($rows)>100) throw new Failure('SIRO_FORMAT');
        $matches=[];
        foreach ($rows as $row) {
            if (!is_array($row['Request']??null)) throw new Failure('SIRO_FORMAT');
            if (($row['Request']['nro_comprobante']??null)===$a['receipt']) $matches[]=$row;
        }
        if (!$matches) return ['UNCONFIRMED','CONSULT_NO_MATCH'];
        if (count($matches)!==1) throw new Failure('PAYMENT_AMBIGUOUS');
        $row=$matches[0];
        $v=paymentResult($row,$a,$settings);
        if ($a['hash']!==null) {
            $stage='RESULT';
            $detail=$result($a['hash'],$v['result_id']);
            $check=paymentResult($detail,$a,$settings);
            if ($check['result_id']!==$v['result_id'] || $check['state']!==$v['state']) throw new Failure('PAYMENT_MISMATCH');
            if (paymentBinRejected($row) && paymentBinRejected($detail)) return ['UNCONFIRMED','BIN_ERROR'];
        }
        return [$v['state'],'VERIFIED'];
    } catch (\Throwable $e) {
        $reason=$e instanceof Failure && in_array($e->kind,['SIRO_SESSION','SIRO_NETWORK','SIRO_TIMEOUT','SIRO_HTTP','SIRO_FORMAT','SIRO_DATE','PAYMENT_AMBIGUOUS','PAYMENT_MISMATCH','PAYMENT_AMOUNT'],true)?$e->kind:'UNEXPECTED';
        return ['UNCONFIRMED',$stage.'_'.$reason];
    }
}

function pendingQueue(array $data,array $cache,int $now): array {
    $queue=[];
    foreach ($data['attempts'] as $id=>$a) {
        if (!in_array($a['state'],['CREATING','PENDING','UNCONFIRMED'],true) ||
            ($a['attempt_id']??null)!==$id || !preg_match('/^[a-f0-9]{32}$/D',$id)) continue;
        $age=$now-strtotime($a['created_at']);
        if ($age<120 || $age>=90*86400) continue;
        $entry=$cache[$id]??[];
        if (($entry['key']??'')!==attemptKey($a)) $entry=[];
        if (in_array($entry['state']??'',['CONFIRMED','REJECTED','CANCELLED'],true)) continue;
        $last=$entry['time']??0;
        // Recent checkouts first. Avoid polling long-expired links every five minutes.
        $delay=match(true){
            $age<3600=>300, $age<86400=>1800, $age<3*86400=>10800,
            $age<7*86400=>43200, default=>604800
        };
        if ($last && $now-$last<$delay) continue;
        $queue[$id]=[$age>=86400?1:0,$last,$age];
    }
    asort($queue);
    return array_keys($queue);
}

function publishSnapshot(string $path,array $snapshot): void {
    $json=json_encode($snapshot,JSON_THROW_ON_ERROR);
    $tmp=$path.'.'.bin2hex(random_bytes(8)).'.tmp';
    try {
        if (file_put_contents($tmp,$json)!==strlen($json) || !rename($tmp,$path)) throw new \RuntimeException;
    } finally { if (is_file($tmp)) unlink($tmp); }
}

function syncPanel(string $dir,array $settings,callable $consult,callable $result): ?array {
    $lock=fopen($dir.'/panel-siro.lock','c');
    if (!$lock) throw new \RuntimeException;
    try {
        if (!flock($lock,LOCK_EX|LOCK_NB)) return null;
        $path=$dir.'/panel-siro.json';
        $previous=is_file($path)?json_decode(file_get_contents($path),true,16,JSON_THROW_ON_ERROR):['version'=>1,'items'=>[]];
        if (($previous['version']??null)!==1 || !is_array($previous['items']??null)) throw new \RuntimeException;
        $data=json_decode(file_get_contents($dir.'/runtime/siro-attempts.json'),true,64,JSON_THROW_ON_ERROR);
        if (($data['version']??null)!==1 || !is_array($data['attempts']??null)) throw new \RuntimeException;
        $manual=$dir.'/panel-confirmados-20261223.json';
        if (is_file($manual)) applyChecks($data,json_decode(file_get_contents($manual),true,8,JSON_THROW_ON_ERROR));
        $start=time();
        $cache=$previous['items'];
        foreach ($cache as $id=>$entry) {
            if (!isset($data['attempts'][$id]) || $start-strtotime($data['attempts'][$id]['created_at'])>=90*86400) unset($cache[$id]);
        }
        $queue=pendingQueue($data,$cache,$start);
        $checked=$errors=$consecutive=0;
        foreach (array_slice($queue,0,12) as $id) {
            if (time()-$start>=150 || $consecutive>=3) break;
            $a=$data['attempts'][$id];
            [$state,$reason]=queryAttempt($a,$settings,$consult,$result);
            $failed=str_contains($reason,'_SIRO_') || str_contains($reason,'_UNEXPECTED');
            $consecutive=$failed?$consecutive+1:0;
            $errors+=(int)$failed;
            $cache[$id]=['key'=>attemptKey($a),'time'=>time(),'state'=>$state,'reason'=>$reason];
            $checked++;
            if ($checked<count($queue)) usleep(250000);
        }
        $summary=['time'=>time(),'checked'=>$checked,'errors'=>$errors,'remaining'=>count($queue)-$checked,
            'lastQuery'=>$checked?time():($previous['lastQuery']??0)];
        publishSnapshot($path,['version'=>1,'items'=>$cache]+$summary);
        return $summary;
    } finally { fclose($lock); }
}

if (realpath($_SERVER['SCRIPT_FILENAME'])!==__FILE__) return;
umask(0077);
ini_set('display_errors','0');
ini_set('zend.exception_ignore_args','1');
date_default_timezone_set('America/Argentina/Buenos_Aires');
try {
    $www=dirname(__DIR__).'/public_html';
    require_once $www.'/usittel-pagos-panel/monitor.php';
    require_once $www.'/autogestion/server/Core.php';
    require_once $www.'/autogestion/server/Payments.php';
    putenv('MI_USITTEL_CONFIG='.__DIR__.'/config.php');
    $config=\MiUsittel\config();
    $s=\MiUsittel\siroConfig($config);
    if (!$s) throw new \RuntimeException;
    $api=new SiroHttp($config,$s);
    // Only status operations cross this boundary. No PaymentStore, promises or Phantom.
    $run=syncPanel(__DIR__,$s,$api->consult(...),$api->result(...));
    if (in_array('--summary',$argv,true)) echo json_encode($run).PHP_EOL;
} catch (\Throwable) {
    fwrite(STDERR,"No se pudo actualizar el monitor SIRO.\n");
    exit(1);
}
