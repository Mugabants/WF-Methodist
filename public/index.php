<?php
declare(strict_types=1);

// Front controller. Serves /api/v1 via the router; static files are served by the web server
// (or by this script when run with `php -S`).
require __DIR__ . '/../src/bootstrap.php';

use App\Core\{Kernel, Request, Response};

$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';

if (!str_starts_with($path, '/api/')) {
    $headers = [
        'Content-Security-Policy' => "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
        'X-Content-Type-Options' => 'nosniff',
        'X-Frame-Options' => 'DENY',
        'Referrer-Policy' => 'same-origin',
    ];
    foreach ($headers as $k => $v) {
        header("$k: $v");
    }
    if ($path === '/' || $path === '') {
        header('Location: /app/');
        exit;
    }
    $real = realpath(__DIR__ . $path);
    if ($real && str_starts_with($real, realpath(__DIR__) . DIRECTORY_SEPARATOR) && is_file($real) && !str_ends_with($real, '.php')) {
        $types = ['css' => 'text/css', 'js' => 'application/javascript', 'svg' => 'image/svg+xml', 'png' => 'image/png', 'json' => 'application/json', 'webmanifest' => 'application/manifest+json', 'ico' => 'image/x-icon', 'html' => 'text/html; charset=utf-8'];
        header('Content-Type: ' . ($types[pathinfo($real, PATHINFO_EXTENSION)] ?? 'application/octet-stream'));
        readfile($real);
        exit;
    }
    if (is_dir(__DIR__ . $path) && is_file(rtrim(__DIR__ . $path, '/') . '/index.html')) {
        header('Content-Type: text/html; charset=utf-8');
        readfile(rtrim(__DIR__ . $path, '/') . '/index.html');
        exit;
    }
    http_response_code(404);
    echo 'Not found';
    exit;
}

try {
    $request = Request::fromGlobals();
    Kernel::handle($request)->send();
} catch (\Throwable $e) {
    http_response_code(400);
    header('Content-Type: application/json');
    echo json_encode(['error' => ['message' => $e instanceof \App\Core\ApiException ? $e->getMessage() : 'Bad request', 'errors' => (object) []]]);
}
