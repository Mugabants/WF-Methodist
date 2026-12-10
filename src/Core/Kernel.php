<?php
declare(strict_types=1);

namespace App\Core;

use App\Services\Auth;

final class Router
{
    private array $routes = [];

    public function add(string $method, string $pattern, array $handler, array $opts = []): void
    {
        $re = '#^' . preg_replace('#\{(\w+)\}#', '(?P<$1>[^/]+)', $pattern) . '$#';
        $this->routes[] = [$method, $re, $handler, $opts];
    }

    public function dispatch(Request $r): Response
    {
        $allowed = [];
        foreach ($this->routes as [$method, $re, $handler, $opts]) {
            if (!preg_match($re, $r->path, $m)) {
                continue;
            }
            if ($method !== $r->method) {
                $allowed[] = $method;
                continue;
            }
            $r->params = array_filter($m, 'is_string', ARRAY_FILTER_USE_KEY);
            if (isset($opts['limit'])) {
                [$name, $max, $window] = $opts['limit'];
                RateLimiter::hit("$name:" . $r->ip, $max, $window);
            }
            if (empty($opts['public'])) {
                $token = $r->bearer();
                $user = $token ? Auth::authenticate($token) : null;
                if (!$user) {
                    throw new ApiException(401, 'Authentication required.');
                }
                $r->user = $user;
                if (isset($opts['perm'])) {
                    Policy::require($user, $opts['perm']);
                }
                if ($user['must_change_password'] && !str_starts_with($r->path, '/me')) {
                    throw new ApiException(403, 'You must change your password before continuing.');
                }
            }
            [$class, $fn] = $handler;
            $res = (new $class())->$fn($r);
            return $res instanceof Response ? $res : Response::json(['data' => $res]);
        }
        if ($allowed) {
            throw new ApiException(405, 'Method not allowed.');
        }
        throw new ApiException(404, 'Not found.');
    }
}

final class Kernel
{
    public static function router(): Router
    {
        static $router = null;
        if ($router === null) {
            $router = new Router();
            (require APP_ROOT . '/src/routes.php')($router);
        }
        return $router;
    }

    public static function handle(Request $r): Response
    {
        Policy::flush();
        Audit::$ip = $r->ip;
        Audit::$agent = $r->headers['user-agent'] ?? null;
        try {
            $prefix = '/api/v1';
            if (!str_starts_with($r->path, $prefix . '/') && $r->path !== $prefix) {
                throw new ApiException(404, 'Not found.');
            }
            $r->path = rtrim(substr($r->path, strlen($prefix)), '/') ?: '/';
            RateLimiter::hit('global:' . $r->ip, (int) Config::get('RATE_LIMIT_PER_MIN', '600'), 60);
            \App\Services\Announcements::publishDue();
            $res = self::router()->dispatch($r);
        } catch (ApiException $e) {
            $res = Response::json(['error' => ['message' => $e->getMessage(), 'errors' => (object) $e->errors]], $e->status);
        } catch (\PDOException $e) {
            Log::write('error', 'DB: ' . $e->getMessage());
            $integrity = str_contains($e->getMessage(), 'constraint') || str_contains($e->getMessage(), 'immutable') || str_contains($e->getMessage(), 'cannot be');
            $res = Response::json(['error' => ['message' => $integrity ? 'The request conflicts with existing data or data rules.' : 'Server error.', 'errors' => (object) []]], $integrity ? 409 : 500);
        } catch (\Throwable $e) {
            Log::write('error', get_class($e) . ': ' . $e->getMessage() . ' @ ' . $e->getFile() . ':' . $e->getLine());
            $res = Response::json(['error' => ['message' => 'Server error.', 'errors' => (object) []]], 500);
        }
        $res->headers += self::securityHeaders();
        return $res;
    }

    public static function securityHeaders(): array
    {
        return [
            'X-Content-Type-Options' => 'nosniff',
            'X-Frame-Options' => 'DENY',
            'Referrer-Policy' => 'same-origin',
            'Permissions-Policy' => 'camera=(), microphone=(), geolocation=()',
            'Cache-Control' => 'no-store',
        ];
    }
}
