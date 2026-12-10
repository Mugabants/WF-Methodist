<?php
declare(strict_types=1);

// Test helper: a one-connection fake SMTP server. Usage: php tests/fake_smtp.php <port> <transcript-file> [fail-rcpt]
// Prints "READY" once listening, records every client line to the transcript, then exits after QUIT.
[$_, $port, $out] = $argv + [null, '2525', 'smtp.log'];
$failRcpt = ($argv[3] ?? '') === 'fail-rcpt';
$srv = stream_socket_server("tcp://127.0.0.1:$port", $errno, $errstr);
if (!$srv) {
    fwrite(STDERR, "listen failed: $errstr\n");
    exit(1);
}
echo "READY\n";
fflush(STDOUT);
$c = stream_socket_accept($srv, 20);
if (!$c) {
    exit(1);
}
$log = fopen($out, 'w');
$say = fn(string $s) => fwrite($c, $s . "\r\n");
$say('220 fake.test ESMTP');
$inData = false;
$auth = 0; // 1 = waiting for username, 2 = waiting for password
while (($line = fgets($c)) !== false) {
    fwrite($log, $line);
    $l = rtrim($line, "\r\n");
    if ($inData) {
        if ($l === '.') {
            $inData = false;
            $say('250 2.0.0 queued');
        }
        continue;
    }
    if ($auth === 1) {
        $auth = 2;
        $say('334 UGFzc3dvcmQ6');
        continue;
    }
    if ($auth === 2) {
        $auth = 0;
        $say('235 2.7.0 Authentication successful');
        continue;
    }
    $verb = strtoupper(strtok($l, ' ') ?: '');
    if ($verb === 'EHLO') {
        fwrite($c, "250-fake.test\r\n250-AUTH LOGIN\r\n250 8BITMIME\r\n");
    } elseif ($verb === 'AUTH') {
        $auth = 1;
        $say('334 VXNlcm5hbWU6');
    } elseif ($verb === 'RCPT') {
        $say($failRcpt ? '550 5.1.1 No such user' : '250 OK');
    } elseif ($verb === 'DATA') {
        $inData = true;
        $say('354 End data with <CR><LF>.<CR><LF>');
    } elseif ($verb === 'QUIT') {
        $say('221 Bye');
        break;
    } else {
        $say('250 OK');
    }
}
fclose($log);
