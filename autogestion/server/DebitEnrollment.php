<?php
declare(strict_types=1);
namespace MiUsittel;
require_once __DIR__.'/DebitSiroHttp.php';

// A prefix can establish eligibility only with an approved, current issuer source.
function debitIssuer(string $prefix,array $issuers,bool $verifyAtBank=false): string {
    if(!preg_match('/^\d{8}$/D',$prefix)) throw new Failure('DEBIT_FORMAT',422);
    $first=(int)substr($prefix,0,4);
    $brand=match(true) {
        $prefix[0]==='4'=>'Visa',
        ($first>=5100 && $first<=5599) || ($first>=2221 && $first<=2720)=>'Mastercard',
        default=>throw new Failure('DEBIT_BRAND',422)
    };
    $row=array_key_exists($prefix,$issuers)?$issuers[$prefix]:($issuers[substr($prefix,0,6)]??null);
    if ($row===null && $verifyAtBank) return $brand==='Visa'?'VS':'MC';
    if(($row['type']??null)==='debit') throw new Failure('DEBIT_DEBIT',422);
    if(($row['type']??null)==='prepaid') throw new Failure('DEBIT_PREPAID',422);
    if(($row['bank']??null)===false) throw new Failure('DEBIT_NONBANK',422);
    if(($row['brand']??null)!==$brand || ($row['bank']??null)!==true || ($row['type']??null)!=='credit')
        throw new Failure('DEBIT_UNKNOWN',422);
    return $brand==='Visa'?'VS':'MC';
}

function debitInstrument(string $method,#[\SensitiveParameter] string $number,array $issuers,bool $verifyAtBank=false): string {
    if($method==='account') {
        if(!preg_match('/^\d{22}$/D',$number) || str_starts_with($number,'000') || trim(substr($number,8),'0')==='')
            throw new Failure('DEBIT_CBU',422);
        foreach([0=>'7139713',8=>'3971397139713'] as $start=>$weights) {
            $sum=0;
            for($i=0;$i<strlen($weights);$i++) $sum+=(int)$weights[$i]*(int)$number[$start+$i];
            if(($sum+(int)$number[$start+$i])%10!==0) throw new Failure('DEBIT_CBU',422);
        }
        return 'DD';
    }
    if($method!=='card' || !preg_match('/^\d{16}$/D',$number)) throw new Failure('DEBIT_FORMAT',422);
    $sum=0;
    for($i=0;$i<16;$i++) {
        $digit=(int)$number[$i]*($i%2?1:2);
        $sum+=$digit>9?$digit-9:$digit;
    }
    if($sum%10!==0) throw new Failure('DEBIT_FORMAT',422);
    return debitIssuer(substr($number,0,8),$issuers,$verifyAtBank);
}

function debitPreferred(array $customer): bool {
    $method=$customer['MedioPagoPreferido']??'';
    return !is_string($method) || in_array(strtoupper(trim($method)),['SDT','SDC'],true);
}

function debitCpe(int $ida,array $rows,string $agreement): string {
    if($ida<1 || !preg_match('/^\d{10}$/D',$agreement)) throw new Failure('DEBIT_SERVICE',409);
    $verified=null;
    foreach($rows as $r) {
        if(!in_array($r['Estado']??null,['PAGADA','IMPAGA'],true) ||
            !preg_match('/^factura\b/i',trim((string)($r['Tipo']??'')))) continue;
        // Older Phantom invoices can omit this field. The newest invoice must
        // always supply it. Never ignore a malformed or conflicting value.
        if($verified!==null && !array_key_exists('SIRO_CE',$r) &&
            (!array_key_exists('IDA',$r) || in_array($r['IDA'],[$ida,(string)$ida],true))) continue;
        $cpe=$r['SIRO_CE']??null;
        if(!is_string($cpe) || !preg_match('/^\d{19}$/D',$cpe) || substr($cpe,9)!==$agreement ||
            substr($cpe,0,9)!==str_pad((string)$ida,9,'0',STR_PAD_LEFT) ||
            (array_key_exists('IDA',$r) && !in_array($r['IDA'],[$ida,(string)$ida],true)) ||
            ($verified!==null && $verified!==$cpe)) throw new Failure('DEBIT_SERVICE',409);
        $verified=$cpe;
    }
    return $verified??throw new Failure('DEBIT_SERVICE',409);
}

final class DebitEnrollment {
    private string $file;

    public function __construct(private DebitBank $bank,string $dir,private int $ida,private string $cpe,
        private string $agreement,private string $environment,#[\SensitiveParameter] private string $secret,
        private bool $canEnroll,private bool $alreadyPreferred=false) {
        if(!in_array($environment,['produccion','homologacion','simulacion'],true) || $ida<1 || strlen($secret)<32 ||
            !preg_match('/^\d{19}$/D',$cpe) || !preg_match('/^\d{10}$/D',$agreement) || !str_ends_with($cpe,$agreement))
            throw new Failure('DEBIT_CONFIGURATION');
        $this->file=$dir.'/adhesion-'.hash('sha256',$environment.':'.$cpe).'.json';
    }

    private function save(array $row): void {
        $tmp=$this->file.'.'.bin2hex(random_bytes(12));
        $json=json_encode($row,JSON_THROW_ON_ERROR);
        $f=fopen($tmp,'xb');
        if(!$f) throw new Failure('PRIVATE_STORAGE');
        try {
            try {
                if(!chmod($tmp,0600) || fwrite($f,$json)!==strlen($json) || !fflush($f) ||
                    (function_exists('fsync') && !fsync($f))) throw new Failure('PRIVATE_STORAGE');
            } finally { fclose($f); }
            if(!rename($tmp,$this->file)) throw new Failure('PRIVATE_STORAGE');
        } finally { if(is_file($tmp)) unlink($tmp); }
    }

    private function fingerprint(string $type,#[\SensitiveParameter] string $number): string {
        return hash_hmac('sha256',$this->environment.'|'.$this->cpe.'|'.$type.'|'.$number,$this->secret);
    }

    // Individual lookups include historical cancellations. Never infer "absent" from malformed data.
    private function current(#[\SensitiveParameter] array $rows): ?array {
        if(!array_is_list($rows)) throw new Failure('DEBIT_UNCERTAIN');
        $match=null;
        foreach($rows as $row) {
            if(!is_array($row) || ($row['numeroClienteEmpresa']??null)!==$this->cpe ||
                !array_key_exists('fechaBaja',$row) || !self::date($row['fechaAlta']??null)) throw new Failure('DEBIT_UNCERTAIN');
            if($row['fechaBaja']!==null) {
                if(!self::date($row['fechaBaja'])) throw new Failure('DEBIT_UNCERTAIN');
                continue;
            }
            $type=$row['tipoAdhesion']??null;
            $number=$row['numeroAdhesion']??null;
            if ($match===null && in_array($type,['VS','MC'],true) && is_string($number) &&
                preg_match('/^X{12}([0-9]{4})$/D',$number,$masked)) {
                $match=['type'=>$type,'last'=>$masked[1],'date'=>$row['fechaAlta'],'masked'=>true];
                continue;
            }
            if($match!==null || !in_array($type,['VS','MC','DD'],true) ||
                !is_string($number) || !preg_match($type==='DD'?'/^\d{22}$/D':'/^\d{16}$/D',$number))
                throw new Failure('DEBIT_UNCERTAIN');
            $match=['type'=>$type,'last'=>substr($number,-4),'date'=>$row['fechaAlta'],'fingerprint'=>$this->fingerprint($type,$number)];
        }
        return $match;
    }

    private static function date(mixed $value): bool {
        return is_string($value) && (bool)preg_match('/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,7})?(?:Z|[+-]\d\d:\d\d)?$/D',$value)
            && checkdate((int)substr($value,5,2),(int)substr($value,8,2),(int)substr($value,0,4));
    }

    // SIRO returns a timestamp with offset and seven decimals on POST, but an
    // Argentine wall time rounded to database precision on subsequent GETs.
    private static function sameInstant(string $posted,string $read): bool {
        if(!self::date($posted) || !self::date($read)) return false;
        $micros=static function(string $v): int {
            $v=preg_replace('/(\.\d{6})\d/','$1',$v);
            $d=new \DateTimeImmutable($v,new \DateTimeZone('America/Argentina/Buenos_Aires'));
            return $d->getTimestamp()*1000000+(int)$d->format('u');
        };
        return abs($micros($posted)-$micros($read))<=5000;
    }

    private function verified(array $match,?array $saved): array {
        // The bank confirms one active mandate for this exact service. A masked
        // response confirms only the reported brand and ending, never the full PAN.
        if (!empty($match['masked'])) {
            if ($saved!==null && (($saved['type']??null)!==$match['type'] ||
                ($saved['last']??null)!==$match['last'] ||
                (isset($saved['date']) && !self::sameInstant($saved['date'],$match['date'])))) return ['state'=>'review'];
            if ($saved!==null && $saved['state']!=='registered') {
                $saved['state']='registered';
                $saved['date']=$match['date'];
                $saved['verifiedAt']=gmdate('c');
                $this->save($saved);
            }
            unset($match['masked']);
            return ['state'=>'registered']+$match;
        }
        if($saved!==null) {
            if(!hash_equals($saved['fingerprint'],$match['fingerprint']) ||
                (isset($saved['date']) && !self::sameInstant($saved['date'],$match['date']))) return ['state'=>'review'];
            if($saved['state']!=='registered') {
                $saved['state']='registered';
                $saved['date']=$match['date'];
                $saved['verifiedAt']=gmdate('c');
                $this->save($saved);
            }
        }
        unset($match['fingerprint']);
        return ['state'=>'registered']+$match;
    }

    private function cancelled(array $rows, array $expected): bool {
        foreach ($rows as $row) {
            if ($row['fechaBaja'] === null || !isset($expected['date']) ||
                !self::sameInstant($expected['date'],$row['fechaAlta'])) continue;
            $row['fechaBaja'] = null;
            $old = $this->current([$row]);
            if ($old['type'] === $expected['type'] && $old['last'] === $expected['last'] &&
                (!isset($expected['fingerprint'],$old['fingerprint']) || hash_equals($expected['fingerprint'],$old['fingerprint']))) return true;
        }
        return false;
    }

    public function cancel(array $expected): array {
        if (!$this->canEnroll || !($this->bank instanceof DebitCancellation)) throw new Failure('FORBIDDEN',403);
        return locked($this->file.'.lock',function() use ($expected) {
            if (!$this->bank->authorized($this->agreement)) throw new Failure('DEBIT_CONFIGURATION');
            $rows=$this->bank->lookup($this->cpe);
            $active=$this->current($rows);
            if ($active===null && $this->cancelled($rows,$expected)) return ['state'=>'cancelled'];
            if (!$active || $active['type']!==$expected['type'] || $active['last']!==$expected['last'] ||
                $active['date']!==$expected['date']) throw new Failure('DEBIT_EXPIRED',409);
            try { $this->bank->deactivate($this->cpe); }
            catch (Failure $e) { /* A lost response can still correspond to a completed cancellation. */ }
            $rows=$this->bank->lookup($this->cpe);
            if ($this->current($rows)===null && $this->cancelled($rows,$expected)) return ['state'=>'cancelled'];
            return ['state'=>'cancel_unconfirmed'];
        });
    }

    public function run(?string $type=null,#[\SensitiveParameter] ?string $number=null): array {
        return locked($this->file.'.lock',function() use($type,$number) {
            clearstatcache(true,$this->file);
            $saved=is_file($this->file)?json_decode(file_get_contents($this->file),true,8):null;
            if(is_file($this->file) && (!is_array($saved) || ($saved['ida']??null)!==$this->ida ||
                !is_string($saved['fingerprint']??null) || !in_array($saved['state']??null,['pending','registered','rejected'],true)))
                throw new Failure('PRIVATE_STORAGE');
            if(!$this->bank->authorized($this->agreement)) throw new Failure('DEBIT_CONFIGURATION');
            $rows=$this->bank->lookup($this->cpe);
            $match=$this->current($rows);
            if ($saved!==null && $saved['state']==='registered' && $this->cancelled($rows,$saved)) $saved=null;
            if($match!==null) return $this->verified($match,$saved);
            if($saved!==null) return ['state'=>$saved['state']==='registered'?'review':$saved['state']];
            if($this->alreadyPreferred) return ['state'=>'review'];
            if($type===null) return ['state'=>$this->canEnroll?'none':'readonly'];
            if(!$this->canEnroll || !in_array($type,['VS','MC','DD'],true) || $number===null) throw new Failure('FORBIDDEN',403);
            $record=['ida'=>$this->ida,'environment'=>$this->environment,'type'=>$type,'state'=>'pending',
                'consent'=>'debit-v1','requestedAt'=>gmdate('c'),'last'=>substr($number,-4),
                'fingerprint'=>$this->fingerprint($type,$number)];
            $this->save($record);
            try {
                $response=$this->bank->enroll($this->cpe,$type,$number);
            } catch(\Throwable $e) {
                if($e instanceof Failure && $e->kind==='DEBIT_REJECTED') {
                    $record['state']='rejected';
                    $this->save($record);
                }
                if ($e instanceof Failure && $e->kind==='DEBIT_FORMAT') {
                    try {
                        $active=$this->current($this->bank->lookup($this->cpe));
                        if ($active!==null) return $this->verified($active,$record);
                    } catch (\Throwable) { /* Keep pending until a read succeeds. */ }
                }
                return ['state'=>$record['state']];
            }
            try {
                $posted=$this->current([$response]);
                if(!$posted || !hash_equals($record['fingerprint'],$posted['fingerprint'])) return ['state'=>'pending'];
                $record['date']=$posted['date'];
                $record['acceptedAt']=gmdate('c');
                $this->save($record);
                $found=$this->current($this->bank->lookup($this->cpe));
                if (!empty($found['masked'])) return $this->verified($found,$record);
                if($found && hash_equals($posted['fingerprint'],$found['fingerprint']) && self::sameInstant($posted['date'],$found['date'])) return $this->verified($found,$record);
            } catch(\Throwable) { /* A later read can reconcile a lost response. Never replay. */ }
            return ['state'=>'pending'];
        });
    }
}

// Called only after session, service revision, access and CSRF checks. The lab substitutes
// a provider fixture on the server. The client cannot specify an ID, CPE or provider.
function debitAction(string $route,#[\SensitiveParameter] array $body,DebitEnrollment $flow,
    string $scope,array $issuers,#[\SensitiveParameter] ?array $fixture=null,bool $verifyAtBank=false): array {
    if($route==='debit-info' && $body===[]) {
        unset($_SESSION['debit_challenge']);
        $result=$flow->run();
        if($result['state']==='none') {
            $token=bin2hex(random_bytes(32));
            $_SESSION['debit_challenge']=['scope'=>$scope,'nonce'=>$token,'until'=>time()+300];
            $result['nonce']=$token;
        }
        return $result;
    }
    if($route==='debit-issuer' && $fixture===null && array_keys($body)===['prefix'] && is_string($body['prefix'])) {
        return ['type'=>debitIssuer($body['prefix'],$issuers,$verifyAtBank)];
    }
    $expected=$fixture===null?['method','number','nonce','consent']:['nonce','consent'];
    if($route!=='debit-enroll' || count($body)!==count($expected) || array_diff(array_keys($body),$expected) ||
        ($body['consent']??false)!==true || !is_string($body['nonce']??null)) throw new Failure('BAD_REQUEST',400);
    $challenge=$_SESSION['debit_challenge']??[];
    unset($_SESSION['debit_challenge']);
    if(($challenge['until']??0)<time() || ($challenge['scope']??null)!==$scope ||
        !hash_equals($challenge['nonce'],$body['nonce'])) throw new Failure('DEBIT_EXPIRED',409);
    $data=$fixture??$body;
    if(!is_string($data['method']??null) || !is_string($data['number']??null)) throw new Failure('BAD_REQUEST',400);
    $type=debitInstrument($data['method'],$data['number'],$issuers,$verifyAtBank);
    if($fixture!==null && $type!==$fixture['type']) throw new Failure('DEBIT_CONFIGURATION');
    return $flow->run($type,$data['number']);
}
