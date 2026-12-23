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
header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; script-src 'nonce-$script' https://accounts.google.com/gsi/client; frame-src https://accounts.google.com/gsi/; connect-src https://accounts.google.com/gsi/; style-src 'unsafe-inline' https://accounts.google.com/gsi/; img-src 'self' data: https://*.googleusercontent.com");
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
        $data=json_decode(file_get_contents($file),true,64,JSON_THROW_ON_ERROR);
        $extra=dirname(__DIR__,2).'/mi-usittel-private/panel-confirmados-20261223.json';
        if (is_file($extra)) applyChecks($data,json_decode(file_get_contents($extra),true,8,JSON_THROW_ON_ERROR));
        $sync=null;
        try {
            $pathSync=dirname(__DIR__,2).'/mi-usittel-private/panel-siro.json';
            if (is_file($pathSync)) {
                $sync=json_decode(file_get_contents($pathSync),true,16,JSON_THROW_ON_ERROR);
                overlayStatus($data,$sync);
            }
        } catch (\Throwable) { $sync=null; }
        $d=report($data,$days,$filter,$search,(int)($_GET['page']??1),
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
.chart text{paint-order:stroke;stroke:white;stroke-width:4px;stroke-linejoin:round}
@media(min-width:801px){.chart svg{max-height:360px}.trend .chart svg.week{max-width:860px;margin:auto}}
nav img{width:134px;height:44px;object-fit:contain}
.trend{margin-top:0}.trend h2{margin:0}.chart{overflow-x:auto;margin:12px 0}.chart svg{display:block;width:100%;min-width:520px}
.trend details{margin-top:10px}.trend summary{color:#096c56;font-weight:600}.daily{max-height:270px;overflow:auto}
.period{background:#e8f5ef;color:#075640;border-radius:10px;padding:8px 12px;font-weight:600}
@media(max-width:600px){nav{font-size:12px;gap:4px}nav img{width:100px}nav button{padding:7px 10px}.chart svg{min-width:0}}
</style>
<header><nav><img src="/assets/img/logos/usittel_logo_and_name_blanco.webp" alt="USITTEL"> Pagos · Uso interno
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
<p role="status" style="margin-top:12px">
<?php if (!$sync || ($sync['time']??0)<time()-900): ?>
<strong>Sin actualización automática reciente.</strong> Se muestran los últimos datos disponibles.
<?php else: ?>
<i style="background:<?=$sync['errors']?'#bc7306':'#008567'?>"></i>Control automático cada 5 min · Última ejecución <?=date('H:i',$sync['time'])?>
<?php if ($sync['lastQuery']): ?> · Última consulta a SIRO <?=date('d/m H:i',$sync['lastQuery'])?><?php endif?>
<?php if ($sync['errors']): ?> · <?=$sync['errors']?> consultas con error<?php endif?>
<?php if ($sync['remaining']): ?> · <?=$sync['remaining']?> en cola<?php endif?>
<?php endif?>
</p>
<script nonce="<?=$script?>">
// Reload only an idle dashboard. Keep filters and avoid interrupting a search.
document.addEventListener('DOMContentLoaded',()=>{
const loadedAt=Date.now();
const fields=[...document.querySelectorAll('input,select')].map(field=>[field,field.value]);
function refreshDashboard(){
  if(document.hidden || Date.now()-loadedAt<300000 || document.querySelector('details[open],input:focus,select:focus')) return;
  if(fields.some(([field,value])=>field.value!==value)) return;
  window.location.reload();
}
setInterval(refreshDashboard,30000);
document.addEventListener('visibilitychange',refreshDashboard);
});
</script>
<div class="cards">
<article>Conversión por factura<strong><?=$bills?number_format(100*$completed/$bills,1,',','.').'%':'—'?></strong><small><?=$completed?> de <?=$bills?> confirmadas</small></article>
<article>Servicios que iniciaron<strong><?=$services?></strong><small><?=$paid?> con algún pago confirmado</small></article>
<article>Intentos confirmados<strong><?=$counts['Confirmado']?></strong><small>De <?=$n?> intentos registrados</small></article>
<article>Rechazos de SIRO<strong><?=$counts['Rechazado']?></strong><small><?=$counts['En revisión']?> sin resultado concluyente</small></article></div>
<?php
$release='2026-12-23';
$today=date('Y-m-d');
$phases=[[0,0],[0,0]];
$points=[];$segments=[];$line=[];
$step=max(1,(int)ceil($days/8));
$width=$days<=7?620:($days<=30?960:1500);
foreach (array_keys($trend) as $i=>$day) {
    [$started,$ok]=$trend[$day];
    if ($day!==$release && $day!==$today) {
        $phase=(int)($day>$release);
        $phases[$phase][0]+=$started;
        $phases[$phase][1]+=$ok;
    }
    $x=round(82+($days===1?0.5:$i/($days-1))*($width-120),1);
    $rate=$started?100*$ok/$started:null;
    $y=round(222-1.88*($rate??0),1);
    $label=date('d/m',strtotime($day));
    $pct=$started?number_format($rate,1,',','.').'%':'—';
    $points[]=compact('day','label','x','y','started','ok','pct');
    if ($started) $line[]="$x,$y";
    elseif ($line) {$segments[]=$line;$line=[];}
}
if ($line) $segments[]=$line;
?>
<section class="trend">
<div class="line"><h2>Conversión por día</h2><small>Confirmadas por SIRO / facturas iniciadas</small></div>
<div class="chart">
<svg class="<?=$days<=7?'week':'series'?>" viewBox="0 0 <?=$width?> 286" style="min-width:<?=$days<=7?0:($days<=30?760:1300)?>px" role="img" aria-label="Evolución diaria de la conversión. Detalle por día debajo del gráfico." font-size="<?=$days<=7?16:15?>" fill="#496370">
<?php foreach([0,25,50,75,100] as $tick): $gy=222-1.88*$tick;?>
<text x="47" y="<?=$gy+5?>" text-anchor="end"><?=$tick?>%</text>
<path d="M58 <?=$gy?> H<?=$width-20?>" stroke="#dce6e6" stroke-dasharray="4 4"/>
<?php endforeach?>
<?php foreach($segments as $segment): if(count($segment)<2) continue; ?>
<polyline points="<?=implode(' ',$segment)?>" stroke="#087860" stroke-width="3.5" stroke-linejoin="round" fill="none"/>
<?php endforeach?>
<?php foreach($points as $i=>$point):
    ['day'=>$day,'x'=>$x,'y'=>$y,'label'=>$label,'pct'=>$pct,'ok'=>$ok,'started'=>$started]=$point;
    if($day===$release):?>
<path d="M<?=$x?> 16 V230" stroke="#bd6b12" stroke-width="2" stroke-dasharray="5 4"/>
<?php endif?>
<?php if($started):?>
<circle cx="<?=$x?>" cy="<?=$y?>" r="<?=$days<=7?7:5?>" fill="<?=$day===$today?'white':'#087860'?>" stroke="#087860" stroke-width="2"><title><?=$label?> · <?=$pct?> · <?=$ok?> de <?=$started?></title></circle>
<?php if ($days<=7):?><text x="<?=$x?>" y="<?=$y-16?>" text-anchor="middle" fill="#075640" font-weight="bold"><?=$pct?></text><?php endif?>
<?php endif?>
<?php if(($i%$step===0 && $days-1-$i>=$step/2)||$i===$days-1):?>
<text x="<?=$x?>" y="250" text-anchor="middle"><?=$label?></text>
<?php if ($days<=7):?><text x="<?=$x?>" y="275" text-anchor="middle"><?=$ok?>/<?=$started?></text><?php endif?>
<?php endif; endforeach?>
</svg></div>
<?php if(isset($trend[$release])): ?><p><i style="background:#bd6b12"></i>23/12 · Cambios en el flujo de pago</p><?php endif?>
<?php if ($phases[0][0] && $phases[1][0]):
$before=100*$phases[0][1]/$phases[0][0];$after=100*$phases[1][1]/$phases[1][0];?>
<p class="period">Antes <?=number_format($before,1,',','.')?>% · Después <?=number_format($after,1,',','.')?>% · <?=$after>$before?'+':''?><?=number_format($after-$before,1,',','.')?> puntos porcentuales</p>
<small>Comparación del período seleccionado. Se excluyen el día del cambio y hoy.</small>
<?php elseif(isset($trend[$release])):?><small>La comparación antes y después requiere días completos con actividad a ambos lados del 23/12.</small><?php endif?>
<p><small>Cada factura se cuenta en su primer intento del período. Hoy es parcial. Los días sin intentos quedan en blanco. La conciliación posterior en Phantom no modifica esta tasa.</small></p>
<details><summary>Ver cantidades diarias</summary><div class="daily">
<?php foreach(array_reverse($points) as $p):?><div class="item"><span><?=$p['label']?> · <?=$p['ok']?> de <?=$p['started']?> confirmadas</span><b><?=$p['pct']?></b></div><?php endforeach?>
</div></details>
</section>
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
<p>Se cuentan intentos registrados por Mi USITTEL en el período. Una factura con varios intentos cuenta una sola vez para la conversión. Confirmado significa que SIRO informó éxito. Incluye 23 confirmaciones recuperadas de SIRO el 23/12/2026 cuando corresponden al período. Las consultas automáticas son de solo lectura. Se priorizan los intentos recientes y se espacian las consultas de los antiguos hasta los 90 días. No incluye errores anteriores al registro del intento ni otros canales de pago.</p>
<?php endif?></main></html>
