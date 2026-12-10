<?php
declare(strict_types=1);

define('APP_ROOT', dirname(__DIR__));

spl_autoload_register(function (string $class): void {
    if (str_starts_with($class, 'App\\')) {
        $file = APP_ROOT . '/src/' . str_replace('\\', '/', substr($class, 4)) . '.php';
        if (is_file($file)) {
            require $file;
        }
    }
});

require __DIR__ . '/Core/Http.php';    // Request, Response, ApiException
require __DIR__ . '/Core/Support.php'; // Log, Audit, RateLimiter, Mailer, Push

App\Core\Config::load(APP_ROOT . '/.env');
date_default_timezone_set(App\Core\Config::get('APP_TIMEZONE', 'Africa/Harare'));
