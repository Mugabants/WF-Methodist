<?php
declare(strict_types=1);

namespace App\Services;

/** Minimal dependency-free writers for XLSX (built-in ZIP writer, no ext-zip needed) and PDF tables. */
final class Exporter
{
    /** @param array<int, array<int, string|int|float|null>> $rows first row = header */
    public static function xlsx(string $sheetName, array $rows): string
    {
        $col = function (int $i): string {
            $s = '';
            for ($i++; $i > 0; $i = intdiv($i - 1, 26)) {
                $s = chr(65 + ($i - 1) % 26) . $s;
            }
            return $s;
        };
        $x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';
        foreach ($rows as $ri => $row) {
            $x .= '<row r="' . ($ri + 1) . '">';
            foreach (array_values($row) as $ci => $cell) {
                $ref = $col($ci) . ($ri + 1);
                if (is_int($cell) || is_float($cell) || (is_string($cell) && $ri > 0 && preg_match('/^-?\d{1,12}(\.\d+)?$/', $cell) && !preg_match('/^0\d/', $cell))) {
                    $x .= '<c r="' . $ref . '"' . ($ri === 0 ? ' s="1"' : '') . '><v>' . $cell . '</v></c>';
                } else {
                    $t = htmlspecialchars((string) ($cell ?? ''), ENT_XML1 | ENT_QUOTES, 'UTF-8');
                    $t = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F]/', '', $t);
                    $x .= '<c r="' . $ref . '" t="inlineStr"' . ($ri === 0 ? ' s="1"' : '') . '><is><t xml:space="preserve">' . $t . '</t></is></c>';
                }
            }
            $x .= '</row>';
        }
        $x .= '</sheetData></worksheet>';
        $name = htmlspecialchars(mb_substr(preg_replace('/[\[\]\*\?\/\\\\:]/', ' ', $sheetName), 0, 31), ENT_XML1 | ENT_QUOTES);
        return self::zip([
            '[Content_Types].xml' => '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
            '_rels/.rels' => '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
            'xl/workbook.xml' => '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="' . $name . '" sheetId="1" r:id="rId1"/></sheets></workbook>',
            'xl/_rels/workbook.xml.rels' => '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
            'xl/styles.xml' => '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>',
            'xl/worksheets/sheet1.xml' => $x,
        ]);
    }

    /**
     * Build a ZIP archive in memory (DEFLATE, falling back to STORE). Pure PHP so exports work on
     * hosts without ext-zip. @param array<string, string> $files name => contents
     */
    public static function zip(array $files): string
    {
        $out = '';
        $central = '';
        $t = getdate();
        $dosTime = ($t['hours'] << 11) | ($t['minutes'] << 5) | intdiv($t['seconds'], 2);
        $dosDate = (max(0, $t['year'] - 1980) << 9) | ($t['mon'] << 5) | $t['mday'];
        foreach ($files as $name => $data) {
            $data = (string) $data;
            $crc = crc32($data);
            $packed = function_exists('gzdeflate') ? gzdeflate($data, 6) : false;
            $method = $packed === false ? 0 : 8;
            $body = $packed === false ? $data : $packed;
            $offset = strlen($out);
            $common = pack('vvvvvVVVv', 20, 0x0800, $method, $dosTime, $dosDate, $crc, strlen($body), strlen($data), strlen($name));
            $out .= pack('V', 0x04034b50) . $common . pack('v', 0) . $name . $body;
            $central .= pack('Vv', 0x02014b50, 20) . $common . pack('vvvvVV', 0, 0, 0, 0, 0, $offset) . $name;
        }
        return $out . $central . pack('VvvvvVVv', 0x06054b50, 0, 0, count($files), count($files), strlen($central), strlen($out), 0);
    }

    /** Simple paginated landscape A4 PDF table. $widths are relative column weights. */
    public static function pdf(string $title, string $subtitle, array $header, array $rows, array $widths, array $summaryLines = []): string
    {
        $pageW = 842;
        $pageH = 595;
        $margin = 36;
        $usable = $pageW - 2 * $margin;
        $sum = array_sum($widths);
        $xs = [];
        $x = $margin;
        foreach ($widths as $w) {
            $xs[] = [$x, $usable * $w / $sum];
            $x += $usable * $w / $sum;
        }
        $enc = fn(string $s) => str_replace(['\\', '(', ')'], ['\\\\', '\\(', '\\)'], (string) iconv('UTF-8', 'windows-1252//TRANSLIT//IGNORE', $s));
        $fit = function (string $s, float $width, int $size) use ($enc): string {
            $max = (int) floor($width / ($size * 0.52)) - 1;
            return $enc(mb_strlen($s) > $max ? mb_substr($s, 0, max(1, $max - 1)) . '...' : $s);
        };
        $pages = [];
        $cur = '';
        $y = 0;
        $newPage = function () use (&$cur, &$y, $pageH, $margin, $title, $subtitle, $header, $xs, $fit, $enc, $pageW) {
            $cur = "0.36 0.10 0.23 rg 0 " . ($pageH - 54) . " $pageW 54 re f\n1 1 1 rg BT /F2 16 Tf $margin " . ($pageH - 30) . " Td (" . $enc($title) . ") Tj ET\n";
            $cur .= "BT /F1 9 Tf $margin " . ($pageH - 46) . " Td (" . $enc($subtitle) . ") Tj ET\n";
            $y = $pageH - 78;
            $cur .= "0.1 0.1 0.1 rg\n";
            foreach ($header as $i => $h) {
                $cur .= "BT /F2 9 Tf " . round($xs[$i][0], 1) . " $y Td (" . $fit($h, $xs[$i][1], 9) . ") Tj ET\n";
            }
            $cur .= "0.78 0.62 0.25 RG 0.8 w $margin " . ($y - 4) . " m " . ($pageW - $margin) . " " . ($y - 4) . " l S\n";
            $y -= 18;
        };
        $newPage();
        foreach ($rows as $row) {
            if ($y < $margin + 24) {
                $pages[] = $cur;
                $newPage();
            }
            $cur .= "0.1 0.1 0.1 rg\n";
            foreach (array_values($row) as $i => $c) {
                $cur .= "BT /F1 8.5 Tf " . round($xs[$i][0], 1) . " " . round($y, 1) . " Td (" . $fit((string) ($c ?? ''), $xs[$i][1] - 4, 9) . ") Tj ET\n";
            }
            $y -= 14;
        }
        foreach ($summaryLines as $line) {
            if ($y < $margin + 24) {
                $pages[] = $cur;
                $newPage();
            }
            $y -= 4;
            $cur .= "0.1 0.1 0.1 rg BT /F2 10 Tf $margin " . round($y, 1) . " Td (" . $enc($line) . ") Tj ET\n";
            $y -= 14;
        }
        $pages[] = $cur;
        $n = count($pages);
        foreach ($pages as $i => &$p) {
            $p .= "0.4 0.4 0.4 rg BT /F1 8 Tf " . ($pageW - $margin - 60) . " 20 Td (Page " . ($i + 1) . " of $n) Tj ET\n";
        }
        unset($p);
        $objs = [];
        $objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
        $kids = [];
        for ($i = 0; $i < $n; $i++) {
            $kids[] = (6 + $i * 2) . ' 0 R';
        }
        $objs[2] = '<< /Type /Pages /Kids [' . implode(' ', $kids) . '] /Count ' . $n . ' >>';
        $objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
        $objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
        $objs[5] = '<< >>';
        foreach ($pages as $i => $content) {
            $po = 6 + $i * 2;
            $objs[$po] = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 $pageW $pageH] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents " . ($po + 1) . ' 0 R >>';
            $objs[$po + 1] = '<< /Length ' . strlen($content) . " >>\nstream\n" . $content . 'endstream';
        }
        $out = "%PDF-1.4\n";
        $offsets = [];
        ksort($objs);
        foreach ($objs as $num => $body) {
            $offsets[$num] = strlen($out);
            $out .= "$num 0 obj\n$body\nendobj\n";
        }
        $xref = strlen($out);
        $max = max(array_keys($objs));
        $out .= "xref\n0 " . ($max + 1) . "\n0000000000 65535 f \n";
        for ($i = 1; $i <= $max; $i++) {
            $out .= sprintf("%010d 00000 n \n", $offsets[$i] ?? 0);
        }
        return $out . "trailer\n<< /Size " . ($max + 1) . " /Root 1 0 R >>\nstartxref\n$xref\n%%EOF";
    }
}
