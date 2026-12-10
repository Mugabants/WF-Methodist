<?php
declare(strict_types=1);

// Used by tests/run.php when TEST_WORKER_URL is set: runs the same checks against the Cloudflare Worker
// (worker/, started with `npx wrangler dev --var APP_ENV:testing`) instead of the PHP app in-process.
// The classes below stand in for the PHP ones the tests call directly and forward to the Worker's
// test-only endpoints (/api/v1/__test/*, which exist only when APP_ENV=testing).

namespace App\Core {
    date_default_timezone_set('Africa/Harare'); // the Worker's APP_TIMEZONE
    function workerPost(string $name, array $body = []): array
    {
        $ch = curl_init(rtrim((string) getenv('TEST_WORKER_URL'), '/') . '/api/v1/__test/' . $name);
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => json_encode($body),
            CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 60,
        ]);
        $raw = curl_exec($ch);
        $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $j = json_decode((string) $raw, true);
        if ($name === 'sql' && $status === 500 && is_array($j)) {
            throw new \PDOException((string) ($j['error'] ?? 'SQL error'));   // e.g. a trigger blocking an edit
        }
        if ($status !== 200 || !is_array($j)) {
            throw new \RuntimeException("Worker test hook $name failed ($status): $raw");
        }
        return $j;
    }

    final class Db
    {
        public static function all(string $sql, array $p = []): array { return workerPost('sql', ['mode' => 'all', 'sql' => $sql, 'params' => array_values($p)])['result'] ?? []; }
        public static function one(string $sql, array $p = []): ?array { return workerPost('sql', ['mode' => 'one', 'sql' => $sql, 'params' => array_values($p)])['result']; }
        public static function val(string $sql, array $p = []): mixed { return workerPost('sql', ['mode' => 'val', 'sql' => $sql, 'params' => array_values($p)])['result']; }
        public static function exec(string $sql, array $p = []): int { return (int) workerPost('sql', ['mode' => 'exec', 'sql' => $sql, 'params' => array_values($p)])['result']; }
        public static function insert(string $table, array $data): int { return (int) workerPost('sql', ['mode' => 'insert', 'table' => $table, 'data' => $data])['result']; }
        public static function now(): string { return date('Y-m-d H:i:s'); }
    }

    final class Mailer
    {
        /** Refreshed from the Worker after every api() call. */
        public static array $outbox = [];
        public static function refresh(): void { self::$outbox = workerPost('outbox')['result']; }
        public static function send(string $to, string $subject, string $body): bool
        {
            return (bool) workerPost('call', ['fn' => 'mail', 'to' => $to, 'subject' => $subject, 'body' => $body])['result'];
        }
    }

    final class SmtpTransport
    {
        public static function message(string $from, string $fromName, string $to, string $subject, string $body): string
        {
            return (string) workerPost('call', ['fn' => 'smtpMessage', 'from' => $from, 'fromName' => $fromName, 'to' => $to, 'subject' => $subject, 'body' => $body])['result'];
        }
    }

    final class Policy
    {
        public static function can(array $user, string $perm): bool { return (bool) workerPost('call', ['fn' => 'can', 'user' => $user, 'perm' => $perm])['result']; }
    }
}

namespace App\Services {
    final class Files
    {
        public static function stripImageMetadata(string $bytes, string $type): ?string
        {
            $r = \App\Core\workerPost('call', ['fn' => 'strip', 'data' => base64_encode($bytes), 'type' => $type])['result'];
            return $r === null ? null : base64_decode($r);
        }
    }
}

namespace App\Controllers {
    final class EventController
    {
        public static function sendReminders(): int { return (int) \App\Core\workerPost('call', ['fn' => 'sendReminders'])['result']; }
    }
}

namespace {
    // Everything else (Setup::roles, Exporter::zip, ...) comes from the real PHP sources.
    spl_autoload_register(function (string $class): void {
        if (str_starts_with($class, 'App\\')) {
            $file = __DIR__ . '/../src/' . str_replace('\\', '/', substr($class, 4)) . '.php';
            if (is_file($file)) {
                require $file;
            }
        }
    });

    final class WorkerResponse
    {
        public function __construct(public int $status, public string $body, public array $headers, public ?string $file) {}
    }

    function workerApi(string $method, string $path, array $body, ?string $token, array $query, array $files, string $ip): array
    {
        global $tmp;
        $url = rtrim((string) getenv('TEST_WORKER_URL'), '/') . '/api/v1' . $path . ($query ? '?' . http_build_query($query) : '');
        $headers = ['X-Test-IP: ' . $ip];
        if ($token) {
            $headers[] = "Authorization: Bearer $token";
        }
        $ch = curl_init($url);
        $opts = [CURLOPT_CUSTOMREQUEST => $method, CURLOPT_RETURNTRANSFER => true, CURLOPT_HEADER => true, CURLOPT_TIMEOUT => 60];
        if ($files) {
            // multipart: flatten nested fields PHP-style (targets[0]=..) and attach files
            $fields = [];
            $flat = function (array $a, string $prefix) use (&$flat, &$fields) {
                foreach ($a as $k => $v) {
                    $key = $prefix === '' ? (string) $k : "{$prefix}[$k]";
                    is_array($v) ? $flat($v, $key) : $fields[$key] = is_bool($v) ? ($v ? '1' : '0') : (string) $v;
                }
            };
            $flat($body, '');
            foreach ($files as $name => $f) {
                $fields[$name] = new CURLFile($f['tmp_name'], 'application/octet-stream', $f['name']);
            }
            $opts[CURLOPT_POSTFIELDS] = $fields;
        } elseif ($method !== 'GET') {
            $headers[] = 'Content-Type: application/json';
            $opts[CURLOPT_POSTFIELDS] = $body === [] ? '{}' : json_encode($body);
        }
        $opts[CURLOPT_HTTPHEADER] = $headers;
        curl_setopt_array($ch, $opts);
        $raw = (string) curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $hsize = (int) curl_getinfo($ch, CURLINFO_HEADER_SIZE);
        $h = [];
        foreach (explode("\r\n", substr($raw, 0, $hsize)) as $line) {
            if (str_contains($line, ':')) {
                [$k, $v] = explode(':', $line, 2);
                $h[implode('-', array_map('ucfirst', explode('-', strtolower(trim($k)))))] = trim($v);
            }
        }
        $resBody = substr($raw, $hsize);
        $file = null;
        if (!str_contains($h['Content-Type'] ?? '', 'application/json')) {
            $file = "$tmp/dl-" . bin2hex(random_bytes(4));
            file_put_contents($file, $resBody);
        }
        \App\Core\Mailer::refresh();
        return [$status, json_decode($resBody, true) ?? [], new WorkerResponse($status, $resBody, $h, $file)];
    }
}
