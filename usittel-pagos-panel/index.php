<?php
declare(strict_types=1);
namespace Panel;
ini_set('display_errors','0');
ini_set('zend.exception_ignore_args','1');
require __DIR__.'/monitor.php';
date_default_timezone_set('America/Argentina/Buenos_Aires');
header('Cache-Control: private, no-store');
header('X-Robots-Tag: noindex, nofollow');
header('X-Content-Type-Options: nosniff');
header('Cross-Origin-Opener-Policy: same-origin-allow-popups');
$script=bin2hex(random_bytes(16));
header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; script-src 'nonce-$script' https://accounts.google.com/gsi/client; frame-src https://accounts.google.com/gsi/; connect-src https://accounts.google.com/gsi/; style-src 'unsafe-inline' https://accounts.google.com/gsi/; img-src data: https://*.googleusercontent.com");
$path='/usittel-pagos-panel/';
if (empty($_SERVER['HTTPS']) || $_SERVER['HTTPS']==='off' || ($_SERVER['HTTP_HOST']??'')!=='usittel.com.ar') {
    header('Location: https://usittel.com.ar'.$path);exit;
}
session_name('__Host-usittelPanel');
session_start(['cookie_secure'=>true,'cookie_httponly'=>true,'cookie_samesite'=>'Lax','cookie_path'=>'/','cookie_domain'=>'','use_strict_mode'=>true,'use_only_cookies'=>true]);
function esc(mixed $s): string {return htmlspecialchars((string)$s,ENT_QUOTES|ENT_SUBSTITUTE,'UTF-8');}
$auth=($_SESSION['until']??0)>time();
$error='';
if ($_SERVER['REQUEST_METHOD']==='POST'){
    $nonce=$_SESSION['nonce']??'';
    unset($_SESSION['nonce']);
    if (!$nonce || ($_POST['nonce']??'')!==$nonce){http_response_code(403);exit('Sesión vencida. Volvé a abrir el panel.');}
    if (isset($_POST['logout'])) {
        $_SESSION=[];session_destroy();header("Location: $path",true,303);exit;
    }
    try {
        if (verify($_POST['credential']??'',$nonce,__NAMESPACE__.'\googleKeys')) {
            session_regenerate_id(true);
            $_SESSION=['until'=>time()+1200];
            header("Location: $path",true,303);exit;
        }
        http_response_code(403);$error='Esta cuenta no tiene acceso. Usá tu cuenta autorizada de Google.';
    } catch (\Throwable) {http_response_code(503);$error='No se pudo comprobar la cuenta. Volvé a intentar.';}
}
$nonce=$_SESSION['nonce']??=bin2hex(random_bytes(24));
session_write_close();
$days=(int)($_GET['days']??7);
if (!in_array($days,[1,7,30,90],true)) $days=7;
$filter=(string)($_GET['status']??'');
$search=trim(substr((string)($_GET['q']??''),0,120));
if ($auth) {
    try {
        // PaymentStore publishes snapshots via atomic rename. Never write, lock or reconcile here.
        $file=dirname(__DIR__,2).'/mi-usittel-private/runtime/siro-attempts.json';
        $d=report(json_decode(file_get_contents($file),true,64,JSON_THROW_ON_ERROR),$days,$filter,$search,(int)($_GET['page']??1),
            creationFailures(dirname(__DIR__).'/autogestion/error_log'));
    } catch (\Throwable){http_response_code(503);$error='No se pudo leer el registro. Probá actualizar en unos minutos.';}
}
?>
<!doctype html><html lang="es-AR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pagos · USITTEL</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f7f7;color:#142e3b;font:15px/1.5 system-ui,sans-serif}
header{background:#103344;color:white}main,nav{width:min(1150px,93%);margin:auto}nav,.line,form{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
nav{height:66px}nav b{letter-spacing:2px;font-size:19px}nav span{color:#7ce4bf}main{padding:30px 0}
h1,h2,p{margin:0}h1{font-size:29px;letter-spacing:-1px}h2{font-size:18px;margin-bottom:12px}p,small,th{color:#526876}small{font-size:13px}
section,article{border:1px solid #dae4e5;border-radius:16px;background:white;padding:20px;margin:17px 0}
.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}article strong{display:block;font-size:32px;letter-spacing:-1px}
article:first-child{background:#096c56;color:white}article:first-child small{color:#e0faf2}
button,input,select,a{font:inherit;border:1px solid #cad9da;padding:9px 14px;background:white;border-radius:9px;color:inherit;max-width:100%}
button,a{cursor:pointer;color:white;background:#08745b;border:none;text-decoration:none}button:hover,a:hover{background:#095143}
.split{display:grid;grid-template-columns:1fr 1.4fr;gap:14px}.split section{margin:0}summary{cursor:pointer}
.bar{display:flex;height:12px;border-radius:9px;overflow:hidden;margin:15px 0}i{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:7px}
.item{display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px solid #eff3f4}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:12px 6px;text-align:left;border-bottom:1px solid #e6eeee}
td:nth-child(2){white-space:nowrap;font-weight:600}code{font-size:14px}form{justify-content:flex-start}.login{max-width:440px;margin:10vh auto;padding:34px}.login p{margin:12px 0 24px}
@media(max-width:800px){.cards{grid-template-columns:1fr 1fr;margin:15px 0}.split{grid-template-columns:1fr}article{margin:0;padding:14px}section{padding:15px}thead{display:none}td{display:block;padding:3px 0;border:0}td:before{content:attr(data-label);color:#526876;font-size:13px}tr{display:block;padding:12px 0;border-bottom:1px solid #dae4e5}article strong{font-size:26px}input{width:100%}.login{padding:18px}}
</style>
<header><nav><b><span>U</span>SITTEL</b> Pagos · Uso interno
<?php if ($auth): ?><form method="post" action="./"><input type="hidden" name="nonce" value="<?=$nonce?>"><button name="logout">Salir</button></form><?php endif?></nav></header>
<main>
<?php if ($error): ?><section role="alert"><?=esc($error)?></section><?php endif?>
<?php if (!$auth): ?>
<section class="login"><h1>Monitor de pagos</h1><p>Ingresá con tu cuenta de Google autorizada para consultar los pagos de Mi USITTEL.</p>
<form method="post" action="./" id="login"><input type="hidden" name="credential"><input type="hidden" name="nonce" value="<?=$nonce?>"></form>
<div id="google">Cargando acceso con Google…</div></section>
<script nonce="<?=$script?>">
function start(){
 const target=document.getElementById('google'),form=document.getElementById('login');
 target.textContent='';
 google.accounts.id.initialize({client_id:<?=json_encode(CLIENT)?>,nonce:form.elements.nonce.value,callback:r=>{form.elements.credential.value=r.credential;form.submit()}});
 google.accounts.id.renderButton(target,{theme:'outline',size:'large',locale:'es'});
}
</script>
<script nonce="<?=$script?>" src="https://accounts.google.com/gsi/client" defer></script>
<script nonce="<?=$script?>">window.addEventListener('load',()=>window.google?.accounts?.id?start():document.getElementById('google').textContent='Google no cargó. Revisá tu conexión y actualizá la página.')</script>
<?php elseif (isset($d)):
extract($d,EXTR_SKIP);
$n=array_sum($counts);
$colors=['Confirmado'=>'#008567','Rechazado'=>'#cb4343','Cancelado'=>'#758493','En revisión'=>'#bc7306','Pendiente'=>'#377cc0'];
?>
<div class="line"><div><h1>Pagos de Mi USITTEL</h1><p>Inicio del intento · Argentina · Actualizado <?=date('d/m H:i')?></p></div>
<form><select aria-label="Período" name="days"><?php foreach([1,7,30,90] as $v):?><option value="<?=$v?>" <?=$v===$days?'selected':''?>><?=$v===1?'Hoy':"Últimos $v días"?></option><?php endforeach?></select><button>Actualizar</button></form></div>
<div class="cards">
<article>Conversión por factura<strong><?=$bills?number_format(100*$completed/$bills,1,',','.').'%':'—'?></strong><small><?=$completed?> de <?=$bills?> pagadas</small></article>
<article>Servicios que iniciaron<strong><?=$services?></strong><small><?=$paid?> con algún pago confirmado</small></article>
<article>Intentos confirmados<strong><?=$counts['Confirmado']?></strong><small>De <?=$n?> intentos registrados</small></article>
<article>Rechazos de SIRO<strong><?=$counts['Rechazado']?></strong><small><?=$counts['En revisión']?> sin resultado concluyente</small></article></div>
<div class="split"><section><h2>Estado de los intentos</h2><div class="bar"><?php foreach($counts as $k=>$v):?><div style="background:<?=$colors[$k]?>;width:<?=100*$v/max(1,$n)?>%"></div><?php endforeach?></div>
<?php foreach($counts as $k=>$v):?><div class="item"><span><i style="background:<?=$colors[$k]?>"></i><?=$k?></span><b><?=$v?></b></div><?php endforeach?></section>
<section><h2>Sin confirmar · último motivo registrado</h2>
<?php foreach($causes as $why=>$num):?><div class="item"><span><?=esc($why)?></span><b><?=$num?></b></div><?php endforeach?>
<p><?=$causes?'Un pendiente no implica rechazo. Verificá la acreditación antes de sugerir otro pago.':'Sin casos para revisar.'?></p></section></div>
<section><h2>Detalle de intentos · <?=$total?></h2>
<form><input type="hidden" name="days" value="<?=$days?>"><input name="q" value="<?=esc($search)?>" placeholder="Referencia, servicio, factura o motivo" size="36" aria-label="Buscar"><select name="status" aria-label="Estado"><option value="">Todos los estados</option><?php foreach($counts as $k=>$v):?><option <?=$filter===$k?'selected':''?>><?=$k?></option><?php endforeach?></select><button>Filtrar</button><a href="?days=<?=$days?>">Limpiar</a></form>
<table><thead><tr><th>Inicio</th><th>Estado</th><th>Último detalle</th><th>Servicio / factura</th><th>Importe</th><th>Referencia</th></tr></thead><tbody>
<?php foreach($rows as [$time,$state,$why,$ref,$ida,$idt,$cents]):?>
<tr><td><?=date('d/m H:i',$time)?></td><td><i style="background:<?=$colors[$state]?>"></i><?=$state?></td><td><?=esc($why)?></td><td data-label="Servicio / factura · "><?=esc("$ida / $idt")?></td><td>$ <?=number_format($cents/100,2,',','.')?></td><td data-label="Ref. "><code><?=esc($ref)?></code></td></tr>
<?php endforeach?></tbody></table>
<div class="line"><p><?=$total?"Página $page de $pages":'Sin resultados para estos filtros.'?></p>
<?php foreach([-1=>'Anterior',1=>'Siguiente'] as $delta=>$label) if ($page+$delta>0 && $page+$delta<=$pages):?><a href="?<?=esc(http_build_query(['days'=>$days,'q'=>$search,'status'=>$filter,'page'=>$page+$delta]))?>"><?=$label?></a><?php endif?></div></section>
<p>Se cuentan intentos registrados por Mi USITTEL en el período. Una factura con varios intentos cuenta una sola vez para la conversión. Confirmado significa que SIRO informó éxito. El estado puede demorar en actualizarse si el cliente no vuelve al portal. No incluye errores anteriores al registro del intento ni otros canales de pago.</p>
<?php endif?></main></html>
