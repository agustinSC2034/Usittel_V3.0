<?php
declare(strict_types=1);
namespace Panel;

const CLIENT = '561409686766-utc115rklm23i8b0mo79j3ike7058acq.apps.googleusercontent.com';

function decodePart(string $s): string {
    if (!preg_match('/^[a-zA-Z0-9_-]+$/D',$s)) throw new \InvalidArgumentException;
    return base64_decode(strtr($s,'-_','+/'),true) ?: '';
}

function googleKeys(): array {
    $ch=curl_init('https://www.googleapis.com/oauth2/v1/certs');
    curl_setopt_array($ch,[CURLOPT_RETURNTRANSFER=>true,CURLOPT_TIMEOUT=>7,CURLOPT_FAILONERROR=>true]);
    $keys=curl_exec($ch);
    if (!$keys) throw new \RuntimeException;
    return json_decode($keys,true,16,JSON_THROW_ON_ERROR);
}

function verify(string $jwt,string $nonce,callable $keys): bool {
    if (!preg_match('/^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/D',CLIENT) || !$nonce || strlen($jwt)>8192 || substr_count($jwt,'.')!==2) return false;
    [$h,$p,$s]=explode('.',$jwt);
    $header=json_decode(decodePart($h),true,8);
    if (($header['alg']??'')!=='RS256' || !is_string($header['kid']??null)) return false;
    $cert=$keys()[$header['kid']]??null;
    if (!$cert || openssl_verify("$h.$p",decodePart($s),$cert,OPENSSL_ALGO_SHA256)!==1) return false;
    $c=json_decode(decodePart($p),true,16);
    if (!in_array($c['iss']??'',['accounts.google.com','https://accounts.google.com'],true)
        || ($c['aud']??null)!==CLIENT || ($c['azp']??CLIENT)!==CLIENT
        || ($c['nonce']??null)!==$nonce || ($c['email_verified']??false)!==true
        || !is_int($c['exp']??null) || $c['exp']<=time() || ($c['iat']??0)<time()-600 || $c['iat']>time()+60) return false;
    $email=strtolower((string)($c['email']??''));
    return (($c['hd']??'')==='it-tel.com.ar' && preg_match('/^[^@\s]+@it-tel\.com\.ar$/D',$email)===1);
}

// Older attempts do not store the initial transport failure. Only correlate
// fixed SIRO codes from the recent log, never display the log or its raw lines.
function creationFailures(string $path): array {
    $file=@fopen($path,'rb');
    if (!$file) return [];
    $result=[];
    if (fseek($file,-1048576,SEEK_END)!==0) rewind($file);
    while (($line=fgets($file,4096))!==false) {
        if (preg_match('/mi-usittel event=SIRO_CREATE_(SIRO_[A-Z]+) ref=([a-f0-9]{10})\s*$/D',$line,$m)) $result[$m[2]]=$m[1];
    }
    fclose($file);
    return $result;
}

function reason(array $a): string {
    $code=$a['check_reason']??'';
    if ($code==='BIN_ERROR') return 'Error de BIN informado por SIRO';
    if ($a['state']==='CONFIRMED' && isset($a['auto_checked'])) return 'Confirmado por SIRO · consulta automática';
    if ($a['state']==='CONFIRMED') return ($a['accreditation_state']??'')==='SETTLED'?'Factura registrada como pagada':'SIRO confirmó · acreditación sin verificar';
    if ($code==='VERIFIED_BIN_REJECTED') return 'SIRO rechazó el BIN de la tarjeta';
    if ($a['state']==='REJECTED') return 'SIRO rechazó sin detalle registrado';
    if ($a['state']==='CANCELLED') return 'Cancelación informada por SIRO';
    if ($a['state']==='CREATING') return 'Preparación sin terminar';
    if ($a['state']==='PENDING') return 'Enlace generado sin confirmación';
    if ($code==='VERIFIED_BIN_BLOCKED') return 'BIN rechazado con otra operación posible';
    if (empty($a['hash']) && isset($a['failure'])) $code='CREATE_'.$a['failure'];
    if ($code==='CONSULT_NO_MATCH') return 'SIRO aún no devolvió coincidencias';
    foreach (['PAYMENT_AMBIGUOUS'=>'Varias coincidencias','PAYMENT_MISMATCH'=>'Datos inconsistentes',
        'SIRO_HTTP'=>'Error HTTP','SIRO_NETWORK'=>'Error de conexión','SIRO_TIMEOUT'=>'Tiempo agotado',
        'SIRO_SESSION'=>'Sesión no válida','SIRO_FORMAT'=>'Respuesta inesperada','SIRO_CHECKOUT'=>'Enlace inválido'] as $suffix=>$label) {
        if (str_ends_with($code,$suffix)) return (str_starts_with($code,'CREATE')?'Inicio':(str_starts_with($code,'RESULT')?'Resultado':'Consulta')).' · '.$label;
    }
    return empty($a['hash'])?'Sin enlace confirmado':'Sin resultado concluyente';
}

// A dated, read-only SIRO check can supplement missed returns in this view only.
// Ignore conflicting terminal states, collisions and rows outside the verified cohort.
function applyChecks(array &$data,array $checks): int {
    if (!$checks) return 0;
    $matches=[];
    foreach ($data['attempts'] as $id=>$a) {
        $ref=substr($a['attempt_id'],0,10);
        if (isset($checks[$ref])) $matches[$ref][]=$id;
    }
    $added=0;
    foreach ($matches as $ref=>$ids) {
        if (count($ids)!==1) continue;
        $a=$data['attempts'][$ids[0]];
        if (!in_array($a['state'],['PENDING','UNCONFIRMED'],true)
            || date('Y-m-d H:i',strtotime($a['created_at']))!==$checks[$ref]) continue;
        $data['attempts'][$ids[0]]['state']='CONFIRMED';
        $data['attempts'][$ids[0]]['verified_readonly']=true;
        $added++;
    }
    return $added;
}

function attemptKey(array $a): string {
    return hash('sha256',json_encode([$a['attempt_id'],$a['ida'],$a['idt'],$a['cents'],$a['created_at'],
        $a['receipt'],$a['reference'],$a['cpe'],$a['hash']],JSON_THROW_ON_ERROR));
}

function overlayStatus(array &$data,array $snapshot): void {
    if (($snapshot['version']??null)!==1 || !is_array($snapshot['items']??null)) throw new \RuntimeException;
    foreach ($snapshot['items'] as $id=>$entry) {
        $a=$data['attempts'][$id]??null;
        if (!$a || !in_array($a['state'],['CREATING','PENDING','UNCONFIRMED'],true)
            || ($entry['key']??null)!==attemptKey($a)
            || !in_array($entry['state']??null,['CONFIRMED','REJECTED','CANCELLED','PENDING','UNCONFIRMED'],true)) continue;
        if ($entry['state']!=='CONFIRMED' && ($a['checked_at']??0)>$entry['time']) continue;
        $data['attempts'][$id]=['state'=>$entry['state'],'check_reason'=>$entry['reason'],'auto_checked'=>$entry['time']]+$a;
    }
}

function report(array $data,int $days,string $filter,string $search,int $page,array $failures=[]): array {
    if (($data['version']??null)!==1 || !is_array($data['attempts']??null)) throw new \RuntimeException;
    $since=strtotime('today -'.($days-1).' days');
    $counts=array_fill_keys(['Confirmado','Rechazado','Cancelado','En revisión','Pendiente'],0);
    $services=$paid=$bills=$completed=$rows=$causes=[];
    foreach ($data['attempts'] as $a) {
        $time=strtotime($a['created_at']);
        if (!$time || $time<$since || $time>time()) continue;
        $state=match($a['state']){
            'CONFIRMED'=>'Confirmado','REJECTED'=>'Rechazado','CANCELLED'=>'Cancelado',
            'PENDING','CREATING'=>'Pendiente',default=>'En revisión'
        };
        $key=$a['ida'].'/'.$a['idt'];
        $services[$a['ida']]=true;
        $bills[$key]=min($bills[$key]??$time,$time);
        if ($state==='Confirmado') $paid[$a['ida']]=$completed[$key]=true;
        $counts[$state]++;
        $ref=substr($a['attempt_id'],0,10);
        $why=($a['verified_readonly']??false)?'Confirmado en consulta SIRO del 23/12/2026':reason($a+['failure'=>$failures[$ref]??null]);
        if ($state!=='Confirmado') $causes[$why]=($causes[$why]??0)+1;
        if (($filter && $filter!==$state) || ($search!=='' && !str_contains(strtolower("$ref $key $why"),strtolower($search)))) continue;
        $rows[]=[$time,$state,$why,$ref,$a['ida'],$a['idt'],$a['cents']];
    }
    // Cohort by first attempt in the selected period, including later successes.
    $trend=[];
    for ($i=0;$i<$days;$i++) {
        $day=date('Y-m-d',strtotime("+$i days",$since));
        $trend[$day]=[0,0];
    }
    foreach ($bills as $key=>$time) {
        $day=date('Y-m-d',$time);
        $trend[$day][0]++;
        if (isset($completed[$key])) $trend[$day][1]++;
    }
    arsort($causes);
    rsort($rows);
    $total=count($rows);
    $pages=max(1,(int)ceil($total/30));
    $page=min($pages,max(1,$page));
    $rows=array_slice($rows,($page-1)*30,30);
    return compact('counts','causes','total','pages','page','rows','trend')+[
        'services'=>count($services),'paid'=>count($paid),'bills'=>count($bills),'completed'=>count($completed)];
}
