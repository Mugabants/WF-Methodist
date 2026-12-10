<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\{ApiException, Config, Db};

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
        if (in_array($ext, ['docx', 'xlsx'], true)) {
            $z = new \ZipArchive();
            if ($z->open($tmp) !== true || $z->locateName('[Content_Types].xml') === false) {
                throw new ApiException(422, 'The Office file is invalid.');
            }
            $z->close();
        }
        return [$ext, $mime, $size, $name, $tmp];
    }

    public static function store(array $file, array $exts, int $maxBytes, string $ownerType, ?int $ownerId, ?int $userId): int
    {
        [$ext, $mime, $size, $name, $tmp] = self::validate($file, $exts, $maxBytes);
        $disk = bin2hex(random_bytes(16)) . '.' . $ext;
        $dest = self::dir() . '/' . $disk;
        if (!(is_uploaded_file($tmp) ? move_uploaded_file($tmp, $dest) : copy($tmp, $dest))) {
            throw new ApiException(500, 'Could not store the file.');
        }
        chmod($dest, 0640);
        return Db::insert('attachments', [
            'owner_type' => $ownerType,
            'owner_id' => $ownerId,
            'disk_name' => $disk,
            'original_name' => self::cleanName($name),
            'mime' => $mime,
            'size' => $size,
            'sha256' => hash_file('sha256', $dest),
            'uploaded_by' => $userId,
            'created_at' => Db::now(),
        ]);
    }

    /** Profile photos are decoded and re-encoded (strips metadata and any embedded payload). */
    public static function storePhoto(array $file, string $ownerType, ?int $ownerId, ?int $userId): int
    {
        [, , , $name, $tmp] = self::validate($file, self::IMAGES, 4 * 1048576);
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
        $dest = self::dir() . '/' . $disk;
        imagejpeg($out, $dest, 85);
        chmod($dest, 0640);
        return Db::insert('attachments', [
            'owner_type' => $ownerType,
            'owner_id' => $ownerId,
            'disk_name' => $disk,
            'original_name' => 'photo.jpg',
            'mime' => 'image/jpeg',
            'size' => (int) filesize($dest),
            'sha256' => hash_file('sha256', $dest),
            'uploaded_by' => $userId,
            'created_at' => Db::now(),
        ]);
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
