<?php
declare(strict_types=1);
namespace MiUsittel;
if (PHP_SAPI !== 'cli') exit(1);
ini_set('display_errors','0');
ini_set('zend.exception_ignore_args','1');
umask(0077);
require_once __DIR__.'/../autogestion/server/Core.php';
require_once __DIR__.'/../autogestion/server/Phantom.php';
require_once __DIR__.'/../autogestion/server/DebitEnrollment.php';
function readAgreements(#[\SensitiveParameter] array $siro, ?string $ca): array {
    $token = null;
    foreach (['https://apisesion.bancoroela.com.ar/auth/Sesion',
              'https://apisiro.bancoroela.com.ar/siro/Convenios'] as $step => $url) {
        $curl = curl_init($url);
        if (!$curl) throw new Failure('DEBIT_NETWORK');
        $headers = ['Accept: application/json','Content-Type: application/json'];
        $options = [
            CURLOPT_VERBOSE=>false, CURLOPT_RETURNTRANSFER=>true,
             CURLOPT_SSL_VERIFYPEER=>true, CURLOPT_SSL_VERIFYHOST=>2,
            CURLOPT_PROTOCOLS=>CURLPROTO_HTTPS, CURLOPT_FOLLOWLOCATION=>false,
            CURLOPT_CONNECTTIMEOUT=>5, CURLOPT_TIMEOUT=>25, CURLOPT_MAXFILESIZE=>2000000,
        ];
        if ($ca !== null && $ca !== "") $options[CURLOPT_CAINFO]=$ca;
        if ($step === 0) {
            $options[CURLOPT_POST] = true;
            $options[CURLOPT_POSTFIELDS] = json_encode([
                'Usuario'=>$siro['user'], 'Password'=>$siro['password'],
            ], JSON_THROW_ON_ERROR);
        } else {
            $headers[] = 'Authorization: Bearer '.$token;
            $options[CURLOPT_HTTPGET] = true;
        }
        $options[CURLOPT_HTTPHEADER] = $headers;
        try {
            if (!curl_setopt_array($curl, $options)) throw new Failure('DEBIT_NETWORK');
            $response = curl_exec($curl);
            if (!is_string($response)) throw new Failure('DEBIT_NETWORK');
            if (curl_getinfo($curl, CURLINFO_RESPONSE_CODE) !== 200) {
                throw new Failure($step === 0 ? 'DEBIT_SESSION' : 'DEBIT_AGREEMENTS');
            }
        } finally { curl_close($curl); }
        $decoded = json_decode(str_starts_with($response, "\xEF\xBB\xBF") ? substr($response,3) : $response,
                               false, 32, JSON_BIGINT_AS_STRING | JSON_THROW_ON_ERROR);
        if ($ca !== null && $ca !== "") $options[CURLOPT_CAINFO]=$ca;
        if ($step === 0) {
            $token = $decoded->access_token ?? null;
            if (!is_string($token) || !preg_match('/^[A-Za-z0-9._~+\/=\-]{1,8192}$/D', $token))
                throw new Failure('DEBIT_SESSION');
        }
    }
    if (!is_array($decoded)) throw new Failure('DEBIT_FORMAT');
    return $decoded;
}

function adminFor(#[\SensitiveParameter] array $contracts, string $agreement): string {
    $found = null;
    foreach ($contracts as $contract) {
        if ((string)($contract->nro_empresa ?? '') !== $agreement) continue;
        $admin = (string)($contract->cuit_administrador ?? '');
        if (!preg_match('/^[0-9]{11}$/D', $admin) || ($found !== null && $found !== $admin))
            throw new Failure('DEBIT_SCOPE');
        $found = $admin;
    }
    return $found ?? throw new Failure('DEBIT_SCOPE');
}

function serviceCode(int $id, #[\SensitiveParameter] array $rows): array {
    // Phantom valida el orden descendente. Se toma el convenio de la primera
    // factura y se pasa la página original completa a la función del portal.
    foreach ($rows as $row) {
        if (!in_array($row['Estado'] ?? '', ['PAGADA','IMPAGA'], true)) continue;
        if (!preg_match('/^factura\b/i', trim((string)($row['Tipo'] ?? '')))) continue;
        if (!is_string($row['SIRO_CE'] ?? null) || !preg_match('/^\d{19}$/D', $row['SIRO_CE']))
            throw new Failure('SIN_CPE_RECIENTE');
        $agreement = substr($row['SIRO_CE'], -10);
        return [$agreement, debitCpe($id, $rows, $agreement)];
    }
    throw new Failure('SIN_FACTURAS');
}

try {
    $c=config();
    $runtime=realpath((string)getenv('MI_USITTEL_RUNTIME'));
    if (!$runtime || insideRepo($runtime) || $c['mode']!=='phantom' || !$c['siro']['enabled']) throw new Failure('CONFIGURATION');
    $ph=new Phantom($c,$runtime,new CurlTransport($c));
    $contracts=readAgreements($c['siro'],$c['ca_file']);
    $agreement=null;
    foreach ([1,5] as $id) {
        $ph->scope([$id]);
        [$number,$cpe]=serviceCode($id,$ph->invoiceRows($id));
        if ($agreement!==null && $number!==$agreement) throw new Failure('DEBIT_SCOPE');
        $agreement=$number;
        $admin=adminFor($contracts,$number);
        $bank=new DebitSiroHttp(['environment'=>'produccion','allow_enroll'=>false,'ca_file'=>$c['ca_file'],
            'user'=>$c['siro']['user'],'password'=>$c['siro']['password'],'agreement'=>$number,'admin'=>$admin]);
        $bank->lookup($cpe);
    }
    $path=$runtime.'/siro-pilot-v1.json';
    if (!file_exists($path)) {
        $data=['enabled'=>true,'environment'=>'produccion','allowed_idas'=>[1,5],'agreement'=>$agreement,'admin'=>$admin,
            'journal_key'=>bin2hex(random_bytes(32)),'allow_enroll'=>true,'cbu_approved'=>true,'capture_approved'=>true,
            'billing_approved'=>true,'verify_card_at_bank'=>true];
        $tmp=tempnam($runtime,'pilot-');
        if (!$tmp || file_put_contents($tmp,json_encode($data,JSON_THROW_ON_ERROR))===false || !chmod($tmp,0600) || !link($tmp,$path)) throw new Failure('PRIVATE_STORAGE');
        unlink($tmp);
    }
    if (is_link($path)) throw new Failure('PRIVATE_STORAGE');
    $settings=json_decode(file_get_contents($path),true,32,JSON_THROW_ON_ERROR);
    if (($settings['agreement']??null)!==$agreement || ($settings['admin']??null)!==$admin ||
        ($settings['enabled']??null)!==true || ($settings['environment']??null)!=='produccion' ||
        !is_string($settings['journal_key']??null) || strlen($settings['journal_key'])<32)
        throw new Failure('CONFIGURATION');
    if (($settings['all_services']??false)!==true) {
        $settings['all_services']=true;
        $tmp=tempnam($runtime,'debit-config-');
        if (!$tmp) throw new Failure('PRIVATE_STORAGE');
        try {
            if (!chmod($tmp,0600) || file_put_contents($tmp,json_encode($settings,JSON_THROW_ON_ERROR))===false ||
                !rename($tmp,$path)) throw new Failure('PRIVATE_STORAGE');
        } finally { if (is_file($tmp)) unlink($tmp); }
    }
    require_once __DIR__.'/../autogestion/server/DebitPortal.php';
    $_SERVER['HTTPS']='on';
    $live=config();
    if (!debitPortalEnabled($live,725) || debitPortalEnabled($live,null) ||
        ($live['debit_enrollment']['cbu_approved']??null)!==true ||
        ($live['debit_enrollment']['verify_card_at_bank']??null)!==true ||
        ($live['debit_enrollment']['allow_enroll']??null)!==true ||
        ($live['debit_enrollment']['capture_approved']??null)!==true ||
        ($live['debit_enrollment']['billing_approved']??null)!==true) throw new Failure('CONFIGURATION');
    echo "Acceso general configurado para el convenio verificado.\n";
} catch (\Throwable $e) {
    fwrite(STDERR,"No se pudo preparar el piloto: ".($e instanceof Failure?$e->kind:'CONFIGURATION')."\n"); exit(1);
}
