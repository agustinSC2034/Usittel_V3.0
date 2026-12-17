<?php
declare(strict_types=1);
namespace MiUsittel;

// This queue records requests for contact only. Never collect bank details here.
function debitEnabled(array $config): bool {
    return ($config['mode']??null)==='phantom' && ($config['debit_requests']??null)===true && (bool)getenv('MI_USITTEL_RUNTIME');
}

function debitRequest(string $dir, int $ida, ?array $body): array {
    if($ida<=0) throw new Failure('BAD_REQUEST',400);
    if($body!==null && (count($body)!==2 || !in_array($body['method']??null,['card','account'],true) || ($body['consent']??null)!==true))
        throw new Failure('BAD_REQUEST',400);
    $file=$dir.'/debit-'.$ida.'.json';
    return locked($file.'.lock',static function() use($file,$ida,$body) {
        clearstatcache(true,$file);
        if(is_file($file)) {
            $record=json_decode(file_get_contents($file),true,8,JSON_THROW_ON_ERROR);
            if(($record['ida']??null)!==$ida || ($record['state']??null)!=='requested') throw new Failure('PRIVATE_STORAGE');
            return ['state'=>'requested'];
        }
        if($body===null) return ['state'=>'none'];
        $payload=json_encode(['ida'=>$ida,'state'=>'requested','method'=>$body['method'],
            'consent'=>'contact-v1','created_at'=>gmdate('c')],JSON_THROW_ON_ERROR);
        $tmp=$file.'.'.bin2hex(random_bytes(12));
        try {
            if(file_put_contents($tmp,$payload)!==strlen($payload) || !chmod($tmp,0600) || !rename($tmp,$file))
                throw new Failure('PRIVATE_STORAGE');
        } finally {
            if(is_file($tmp)) unlink($tmp);
        }
        return ['state'=>'requested'];
    });
}
