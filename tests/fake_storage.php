<?php
// Minimal stand-in for Supabase Storage's object API, for tests only. Run with:
//   FAKE_STORAGE_DIR=<dir> FAKE_STORAGE_KEY=<key> php -S 127.0.0.1:<port> tests/fake_storage.php
$dir = getenv('FAKE_STORAGE_DIR');
$key = getenv('FAKE_STORAGE_KEY');
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
if (!preg_match('#^/storage/v1/object/([^/]+)/([A-Za-z0-9._-]+)$#', $path, $m)) {
    http_response_code(404);
    echo '{"error":"not found"}';
    return true;
}
if (($_SERVER['HTTP_AUTHORIZATION'] ?? '') !== "Bearer $key" || ($_SERVER['HTTP_APIKEY'] ?? '') !== $key) {
    http_response_code(403);
    echo '{"error":"Unauthorized"}';
    return true;
}
$file = "$dir/$m[1]__$m[2]";
switch ($_SERVER['REQUEST_METHOD']) {
    case 'POST':
        if (is_file($file)) {
            http_response_code(409);
            echo '{"error":"Duplicate"}';
            break;
        }
        file_put_contents($file, file_get_contents('php://input'));
        file_put_contents("$file.type", $_SERVER['CONTENT_TYPE'] ?? '');
        echo json_encode(['Key' => "$m[1]/$m[2]"]);
        break;
    case 'GET':
        if (!is_file($file)) {
            http_response_code(404);
            echo '{"error":"not_found"}';
            break;
        }
        header('Content-Type: ' . file_get_contents("$file.type"));
        readfile($file);
        break;
    case 'DELETE':
        @unlink($file);
        @unlink("$file.type");
        echo '{"message":"deleted"}';
        break;
    default:
        http_response_code(405);
}
return true;
