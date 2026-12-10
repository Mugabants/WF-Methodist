<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\{ApiException, Config, Db, Log};

final class Files
{
    public const DOCS = ['pdf', 'png', 'jpg', 'jpeg', 'docx', 'xlsx'];
    public const PROOF = ['pdf', 'png', 'jpg', 'jpeg'];
    public const IMAGES = ['png', 'jpg', 'jpeg'];

    private const MIME = [
        'pdf' => ['application/pdf'],
        'png' => ['image/png'],
        'jpg' => ['image/jpeg'],
        'jpeg' => ['image/jpeg'],
        'docx' => ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/zip', 'application/octet-stream'],
        'xlsx' => ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/zip', 'application/octet-stream'],
    ];

    public static function dir(): string
    {
        $d = Config::get('APP_UPLOAD_DIR', APP_ROOT . '/storage/uploads');
        if (!is_dir($d)) {
            mkdir($d, 0750, true);
        }
        return $d;
    }

    public static function path(array $att): string
    {
        return self::dir() . '/' . basename($att['disk_name']);
    }

    /* ---------------- storage backends ----------------
     * STORAGE_DRIVER=local (default): files live in APP_UPLOAD_DIR.
     * STORAGE_DRIVER=supabase: files live in a private Supabase Storage bucket (SUPABASE_BUCKET, default "uploads"),
     * reached with the service role key. Needed on Vercel, whose disk is not kept between requests.
     */
    public static function driver(): string
    {
        $d = (string) Config::get('STORAGE_DRIVER', '');
        if ($d === '') {
            $d = Config::get('SUPABASE_URL') && Config::get('SUPABASE_SERVICE_ROLE_KEY') ? 'supabase' : 'local';
        }
        return $d === 'supabase' ? 'supabase' : 'local';
    }

    /** Largest upload allowed: the smaller of the feature's own limit and UPLOAD_MAX_MB (Vercel accepts about 4.5 MB per request). */
    public static function limit(int $bytes): int
    {
        $mb = (float) Config::get('UPLOAD_MAX_MB', '0');
        return $mb > 0 ? (int) min($bytes, $mb * 1048576) : $bytes;
    }

    private static function supabase(string $method, string $disk, ?string $body = null, string $mime = 'application/octet-stream'): array
    {
        $base = rtrim((string) Config::get('SUPABASE_URL'), '/');
        $bucket = rawurlencode((string) Config::get('SUPABASE_BUCKET', 'uploads'));
        $ch = curl_init("$base/storage/v1/object/$bucket/" . rawurlencode(basename($disk)));
        $key = (string) Config::get('SUPABASE_SERVICE_ROLE_KEY');
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_TIMEOUT => 30,
            CURLOPT_HTTPHEADER => ["Authorization: Bearer $key", "apikey: $key", "Content-Type: $mime", 'x-upsert: false', 'Cache-Control: no-store'],
        ]);
        if ($body !== null) {
            curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
        }
        $out = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        return [$status, is_string($out) ? $out : ''];
    }

    /** Save the file at $src under $disk. */
    private static function put(string $src, string $disk, string $mime): void
    {
        if (self::driver() === 'supabase') {
            [$status, $out] = self::supabase('POST', $disk, (string) file_get_contents($src), $mime);
            if ($status < 200 || $status >= 300) {
                Log::write('storage', "upload $disk failed: HTTP $status " . substr($out, 0, 200));
                throw new ApiException(502, 'Could not store the file. Please try again.');
            }
            return;
        }
        $dest = self::dir() . '/' . $disk;
        if (!(is_uploaded_file($src) ? move_uploaded_file($src, $dest) : copy($src, $dest))) {
            throw new ApiException(500, 'Could not store the file.');
        }
        chmod($dest, 0640);
    }

    /** A local file holding the attachment's bytes (downloaded to the temp folder for Supabase), or null if missing. */
    public static function localPath(array $att): ?string
    {
        if (self::driver() === 'local') {
            $p = self::path($att);
            return is_file($p) ? $p : null;
        }
        $cache = sys_get_temp_dir() . '/wf-files';
        $p = $cache . '/' . basename($att['disk_name']);
        if (is_file($p)) {
            return $p;
        }
        [$status, $out] = self::supabase('GET', $att['disk_name']);
        if ($status !== 200) {
            return null;
        }
        @mkdir($cache, 0700, true);
        file_put_contents($p, $out);
        return $p;
    }

    public static function delete(array $att): void
    {
        if (self::driver() === 'supabase') {
            self::supabase('DELETE', $att['disk_name']);
            @unlink(sys_get_temp_dir() . '/wf-files/' . basename($att['disk_name']));
            return;
        }
        @unlink(self::path($att));
    }

    /** Pull the single uploaded file for $field out of the request files array. */
    public static function pick(array $files, string $field): array
    {
        $f = $files[$field] ?? null;
        if (!is_array($f) || is_array($f['name'] ?? null)) {
            throw new ApiException(422, 'Validation failed', [$field => ['A file is required.']]);
        }
        return $f;
    }

    private static function validate(array $file, array $exts, int $maxBytes): array
    {
        $maxBytes = self::limit($maxBytes);
        if (($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            throw new ApiException(422, 'Upload failed. Please try again with a smaller file.');
        }
        $tmp = (string) ($file['tmp_name'] ?? '');
        $trusted = is_uploaded_file($tmp) || (Config::isTesting() && is_file($tmp));
        if (!$trusted) {
            throw new ApiException(422, 'Upload failed.');
        }
        $size = (int) filesize($tmp);
        if ($size <= 0 || $size > $maxBytes) {
            throw new ApiException(422, 'File is empty or larger than ' . round($maxBytes / 1048576, 1) . ' MB.');
        }
        $name = (string) ($file['name'] ?? 'file');
        $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
        if (!in_array($ext, $exts, true)) {
            throw new ApiException(422, 'This file type is not allowed. Allowed: ' . implode(', ', $exts) . '.');
        }
        $mime = (new \finfo(FILEINFO_MIME_TYPE))->file($tmp) ?: '';
        if (!in_array($mime, self::MIME[$ext], true)) {
            throw new ApiException(422, 'The file content does not match its extension.');
        }
        if (in_array($ext, self::IMAGES, true) && @getimagesize($tmp) === false) {
            throw new ApiException(422, 'The image file is corrupted.');
        }
        if ($ext === 'pdf' && !str_starts_with((string) file_get_contents($tmp, false, null, 0, 5), '%PDF-')) {
            throw new ApiException(422, 'The PDF file is invalid.');
        }
        if (in_array($ext, ['docx', 'xlsx'], true) && !self::zipHasEntry($tmp, '[Content_Types].xml')) {
            throw new ApiException(422, 'The Office file is invalid.');
        }
        return [$ext, $mime, $size, $name, $tmp];
    }

    /**
     * Does the ZIP archive at $path list an entry called $entry? Reads the central directory directly, so it works
     * without PHP's zip extension (often missing on Windows and on some hosts).
     */
    public static function zipHasEntry(string $path, string $entry): bool
    {
        $size = (int) @filesize($path);
        $fh = $size >= 22 ? @fopen($path, 'rb') : false;
        if (!$fh) {
            return false;
        }
        try {
            // End-of-central-directory record: in the last 22 bytes plus up to 64 KB of archive comment.
            $tail = min($size, 22 + 65535);
            fseek($fh, $size - $tail);
            $buf = (string) fread($fh, $tail);
            $pos = strrpos($buf, "PK\x05\x06");
            if ($pos === false || strlen($buf) - $pos < 22) {
                return false;
            }
            $eocd = unpack('ventries/Vcdsize/Vcdoffset', substr($buf, $pos + 10, 10));
            if ($eocd['cdoffset'] + $eocd['cdsize'] > $size || $eocd['cdsize'] > 16 * 1048576) {
                return false;
            }
            fseek($fh, $eocd['cdoffset']);
            $cd = (string) fread($fh, $eocd['cdsize']);
            $off = 0;
            for ($i = 0; $i < $eocd['entries'] && $off + 46 <= strlen($cd); $i++) {
                if (substr($cd, $off, 4) !== "PK\x01\x02") {
                    return false;
                }
                $h = unpack('vname/vextra/vcomment', substr($cd, $off + 28, 6));
                if (substr($cd, $off + 46, $h['name']) === $entry) {
                    return true;
                }
                $off += 46 + $h['name'] + $h['extra'] + $h['comment'];
            }
            return false;
        } finally {
            fclose($fh);
        }
    }

    public static function store(array $file, array $exts, int $maxBytes, string $ownerType, ?int $ownerId, ?int $userId): int
    {
        [$ext, $mime, $size, $name, $tmp] = self::validate($file, $exts, $maxBytes);
        $disk = bin2hex(random_bytes(16)) . '.' . $ext;
        $sha = hash_file('sha256', $tmp);
        self::put($tmp, $disk, $mime);
        return Db::insert('attachments', [
            'owner_type' => $ownerType,
            'owner_id' => $ownerId,
            'disk_name' => $disk,
            'original_name' => self::cleanName($name),
            'mime' => $mime,
            'size' => $size,
            'sha256' => $sha,
            'uploaded_by' => $userId,
            'created_at' => Db::now(),
        ]);
    }

    /**
     * Profile photos are decoded and re-encoded (strips metadata and any embedded payload). Where PHP has no gd
     * extension (Vercel's PHP runtime, for one) the original is kept with its metadata removed instead.
     */
    public static function storePhoto(array $file, string $ownerType, ?int $ownerId, ?int $userId): int
    {
        [$ext, , , $name, $tmp] = self::validate($file, self::IMAGES, 4 * 1048576);
        if (!function_exists('imagecreatefromstring')) {
            return self::storePhotoWithoutGd($tmp, $ext, $name, $ownerType, $ownerId, $userId);
        }
        $img = @imagecreatefromstring((string) file_get_contents($tmp));
        if (!$img) {
            throw new ApiException(422, 'The image file is corrupted.');
        }
        $w = imagesx($img);
        $h = imagesy($img);
        $scale = min(1, 600 / max($w, $h));
        $out = imagecreatetruecolor((int) max(1, $w * $scale), (int) max(1, $h * $scale));
        imagefill($out, 0, 0, imagecolorallocate($out, 255, 255, 255));
        imagecopyresampled($out, $img, 0, 0, 0, 0, imagesx($out), imagesy($out), $w, $h);
        $disk = bin2hex(random_bytes(16)) . '.jpg';
        $dest = tempnam(sys_get_temp_dir(), 'wfp');
        imagejpeg($out, $dest, 85);
        $size = (int) filesize($dest);
        $sha = hash_file('sha256', $dest);
        try {
            self::put($dest, $disk, 'image/jpeg');
        } finally {
            @unlink($dest);
        }
        return Db::insert('attachments', [
            'owner_type' => $ownerType,
            'owner_id' => $ownerId,
            'disk_name' => $disk,
            'original_name' => 'photo.jpg',
            'mime' => 'image/jpeg',
            'size' => $size,
            'sha256' => $sha,
            'uploaded_by' => $userId,
            'created_at' => Db::now(),
        ]);
    }

    private static function storePhotoWithoutGd(string $tmp, string $ext, string $name, string $ownerType, ?int $ownerId, ?int $userId): int
    {
        $png = $ext === 'png';
        $clean = self::stripImageMetadata((string) file_get_contents($tmp), $png ? 'png' : 'jpeg');
        if ($clean === null) {
            throw new ApiException(422, 'The image file is corrupted.');
        }
        $mime = $png ? 'image/png' : 'image/jpeg';
        $disk = bin2hex(random_bytes(16)) . ($png ? '.png' : '.jpg');
        $dest = (string) tempnam(sys_get_temp_dir(), 'wfp');
        file_put_contents($dest, $clean);
        try {
            self::put($dest, $disk, $mime);
        } finally {
            @unlink($dest);
        }
        return Db::insert('attachments', [
            'owner_type' => $ownerType,
            'owner_id' => $ownerId,
            'original_name' => $png ? 'photo.png' : 'photo.jpg',
            'disk_name' => $disk,
            'mime' => $mime,
            'size' => strlen($clean),
            'sha256' => hash('sha256', $clean),
            'uploaded_by' => $userId,
            'created_at' => Db::now(),
        ]);
    }

    /**
     * Remove metadata from a JPEG (APP1-APP15 segments: EXIF, GPS, XMP, and comments) or PNG (text, EXIF and time
     * chunks), keeping the picture itself untouched. Returns null if the file is not a well-formed image.
     */
    public static function stripImageMetadata(string $bytes, string $type): ?string
    {
        $n = strlen($bytes);
        if ($type === 'png') {
            if (substr($bytes, 0, 8) !== "\x89PNG\r\n\x1a\n") {
                return null;
            }
            $out = substr($bytes, 0, 8);
            for ($o = 8; $o + 12 <= $n;) {
                $len = unpack('N', substr($bytes, $o, 4))[1];
                $chunk = substr($bytes, $o + 4, 4);
                if ($o + 12 + $len > $n) {
                    return null;
                }
                if (!in_array($chunk, ['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME'], true)) {
                    $out .= substr($bytes, $o, 12 + $len);
                }
                $o += 12 + $len;
                if ($chunk === 'IEND') {
                    return $out;
                }
            }
            return null;
        }
        if (substr($bytes, 0, 2) !== "\xFF\xD8") {
            return null;
        }
        $out = "\xFF\xD8";
        for ($o = 2; $o + 4 <= $n;) {
            if ($bytes[$o] !== "\xFF") {
                return null;
            }
            $m = ord($bytes[$o + 1]);
            if ($m === 0xD9) {
                return $out . "\xFF\xD9";
            }
            $len = unpack('n', substr($bytes, $o + 2, 2))[1];
            if ($len < 2 || $o + 2 + $len > $n) {
                return null;
            }
            if ($m === 0xDA) {
                return $out . substr($bytes, $o); // start of scan: the image data follows, copy the rest as is
            }
            if (!(($m >= 0xE1 && $m <= 0xEF) || $m === 0xFE)) {
                $out .= substr($bytes, $o, 2 + $len);
            }
            $o += 2 + $len;
        }
        return null;
    }

    public static function cleanName(string $n): string
    {
        $n = preg_replace('/[^\p{L}\p{N}._ -]/u', '_', basename($n)) ?: 'file';
        return mb_substr($n, 0, 120);
    }

    /** Can $user download this attachment? Rules depend on what owns it. */
    public static function canView(array $user, array $att): bool
    {
        $id = (int) $att['id'];
        $owner = (int) ($att['owner_id'] ?? 0);
        switch ($att['owner_type']) {
            case 'finance_proof':
                $path = Db::val('SELECT org_unit_path FROM financial_transactions WHERE id = ?', [$owner]);
                return $path !== null && \App\Core\Policy::canInPath($user, 'finance.view', (string) $path);
            case 'member_photo':
                $m = Db::one('SELECT m.user_id, o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.id = ?', [$owner]);
                return $m && ((int) $m['user_id'] === (int) $user['id'] || \App\Core\Policy::canInPath($user, 'members.view', $m['path'])
                    || Community::directoryVisible((int) $user['id'], $owner));
            case 'announcement':
                $a = Db::one('SELECT a.status, o.path FROM announcements a JOIN org_units o ON o.id = a.owner_unit_id WHERE a.id = ?', [$owner]);
                if (!$a) {
                    return false;
                }
                if (\App\Core\Policy::canInPath($user, 'announcements.manage', $a['path'])) {
                    return true;
                }
                return $a['status'] === 'published' && Announcements::visibleToUser($owner, (int) $user['id']);
            case 'submission':
                $sub = Db::one('SELECT s.submitted_by, o.path FROM content_submissions s JOIN org_units o ON o.id = s.org_unit_id WHERE s.id = ?', [$owner]);
                return $sub && ((int) $sub['submitted_by'] === (int) $user['id'] || \App\Core\Policy::canInPath($user, 'content.approve', $sub['path']));
            case 'document':
                $d = Db::one('SELECT o.path FROM documents d JOIN org_units o ON o.id = d.org_unit_id WHERE d.attachment_id = ?', [$id]);
                if (!$d) {
                    return false;
                }
                if (\App\Core\Policy::canInPath($user, 'documents.manage', $d['path'])) {
                    return true;
                }
                $mp = Db::val('SELECT o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.user_id = ?', [$user['id']]);
                return $mp !== null && str_starts_with((string) $mp, $d['path']);
        }
        return false;
    }
}
