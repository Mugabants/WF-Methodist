<?php
declare(strict_types=1);

namespace App\Core;

final class ApiException extends \RuntimeException
{
    public function __construct(public readonly int $status, string $message, public readonly array $errors = [])
    {
        parent::__construct($message);
    }
}

final class Request
{
    public array $query = [];
    public array $body = [];
    public array $files = [];
    public array $headers = [];
    public array $params = [];
    public string $method = 'GET';
    public string $path = '/';
    public string $ip = '127.0.0.1';
    public ?array $user = null;

    public static function fromGlobals(): self
    {
        $r = new self();
        $r->method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
        $uri = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
        $r->path = rawurldecode($uri);
        $r->query = $_GET;
        foreach ($_SERVER as $k => $v) {
            if (str_starts_with($k, 'HTTP_')) {
                $r->headers[strtolower(str_replace('_', '-', substr($k, 5)))] = (string) $v;
            }
        }
        if (isset($_SERVER['CONTENT_TYPE'])) {
            $r->headers['content-type'] = $_SERVER['CONTENT_TYPE'];
        }
        $raw = file_get_contents('php://input') ?: '';
        if (str_contains($r->headers['content-type'] ?? '', 'application/json')) {
            $data = json_decode($raw, true);
            if ($raw !== '' && !is_array($data)) {
                throw new ApiException(400, 'Malformed JSON body');
            }
            $r->body = is_array($data) ? $data : [];
        } else {
            $r->body = $_POST;
        }
        $r->files = $_FILES;
        $r->ip = $_SERVER['REMOTE_ADDR'] ?? '0.0.0.0';
        if (Config::get('TRUSTED_PROXY') === '1' && !empty($_SERVER['HTTP_X_FORWARDED_FOR'])) {
            $r->ip = trim(explode(',', $_SERVER['HTTP_X_FORWARDED_FOR'])[0]);
        }
        return $r;
    }

    public static function make(string $method, string $path, array $body = [], array $headers = [], array $query = [], array $files = []): self
    {
        $r = new self();
        $r->method = strtoupper($method);
        $r->path = $path;
        $r->body = $body;
        $r->query = $query;
        $r->files = $files;
        foreach ($headers as $k => $v) {
            $r->headers[strtolower($k)] = $v;
        }
        return $r;
    }

    public function bearer(): ?string
    {
        $h = $this->headers['authorization'] ?? '';
        return preg_match('/^Bearer\s+([A-Za-z0-9]{20,128})$/', $h, $m) ? $m[1] : null;
    }

    public function input(string $key, mixed $default = null): mixed
    {
        return $this->body[$key] ?? $default;
    }

    public function q(string $key, mixed $default = null): mixed
    {
        $v = $this->query[$key] ?? $default;
        return is_string($v) ? trim($v) : $v;
    }

    public function page(): array
    {
        return [(int) ($this->query['page'] ?? 1), (int) ($this->query['per_page'] ?? 25)];
    }
}

final class Response
{
    public function __construct(
        public int $status = 200,
        public array $headers = [],
        public string $body = '',
        public ?string $file = null
    ) {
    }

    public static function json(mixed $data, int $status = 200): self
    {
        return new self($status, ['Content-Type' => 'application/json; charset=utf-8'],
            json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE));
    }

    public static function raw(string $body, string $mime, string $filename, int $status = 200): self
    {
        return new self($status, [
            'Content-Type' => $mime,
            'Content-Disposition' => 'attachment; filename="' . self::safeName($filename) . '"',
            'Cache-Control' => 'private, no-store',
        ], $body);
    }

    public static function file(string $path, string $mime, string $filename, bool $inline = false): self
    {
        return new self(200, [
            'Content-Type' => $mime,
            'Content-Disposition' => ($inline ? 'inline' : 'attachment') . '; filename="' . self::safeName($filename) . '"',
            'Cache-Control' => 'private, no-store',
        ], '', $path);
    }

    public static function safeName(string $n): string
    {
        $n = preg_replace('/[^A-Za-z0-9._ -]/', '_', basename($n)) ?: 'file';
        return substr($n, 0, 120);
    }

    public function send(): void
    {
        http_response_code($this->status);
        foreach ($this->headers as $k => $v) {
            header("$k: $v");
        }
        if ($this->file !== null) {
            header('Content-Length: ' . filesize($this->file));
            readfile($this->file);
        } else {
            echo $this->body;
        }
    }
}
