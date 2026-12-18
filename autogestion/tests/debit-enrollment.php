<?php
declare(strict_types=1);
namespace MiUsittel;
if (PHP_SAPI !== 'cli' || getenv('MI_USITTEL_TEST') !== '1') exit(2);
require_once __DIR__.'/../server/Core.php';
require_once __DIR__.'/../server/DebitEnrollment.php';

// Synthetic vectors shared with js/debit-examples.js. The only bank below is in memory.
const VISA = '4111111111111111';
const MC = '5555555555554444';
const CBU = '2850001012345678901233';
const ISSUERS = [
    41111111=>['type'=>'credit','bank'=>true,'brand'=>'Visa'],
    55555555=>['type'=>'credit','bank'=>true,'brand'=>'Mastercard'],
    40000001=>['type'=>'debit'], 40000002=>['type'=>'prepaid'],
    40000003=>['type'=>'credit','bank'=>false],
];
const AGREEMENT = '1234567890';
const CPE = '000000001'.AGREEMENT;
const OTHER_CPE = '000000005'.AGREEMENT;
const INVOICE = ['IDA'=>1, 'Tipo'=>'Factura B', 'Estado'=>'PAGADA', 'SIRO_CE'=>CPE];
const STAMP = '2026-12-12T16:29:54.877';
const ACTIVE = ['numeroClienteEmpresa'=>CPE,'tipoAdhesion'=>'VS','numeroAdhesion'=>VISA,'fechaAlta'=>STAMP,'fechaBaja'=>null];
const CANCELLED = ['fechaBaja'=>'2026-12-13T11:12:13Z'] + ACTIVE;
const PUBLIC_VISA = ['state'=>'registered','type'=>'VS','last'=>'1111','date'=>STAMP];
const SCOPE = 'service-1:revision-1';
const FIXTURE = ['method'=>'card','number'=>VISA,'type'=>'VS'];
const KEY = 'private-test-only-not-a-real-key-123';

$count = 0;
function check(bool $ok, string $name): void {
    if (!$ok) throw new \RuntimeException('Failed debit check '.$name);
    ++$GLOBALS['count'];
}
function fails(string $kind, callable $action): void {
    try { $action(); }
    catch (Failure $e) { check($e->kind === $kind, $kind); return; }
    throw new \RuntimeException('Expected debit failure '.$kind);
}
function recordPath(string $dir, string $environment, string $cpe): string {
    return $dir.'/adhesion-'.hash('sha256',$environment.':'.$cpe).'.json';
}
final class MemoryDebitBank implements DebitBank, DebitCancellation {
    public function deactivate(string $cpe): void { $this->events[]="cancel"; }
    public bool $allowed = true;
    public array $events = [];
    public int $posts = 0;
    public bool $reserved = false;
    public function __construct(public array $reads = [[]], public array|\Throwable $reply = ACTIVE, public string $file = '') {}
    public function authorized(string $agreement): bool {
        $this->events[] = 'authorize';
        return $this->allowed && $agreement === AGREEMENT;
    }
    public function lookup(string $cpe): array {
        $this->events[] = 'lookup';
        if (!$this->reads) throw new \LogicException('Unexpected lookup');
        $next = array_shift($this->reads);
        if ($next instanceof \Throwable) throw $next;
        return $next;
    }
    public function enroll(string $cpe, string $type, #[\SensitiveParameter] string $number): array {
        $this->events[] = 'enroll';
        ++$this->posts;
        $saved = is_file($this->file) ? file_get_contents($this->file) : '';
        $row = json_decode($saved, true);
        $this->reserved = ($row['state'] ?? null) === 'pending' && $row['type'] === $type
            && $row['last'] === substr($number,-4) && $row['consent'] === 'debit-v1'
            && !str_contains($saved,$number) && !str_contains($saved,$cpe) && !str_contains($saved,KEY);
        if ($this->reply instanceof \Throwable) throw $this->reply;
        return $this->reply;
    }
}
function flow(MemoryDebitBank $bank, string $dir, bool $enabled = true, bool $preferred = false,
    string $env = 'simulacion', int $ida = 1, string $cpe = CPE): DebitEnrollment {
    $bank->file = recordPath($dir,$env,$cpe);
    return new DebitEnrollment($bank,$dir,$ida,$cpe,AGREEMENT,$env,KEY,$enabled,$preferred);
}
function newDirectory(): string {
    $dir = sys_get_temp_dir().'/mi-debit-enroll-'.bin2hex(random_bytes(12));
    if (!mkdir($dir,0700)) throw new \RuntimeException('Test directory unavailable');
    $GLOBALS['dirs'][] = $dir;
    return $dir;
}
function challenge(DebitEnrollment $flow, ?array $fixture = null, string $scope = SCOPE): array {
    $result = debitAction('debit-info',[],$flow,$scope,ISSUERS,$fixture);
    check($result['state'] === 'none' && preg_match('/^[a-f0-9]{64}$/D',$result['nonce']) === 1,'new challenge');
    return ['nonce'=>$result['nonce'],'consent'=>true] + ($fixture ? [] : ['method'=>'card','number'=>VISA]);
}

$dirs = [];
$_SESSION = [];
try {
    check(debitIssuer('41111111',ISSUERS) === 'VS' && debitIssuer('55555555',ISSUERS) === 'MC','issuer brands');
    check(debitIssuer('41111111',[411111=>ISSUERS[41111111]]) === 'VS','six digits fallback');
    fails('DEBIT_DEBIT',fn()=>debitIssuer('41111111',[41111111=>['type'=>'debit'],411111=>ISSUERS[41111111]]));
    fails('DEBIT_UNKNOWN',fn()=>debitIssuer('41111111',[41111111=>ISSUERS[55555555]]));
    fails('DEBIT_UNKNOWN',fn()=>debitIssuer('41111111',[41111111=>null,411111=>ISSUERS[41111111]]));
    fails('DEBIT_FORMAT',fn()=>debitIssuer(VISA,ISSUERS));
    fails('DEBIT_BRAND',fn()=>debitIssuer('37000000',ISSUERS));
    foreach (['22210000','27209999'] as $prefix) {
        check(debitIssuer($prefix,[$prefix=>ISSUERS[55555555]]) === 'MC','Mastercard range');
    }
    foreach (['22200000','27210000'] as $prefix) fails('DEBIT_BRAND',fn()=>debitIssuer($prefix,ISSUERS));
    foreach ([[VISA,'VS'],[MC,'MC'],[CBU,'DD']] as [$number,$type]) {
        check(debitInstrument($type === 'DD' ? 'account' : 'card',$number,ISSUERS) === $type,'approved instrument '.$type);
    }
    foreach ([['4000000100000001','DEBIT_DEBIT'],['4000000200000000','DEBIT_PREPAID'],
        ['4000000300000009','DEBIT_NONBANK'],['4000000400000008','DEBIT_UNKNOWN'],
        ['4111111111111112','DEBIT_FORMAT'],[VISA."\n",'DEBIT_FORMAT']] as [$number,$kind]) {
        fails($kind,fn()=>debitInstrument('card',$number,ISSUERS));
    }
    foreach (['0000001712345678901233','2850001012345678901234','2850001112345678901233',
        '2850001000000000000000',substr(CBU,1)] as $number) {
        fails('DEBIT_CBU',fn()=>debitInstrument('account',$number,ISSUERS));
    }
    fails('DEBIT_FORMAT',fn()=>debitInstrument('other',VISA,ISSUERS));
    check(debitCpe(1,[['Tipo'=>'Nota de crédito'],INVOICE,['Estado'=>'IMPAGA','IDA'=>'1'] + INVOICE],AGREEMENT) === CPE,'paid and unpaid');
    check(debitCpe(5,[['Estado'=>'IMPAGA','IDA'=>'5','SIRO_CE'=>OTHER_CPE] + INVOICE],AGREEMENT) === OTHER_CPE,'other service');
    foreach ([[],[['Tipo'=>'Recibo'] + INVOICE],[['Estado'=>'ANULADA'] + INVOICE],[['IDA'=>'5'] + INVOICE],[['IDA'=>null] + INVOICE],
        [['SIRO_CE'=>null] + INVOICE],[['SIRO_CE'=>(int)CPE] + INVOICE],[['SIRO_CE'=>OTHER_CPE] + INVOICE],
        [INVOICE,['SIRO_CE'=>'0000000019999999999'] + INVOICE]] as $rows) {
        fails('DEBIT_SERVICE',fn()=>debitCpe(1,$rows,AGREEMENT));
    }
    $old=array_diff_key(INVOICE,['SIRO_CE'=>true]);
    check(debitCpe(1,[INVOICE,$old],AGREEMENT)===CPE,'legacy invoice without code');
    fails('DEBIT_SERVICE',fn()=>debitCpe(1,[$old,INVOICE],AGREEMENT));
    fails('DEBIT_SERVICE',fn()=>debitCpe(1,[INVOICE,['SIRO_CE'=>null]+INVOICE],AGREEMENT));
    fails('DEBIT_SERVICE',fn()=>debitCpe(0,[INVOICE],AGREEMENT));
    fails('DEBIT_SERVICE',fn()=>debitCpe(1,[INVOICE],'123'));

    $dir = newDirectory();
    $bank = new MemoryDebitBank([[],[],[ACTIVE],[ACTIVE]]);
    $flow = flow($bank,$dir);
    $body = challenge($flow);
    check(debitAction('debit-issuer',['prefix'=>'41111111'],$flow,SCOPE,ISSUERS) === ['type'=>'VS'],'issuer route');
    foreach ([['ida'=>5],['cpe'=>OTHER_CPE],['consent'=>false],['consent'=>1],['nonce'=>null],['environment'=>'produccion']] as $extra) {
        fails('BAD_REQUEST',fn()=>debitAction('debit-enroll',$extra + $body,$flow,SCOPE,ISSUERS));
    }
    fails('BAD_REQUEST',fn()=>debitAction('debit-info',['ida'=>1],$flow,SCOPE,ISSUERS));
    fails('BAD_REQUEST',fn()=>debitAction('debit-issuer',['prefix'=>'41111111','number'=>VISA],$flow,SCOPE,ISSUERS));
    check($bank->posts === 0,'reject invalid bodies before posting');
    check(debitAction('debit-enroll',$body,$flow,SCOPE,ISSUERS) === PUBLIC_VISA,'registration with independent readback');
    check($bank->events === ['authorize','lookup','authorize','lookup','enroll','lookup'] && $bank->reserved,'reserved before one POST');
    fails('DEBIT_EXPIRED',fn()=>debitAction('debit-enroll',$body,$flow,SCOPE,ISSUERS));
    check(flow($bank,$dir)->run('MC',MC) === PUBLIC_VISA && $bank->posts === 1,'another session cannot replace');
    $saved = file_get_contents($bank->file);
    check(!str_contains($saved,VISA) && !str_contains($saved,CPE) && !str_contains($saved,KEY)
        && !str_contains($saved,$body['nonce']) && json_decode($saved,true)['state'] === 'registered','private journal');
    foreach (['2026-12-12T16:29:54.8765134-03:00'=>true,'2026-12-12T19:29:54.877Z'=>true,
        '2026-12-12T16:29:54.886-03:00'=>false, '2026-12-12T16:29:54.877Z'=>false] as $instant=>$same) {
        $r=flow(new MemoryDebitBank([[['fechaAlta'=>$instant]+ACTIVE]]),$dir)->run();
        check($r['state']===($same?'registered':'review'),'timestamp rounding');
    }
    foreach ([[],[['fechaAlta'=>'2026-12-14T11:12:13Z'] + ACTIVE],[['numeroAdhesion'=>'4555555555551111'] + ACTIVE],
        [['numeroAdhesion'=>MC,'tipoAdhesion'=>'MC'] + ACTIVE]] as $changed) {
        $other = new MemoryDebitBank([$changed]);
        check(flow($other,$dir)->run('VS',VISA) === ['state'=>'review'] && !$other->posts,'changed or missing record');
    }
    check(flow(new MemoryDebitBank(),$dir,env:'homologacion')->run() === ['state'=>'none'],'separate environments');
    check(flow(new MemoryDebitBank(),$dir,ida:5,cpe:OTHER_CPE)->run() === ['state'=>'none'],'separate services');
    fails('DEBIT_CONFIGURATION',fn()=>flow(new MemoryDebitBank(),$dir,env:'otro'));
    fails('DEBIT_CONFIGURATION',fn()=>flow(new MemoryDebitBank(),$dir,cpe:'0000000019999999999'));
    file_put_contents($bank->file,'{');
    $badFile = new MemoryDebitBank();
    fails('PRIVATE_STORAGE',fn()=>flow($badFile,$dir)->run('VS',VISA));
    check(!$badFile->events,'corrupt reservation blocks bank access');

    foreach (['scope','expired','nonce','invalid','replaced'] as $reason) {
        $bank = new MemoryDebitBank([[],[]]);
        $flow = flow($bank,newDirectory());
        $body = challenge($flow);
        $scope = $reason === 'scope' ? 'service-5:revision-2' : SCOPE;
        if ($reason === 'expired') $_SESSION['debit_challenge']['until'] = time()-1;
        if ($reason === 'nonce') $body['nonce'] = 'invalid';
        if ($reason === 'invalid') $body['number'] = '4000000100000001';
        if ($reason === 'replaced') challenge($flow);
        fails($reason === 'invalid' ? 'DEBIT_DEBIT' : 'DEBIT_EXPIRED',fn()=>debitAction('debit-enroll',$body,$flow,$scope,ISSUERS));
        check(!isset($_SESSION['debit_challenge']) && !$bank->posts,'spent challenge '.$reason);
    }
    $bank = new MemoryDebitBank([[],[],[ACTIVE]]);
    $flow = flow($bank,newDirectory(),env:'homologacion');
    $body = challenge($flow,FIXTURE);
    fails('BAD_REQUEST',fn()=>debitAction('debit-enroll',$body + ['number'=>MC],$flow,SCOPE,ISSUERS,FIXTURE));
    fails('BAD_REQUEST',fn()=>debitAction('debit-issuer',['prefix'=>'41111111'],$flow,SCOPE,ISSUERS,FIXTURE));
    check(debitAction('debit-enroll',$body,$flow,SCOPE,ISSUERS,FIXTURE) === PUBLIC_VISA && $bank->reserved,'fixed lab instrument');
    $flow = flow(new MemoryDebitBank(),newDirectory(),env:'homologacion');
    $body = challenge($flow,FIXTURE);
    fails('DEBIT_CONFIGURATION',fn()=>debitAction('debit-enroll',$body,$flow,SCOPE,ISSUERS,['type'=>'MC'] + FIXTURE));

    foreach ([['MC',MC],['DD',CBU]] as [$type,$number]) {
        $row = ['numeroAdhesion'=>$number,'tipoAdhesion'=>$type,'numeroClienteEmpresa'=>OTHER_CPE] + ACTIVE;
        $bank = new MemoryDebitBank([[],[['numeroClienteEmpresa'=>OTHER_CPE] + CANCELLED],[$row]],$row);
        $flow = flow($bank,newDirectory(),ida:5,cpe:OTHER_CPE);
        $otherScope = 'service-5:revision-2';
        $body = ['method'=>$type === 'DD' ? 'account' : 'card','number'=>$number] + challenge($flow,scope:$otherScope);
        $result = debitAction('debit-enroll',$body,$flow,$otherScope,ISSUERS);
        check($result === ['state'=>'registered','type'=>$type,'last'=>substr($number,-4),'date'=>STAMP]
            && $bank->reserved && $bank->posts === 1 && !str_contains(file_get_contents($bank->file),$number),'history and new '.$type);
    }
    $bank = new MemoryDebitBank();
    $bank->allowed = false;
    fails('DEBIT_CONFIGURATION',fn()=>flow($bank,newDirectory())->run('VS',VISA));
    check($bank->events === ['authorize'],'no exposure before authorization');
    $bank = new MemoryDebitBank([[],[]]);
    $flow = flow($bank,newDirectory(),enabled:false,env:'produccion');
    check(debitAction('debit-info',[],$flow,SCOPE,ISSUERS) === ['state'=>'readonly'],'read-only without nonce');
    fails('FORBIDDEN',fn()=>$flow->run('VS',VISA));
    check(!$bank->posts,'read only cannot post');
    check(!debitPreferred(['MedioPagoPreferido'=>'EFECTIVO']),'manual payment');
    check(debitPreferred(['MedioPagoPreferido'=>['unexpected']]),'invalid preferred type');
    foreach (['SDT','SDC'] as $preferred) {
        $flag = debitPreferred(['MedioPagoPreferido'=>' '.strtolower($preferred).' ']);
        $existing = $preferred === 'SDT' ? ACTIVE : ['numeroAdhesion'=>CBU,'tipoAdhesion'=>'DD'] + ACTIVE;
        $bank = new MemoryDebitBank([[],[],[$existing]]);
        $flow = flow($bank,newDirectory(),preferred:$flag);
        check(debitAction('debit-info',[],$flow,SCOPE,ISSUERS) === ['state'=>'review'],'preferred '.$preferred);
        check($flow->run('VS',VISA) === ['state'=>'review'] && !$bank->posts,'no duplicate preferred '.$preferred);
        check($flow->run() === array_replace(PUBLIC_VISA,['type'=>$existing['tipoAdhesion'],'last'=>substr($existing['numeroAdhesion'],-4)]),'existing registration '.$preferred);
    }
    $bank = new MemoryDebitBank([[],[ACTIVE]]);
    $flow = flow($bank,newDirectory());
    check(debitAction('debit-enroll',challenge($flow),$flow,SCOPE,ISSUERS) === PUBLIC_VISA && !$bank->posts,'concurrent registration');
    foreach ([[ACTIVE,ACTIVE],['unexpected'=>ACTIVE],[['numeroClienteEmpresa'=>OTHER_CPE] + ACTIVE],
        [['fechaAlta'=>'2026-02-30T12:00:00'] + ACTIVE],[['fechaAlta'=>'2026-12-12T99:99:99'] + ACTIVE],[['fechaBaja'=>'?'] + ACTIVE],
        [array_diff_key(ACTIVE,['fechaBaja'=>true])],[['tipoAdhesion'=>'XX'] + ACTIVE],
        [['numeroAdhesion'=>'1111'] + ACTIVE]] as $bad) {
        $bank = new MemoryDebitBank([$bad]);
        fails('DEBIT_UNCERTAIN',fn()=>flow($bank,newDirectory())->run('VS',VISA));
        check(!$bank->posts,'ambiguous status never posts');
    }
    foreach ([[new Failure('DEBIT_TIMEOUT'),null],[new \RuntimeException('fixture'),null],
        [[],null],[CANCELLED,null],[['numeroAdhesion'=>MC,'tipoAdhesion'=>'MC'] + ACTIVE,null],
        [ACTIVE,[]],[ACTIVE,new Failure('DEBIT_TIMEOUT')],[ACTIVE,[ACTIVE,ACTIVE]]] as [$reply,$readback]) {
        $dir = newDirectory();
        $reads = $readback === null ? [[]] : [[], $readback];
        $bank = new MemoryDebitBank([...$reads,[],[ACTIVE]],$reply);
        check(flow($bank,$dir)->run('VS',VISA) === ['state'=>'pending'] && $bank->reserved,'uncertain post kept pending');
        check(flow($bank,$dir)->run('VS',VISA) === ['state'=>'pending'] && $bank->posts === 1,'pending not replayed');
        check(flow($bank,$dir)->run() === PUBLIC_VISA && $bank->posts === 1,'later read reconciles');
    }
    $masked=['numeroAdhesion'=>str_repeat('X',12).substr(VISA,-4)]+ACTIVE;
    $bank=new MemoryDebitBank([[],[$masked]],new Failure('DEBIT_FORMAT'));
    check(flow($bank,newDirectory())->run('VS',VISA)===PUBLIC_VISA && $bank->posts===1,'masked live read after uncertain response');
    $bank=new MemoryDebitBank([[],[['numeroAdhesion'=>str_repeat('X',12).'9999']+ACTIVE]],new Failure('DEBIT_FORMAT'));
    check(flow($bank,newDirectory())->run('VS',VISA)===['state'=>'review'],'different masked ending requires review');
    $bank = new MemoryDebitBank([[],[],[]],new Failure('DEBIT_REJECTED',422));
    $flow = flow($bank,newDirectory());
    check($flow->run('VS',VISA) === ['state'=>'rejected'] && $flow->run('VS',VISA) === ['state'=>'rejected']
        && $flow->run() === ['state'=>'rejected'] && $bank->posts === 1,'explicit rejection not retried');
    $bank = new MemoryDebitBank([new Failure('DEBIT_TIMEOUT')]);
    fails('DEBIT_TIMEOUT',fn()=>flow($bank,newDirectory())->run('VS',VISA));
    check(!$bank->posts && !is_file($bank->file),'initial lookup failure is safe');
    foreach ([[[CANCELLED],'cancelled'],[[ACTIVE],'cancel_unconfirmed'],[[],'cancel_unconfirmed']] as [$after,$state]) {
        $bank=new MemoryDebitBank([[ACTIVE],$after]);
        $flow=flow($bank,newDirectory());
        check($flow->cancel(PUBLIC_VISA)===['state'=>$state] && $bank->events===['authorize','lookup','cancel','lookup'],'cancel readback '.$state);
    }
    $bank=new MemoryDebitBank([[ACTIVE]]);
    fails('DEBIT_EXPIRED',fn()=>flow($bank,newDirectory())->cancel(['last'=>'9999']+PUBLIC_VISA));
    check(!in_array('cancel',$bank->events,true),'changed mandate protected');
    $bank=new MemoryDebitBank([[],[ACTIVE],[CANCELLED]]);
    $flow=flow($bank,newDirectory());
    check($flow->run('VS',VISA)===PUBLIC_VISA && $flow->run()===['state'=>'none'],'outside cancellation wins over saved registration');
    echo $count;
} finally {
    foreach ($dirs as $dir) {
        foreach (glob($dir.'/adhesion-*') as $file) unlink($file);
        rmdir($dir);
    }
}
