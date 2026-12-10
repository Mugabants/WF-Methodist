<?php
declare(strict_types=1);

namespace App\Core;

final class Log
{
    public static function write(string $channel, string $msg): void
    {
        // On Vercel (or LOG_DRIVER=stderr) the disk is not kept, so log lines go to the function logs instead.
        if (Config::get('LOG_DRIVER') === 'stderr' || (Config::get('VERCEL') && Config::get('LOG_DRIVER') !== 'file')) {
            @file_put_contents('php://stderr', "[$channel] " . str_replace(["\r", "\n"], ' ', $msg) . PHP_EOL);
            return;
        }
        $dir = Config::get('APP_LOG_DIR', APP_ROOT . '/storage/logs');
        if (!is_dir($dir)) {
            @mkdir($dir, 0750, true);
        }
        @file_put_contents("$dir/$channel.log", '[' . date('c') . '] ' . $msg . PHP_EOL, FILE_APPEND | LOCK_EX);
    }
}

final class Audit
{
    public static ?string $ip = null;
    public static ?string $agent = null;

    public static function log(?array $user, string $action, string $entityType, ?int $entityId, mixed $before = null, mixed $after = null): void
    {
        Db::insert('audit_logs', [
            'actor_id' => $user['id'] ?? null,
            'action' => $action,
            'entity_type' => $entityType,
            'entity_id' => $entityId,
            'before_json' => $before === null ? null : json_encode($before, JSON_UNESCAPED_UNICODE),
            'after_json' => $after === null ? null : json_encode($after, JSON_UNESCAPED_UNICODE),
            'ip' => self::$ip,
            'user_agent' => self::$agent ? substr(self::$agent, 0, 250) : null,
            'created_at' => Db::now(),
        ]);
    }
}

final class RateLimiter
{
    public static function hit(string $bucket, int $max, int $windowSeconds): void
    {
        $now = time();
        Db::tx(function () use ($bucket, $max, $windowSeconds, $now) {
            $row = Db::one('SELECT window_start, hits FROM rate_limits WHERE bucket = ?', [$bucket]);
            if (!$row || $row['window_start'] + $windowSeconds <= $now) {
                Db::exec('INSERT INTO rate_limits(bucket, window_start, hits) VALUES (?,?,1) ON CONFLICT(bucket) DO UPDATE SET window_start = excluded.window_start, hits = 1', [$bucket, $now]);
                return;
            }
            if ($row['hits'] >= $max) {
                throw new ApiException(429, 'Too many attempts. Please try again later.');
            }
            Db::exec('UPDATE rate_limits SET hits = hits + 1 WHERE bucket = ?', [$bucket]);
        });
    }

    public static function clear(string $bucket): void
    {
        Db::exec('DELETE FROM rate_limits WHERE bucket = ?', [$bucket]);
    }
}

/**
 * Outgoing email. MAIL_DRIVER=log (default) writes to storage/logs/mail.log; MAIL_DRIVER=smtp delivers through
 * an SMTP server (STARTTLS or implicit TLS, AUTH LOGIN). Failures are logged and never shown to the user, so
 * flows such as "forgot password" do not reveal whether an address exists or whether delivery worked.
 */
final class Mailer
{
    public static array $outbox = [];

    public static function send(string $to, string $subject, string $body): bool
    {
        self::$outbox[] = compact('to', 'subject', 'body');
        $driver = Config::get('MAIL_DRIVER', 'log');
        if ($driver !== 'smtp') {
            Log::write('mail', "TO: $to | $subject | " . str_replace("\n", ' ', $body));
            return true;
        }
        try {
            (new SmtpTransport(
                (string) Config::get('MAIL_HOST', 'localhost'),
                (int) Config::get('MAIL_PORT', '587'),
                strtolower((string) Config::get('MAIL_ENCRYPTION', 'tls')),
                Config::get('MAIL_USERNAME'),
                Config::get('MAIL_PASSWORD'),
                (int) Config::get('MAIL_TIMEOUT', '15')
            ))->send((string) Config::get('MAIL_FROM', 'no-reply@localhost'), (string) Config::get('MAIL_FROM_NAME', 'WFMUCW'), $to, $subject, $body);
            Log::write('mail', "SENT via smtp TO: $to | $subject");
            return true;
        } catch (\Throwable $e) {
            Log::write('mail', "FAILED TO: $to | $subject | " . $e->getMessage());
            Log::write('error', 'Mail delivery failed: ' . $e->getMessage());
            return false;
        }
    }
}

/** Minimal SMTP client (RFC 5321) with no dependencies. */
final class SmtpTransport
{
    /** @var resource|null */
    private $sock = null;

    public function __construct(
        private string $host,
        private int $port,
        private string $encryption, // tls (STARTTLS), ssl (implicit TLS) or none
        private ?string $user,
        private ?string $pass,
        private int $timeout = 15
    ) {
    }

    public function send(string $from, string $fromName, string $to, string $subject, string $body): void
    {
        foreach ([$from, $to] as $addr) {
            if (!filter_var($addr, FILTER_VALIDATE_EMAIL)) {
                throw new \RuntimeException("Invalid address: $addr");
            }
        }
        $remote = ($this->encryption === 'ssl' ? 'tls://' : 'tcp://') . $this->host . ':' . $this->port;
        $ctx = stream_context_create(['ssl' => ['verify_peer' => true, 'verify_peer_name' => true, 'peer_name' => $this->host]]);
        $sock = @stream_socket_client($remote, $errno, $errstr, $this->timeout, STREAM_CLIENT_CONNECT, $ctx);
        if (!$sock) {
            throw new \RuntimeException("Cannot connect to $remote: $errstr ($errno)");
        }
        $this->sock = $sock;
        stream_set_timeout($sock, $this->timeout);
        try {
            $this->expect(220);
            $ehlo = $this->ehlo();
            if ($this->encryption === 'tls') {
                if (!str_contains($ehlo, 'STARTTLS')) {
                    throw new \RuntimeException('Server does not offer STARTTLS.');
                }
                $this->cmd('STARTTLS', 220);
                if (!stream_socket_enable_crypto($sock, true, STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT | STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT)) {
                    throw new \RuntimeException('TLS negotiation failed.');
                }
                $ehlo = $this->ehlo();
            }
            if ($this->user !== null && $this->user !== '') {
                $this->cmd('AUTH LOGIN', 334);
                $this->cmd(base64_encode($this->user), 334);
                $this->cmd(base64_encode((string) $this->pass), 235);
            }
            $this->cmd("MAIL FROM:<$from>", 250);
            $this->cmd("RCPT TO:<$to>", [250, 251]);
            $this->cmd('DATA', 354);
            fwrite($sock, self::message($from, $fromName, $to, $subject, $body) . "\r\n.\r\n");
            $this->expect(250);
            $this->cmd('QUIT', 221);
        } finally {
            fclose($sock);
            $this->sock = null;
        }
    }

    public static function message(string $from, string $fromName, string $to, string $subject, string $body): string
    {
        $enc = fn(string $s) => preg_match('/[^\x20-\x7E]/', $s) ? '=?UTF-8?B?' . base64_encode($s) . '?=' : $s;
        $domain = substr(strrchr($from, '@') ?: '@localhost', 1);
        $headers = [
            'Date: ' . date('r'),
            'From: ' . $enc(str_replace(['"', "\r", "\n"], '', $fromName)) . " <$from>",
            "To: <$to>",
            'Subject: ' . $enc(str_replace(["\r", "\n"], ' ', $subject)),
            'Message-ID: <' . bin2hex(random_bytes(12)) . "@$domain>",
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset=UTF-8',
            'Content-Transfer-Encoding: base64',
        ];
        // base64 body lines never start with ".", so no dot-stuffing is needed.
        return implode("\r\n", $headers) . "\r\n\r\n" . rtrim(chunk_split(base64_encode(str_replace(["\r\n", "\r"], "\n", $body)), 76, "\r\n"));
    }

    private function ehlo(): string
    {
        $name = preg_replace('/[^A-Za-z0-9.-]/', '', (string) (gethostname() ?: 'localhost')) ?: 'localhost';
        return $this->cmd("EHLO $name", 250);
    }

    private function cmd(string $line, int|array $code): string
    {
        fwrite($this->sock, $line . "\r\n");
        return $this->expect($code);
    }

    private function expect(int|array $codes): string
    {
        $all = '';
        while (($line = fgets($this->sock, 1024)) !== false) {
            $all .= $line;
            if (strlen($line) < 4 || $line[3] === ' ') {
                break;
            }
        }
        $got = (int) substr($all, 0, 3);
        if (!in_array($got, (array) $codes, true)) {
            throw new \RuntimeException('SMTP error: ' . ($all === '' ? 'connection closed' : trim($all)));
        }
        return $all;
    }
}

/** Push provider. Only the logging driver is implemented; nothing is sent to real devices. */
final class Push
{
    public static function send(array $userIds, string $title, string $body, array $data = []): int
    {
        if (!$userIds) {
            return 0;
        }
        $in = implode(',', array_fill(0, count($userIds), '?'));
        $tokens = Db::all("SELECT token FROM device_tokens WHERE user_id IN ($in)", $userIds);
        $driver = Config::get('PUSH_DRIVER', 'log');
        if ($driver !== 'log') {
            Log::write('push', "Driver '$driver' is not implemented; falling back to log driver.");
        }
        Log::write('push', sprintf('PUSH users=%d devices=%d title=%s', count($userIds), count($tokens), $title));
        return count($tokens);
    }
}
