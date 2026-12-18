<?php
declare(strict_types=1);
namespace MiUsittel;

// Raw responses may contain payment instruments. Keep them inside the debit service.
interface DebitBank {
    public function authorized(string $agreement): bool;
    public function lookup(string $cpe): array;
    public function enroll(string $cpe, string $type, #[\SensitiveParameter] string $number): array;
}

interface DebitCancellation {
    public function deactivate(string $cpe): void;
}

final class DebitSiroHttp implements DebitBank, DebitCancellation {
    private const HOSTS = [
        'homologacion'=>['https://apisesionh.bancoroela.com.ar/auth/Sesion', 'https://apisiroh.bancoroela.com.ar/siro/'],
        'produccion'=>['https://apisesion.bancoroela.com.ar/auth/Sesion', 'https://apisiro.bancoroela.com.ar/siro/'],
    ];
    private ?string $token = null;
    private ?bool $permitted = null;

    public function __construct(#[\SensitiveParameter] private readonly array $settings) {
        foreach (['environment','user','password','agreement','admin'] as $key) {
            if (!is_string($settings[$key] ?? null) || trim($settings[$key]) === '') throw new Failure('DEBIT_CONFIGURATION');
        }
        $ca = $settings['ca_file'] ?? null;
        if (!isset(self::HOSTS[$settings['environment']])
            || !preg_match('/^[0-9]{10}$/D', $settings['agreement'])
            || !preg_match('/^[0-9]{11}$/D', $settings['admin'])
            || ($ca !== null && (!is_string($ca) || $ca === '' || str_contains($ca, "\0")))) {
            throw new Failure('DEBIT_CONFIGURATION');
        }
    }

    public function authorized(string $agreement): bool {
        if ($agreement !== $this->settings['agreement']) return false;
        if ($this->permitted !== null) return $this->permitted;
        $contracts = $this->request('Convenios');
        if (!is_array($contracts)) throw new Failure('DEBIT_FORMAT');
        $found = false;
        foreach ($contracts as $contract) {
            $admin = $contract->cuit_administrador ?? null;
            $company = $contract->nro_empresa ?? null;
            if ((!is_string($admin) && !is_int($admin)) || (!is_string($company) && !is_int($company))) {
                throw new Failure('DEBIT_FORMAT');
            }
            if ((string)$admin === $this->settings['admin'] && (string)$company === $agreement) $found = true;
        }
        return $this->permitted = $found;
    }

    private function checkScope(string $cpe): void {
        if (!preg_match('/^[0-9]{19}$/D', $cpe) || !$this->authorized(substr($cpe, -10))) {
            throw new Failure('DEBIT_SCOPE');
        }
    }

    // A null result is reserved for HTTP 404 with a zero-byte body on this exact route.
    private function exact(string $cpe): ?array {
        $rows = $this->request('Adhesiones/'.$cpe, null, true);
        if ($rows === null) return null;
        if (!is_array($rows)) throw new Failure('DEBIT_FORMAT');
        $result = [];
        foreach ($rows as $row) {
            if (($row->numeroClienteEmpresa ?? null) !== $cpe) throw new Failure('DEBIT_FORMAT');
            $result[] = (array)$row;
        }
        return $result;
    }

    public function lookup(string $cpe): array {
        $this->checkScope($cpe);
        $rows = $this->exact($cpe);
        if ($rows !== null) return $rows;

        // Vigentes is paginated inconsistently. Never infer absence from the list.
        $page = $this->request('Adhesiones/Vigentes?'.http_build_query([
            'cuit_admin'=>$this->settings['admin'], 'nro_empresa'=>$this->settings['agreement'], 'nro_pag'=>1,
        ]));
        if (!is_array($page->datos ?? null) || !$page->datos) throw new Failure('DEBIT_INCONCLUSIVE');
        $control = null;
        foreach ($page->datos as $item) {
            $id = $item->numeroClienteEmpresa ?? null;
            // Legacy rows are not proof of absence. Reject any representation of
            // the target and select only a canonical control in this agreement.
            if (!is_string($id) && !is_int($id)) throw new Failure('DEBIT_INCONCLUSIVE');
            $digits = preg_replace('/\D/', '', (string)$id);
            if ($digits==='' || ltrim($digits,'0') === ltrim($cpe,'0')) throw new Failure('DEBIT_INCONCLUSIVE');
            if (is_string($id) && preg_match('/^[0-9]{19}$/D', $id)
                && str_ends_with($id, $this->settings['agreement'])) $control ??= $id;
        }
        if ($control === null) throw new Failure('DEBIT_INCONCLUSIVE');
        $positive = false;
        foreach ($this->exact($control) ?? [] as $row) {
            if (is_string($row['fechaAlta'] ?? null) && trim($row['fechaAlta']) !== ''
                && array_key_exists('fechaBaja', $row) && $row['fechaBaja'] === null) $positive = true;
        }
        if (!$positive || $this->exact($cpe) !== null) throw new Failure('DEBIT_INCONCLUSIVE');
        return [];
    }

    public function enroll(string $cpe, string $type, #[\SensitiveParameter] string $number): array {
        if (($this->settings['allow_enroll'] ?? false) !== true) throw new Failure('DEBIT_DISABLED');
        if (!in_array($type, ['VS','MC','DD'], true)
            || !preg_match($type === 'DD' ? '/^[0-9]{22}$/D' : '/^[0-9]{16}$/D', $number)) {
            throw new Failure('DEBIT_FORMAT');
        }
        $this->checkScope($cpe);
        // The caller reserves the attempt before this single POST and reconciles by lookup.
        $row = $this->request('Adhesiones', [
            'numeroAdhesion'=>$number, 'numeroClienteEmpresa'=>$cpe, 'tipoAdhesion'=>$type,
        ]);
        if (!is_object($row) || ($row->numeroClienteEmpresa ?? null) !== $cpe
            || ($row->tipoAdhesion ?? null) !== $type || ($row->numeroAdhesion ?? null) !== $number) {
            throw new Failure('DEBIT_FORMAT');
        }
        return (array)$row;
    }

    public function deactivate(string $cpe): void {
        if (($this->settings['allow_enroll'] ?? false) !== true) throw new Failure('FORBIDDEN',403);
        $this->checkScope($cpe);
        $this->request('Adhesiones/Desactivar/'.$cpe, ['nro_cpe'=>$cpe]);
    }

    private function sessionToken(): string {
        if ($this->token !== null) return $this->token;
        $session = $this->request(null, ['Usuario'=>$this->settings['user'], 'Password'=>$this->settings['password']]);
        $token = $session->access_token ?? null;
        if (!is_string($token) || !preg_match('/^[A-Za-z0-9._~+\/=\-]{1,8192}$/D', $token)) throw new Failure('DEBIT_SESSION');
        return $this->token = $token;
    }

    // Decode JSON objects separately from arrays. A malformed {} can never become [].
    private function request(?string $path, #[\SensitiveParameter] ?array $body = null, bool $empty404 = false): array|\stdClass|null {
        [$identity, $base] = self::HOSTS[$this->settings['environment']];
        $headers = ['Accept: application/json', 'Content-Type: application/json'];
        if ($path !== null) $headers[] = 'Authorization: Bearer '.$this->sessionToken();
        $response = '';
        $tooLarge = false;
        $ch = null;
        set_error_handler(static function(){ throw new Failure('DEBIT_NETWORK'); });
        try {
            $ch = curl_init($path === null ? $identity : $base.$path);
            if ($ch === false) throw new Failure('DEBIT_NETWORK');
            $options = [
                CURLOPT_FOLLOWLOCATION=>false, CURLOPT_PROTOCOLS=>CURLPROTO_HTTPS,
                CURLOPT_SSL_VERIFYPEER=>true, CURLOPT_SSL_VERIFYHOST=>2,
                CURLOPT_CONNECTTIMEOUT=>5, CURLOPT_TIMEOUT=>25, CURLOPT_VERBOSE=>false,
                CURLOPT_HTTPHEADER=>$headers,
                CURLOPT_WRITEFUNCTION=>static function($handle, #[\SensitiveParameter] string $chunk) use (&$response, &$tooLarge): int {
                    if (strlen($response) + strlen($chunk) >= 2000000) {
                        $tooLarge = true;
                        return 0;
                    }
                    $response .= $chunk;
                    return strlen($chunk);
                },
            ];
            if ($body === null) $options[CURLOPT_HTTPGET] = true;
            else {
                $options[CURLOPT_POST] = true;
                $options[CURLOPT_POSTFIELDS] = json_encode($body, JSON_THROW_ON_ERROR);
            }
            if (isset($this->settings['ca_file'])) $options[CURLOPT_CAINFO] = $this->settings['ca_file'];
            if (!curl_setopt_array($ch, $options)) throw new Failure('DEBIT_NETWORK');
            $ok = curl_exec($ch);
            if ($tooLarge) throw new Failure('DEBIT_FORMAT');
            if ($ok === false) throw new Failure(curl_errno($ch) === CURLE_OPERATION_TIMEDOUT ? 'DEBIT_TIMEOUT' : 'DEBIT_NETWORK');
            $http = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
            if ($empty404 && $http === 404 && $response === '') return null;
            if ($http === 400 && $path === 'Adhesiones' && $body !== null) throw new Failure('DEBIT_REJECTED', 422);
            if ($http === 401 || $http === 403) throw new Failure('DEBIT_SESSION');
            if ($http !== 200) throw new Failure('DEBIT_HTTP');
            if (str_starts_with($response, "\xEF\xBB\xBF")) $response = substr($response, 3);
            $json = json_decode($response, false, 32, JSON_BIGINT_AS_STRING);
            if (!is_array($json) && !is_object($json)) throw new Failure('DEBIT_FORMAT');
            return $json;
        } catch (Failure $e) {
            throw $e;
        } catch (\Throwable) {
            throw new Failure('DEBIT_NETWORK');
        } finally {
            if ($ch instanceof \CurlHandle) curl_close($ch);
            restore_error_handler();
        }
    }
}
