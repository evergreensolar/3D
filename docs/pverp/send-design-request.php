<?php
// PVERP -> Evergreen Design Portal: ask for a design against a site survey, then track it by its design id.
// PHP 7.4+ with the curl extension. Usage: php send-design-request.php sample-design-request.json
// EVG_API_KEY and EVG_SIGNING_SECRET come from Design requests -> ERP connection in the portal (server side only).

$BASE_URL = getenv('EVG_PORTAL_URL') ?: 'https://design.evergreensolar.co.in/api/erp/v1';
$API_KEY  = getenv('EVG_API_KEY');         // evg_live_...
$SECRET   = getenv('EVG_SIGNING_SECRET');  // 64 hex characters

/** Signed call to the portal. $body is the exact JSON text that is sent ('' for GET). */
function portal_call(string $method, string $path, string $body = ''): array {
    global $BASE_URL, $API_KEY, $SECRET;
    $ts  = (string) time();
    $sig = 'sha256=' . hash_hmac('sha256', $ts . '.' . $body, $SECRET);
    $ch  = curl_init($BASE_URL . $path);
    $headers = ['Authorization: Bearer ' . $API_KEY, 'X-Timestamp: ' . $ts, 'X-Signature: ' . $sig, 'Accept: application/json'];
    if ($method === 'POST') {
        $headers[] = 'Content-Type: application/json';
        curl_setopt($ch, CURLOPT_POST, true);
        curl_setopt($ch, CURLOPT_POSTFIELDS, $body);   // send exactly the text that was signed
    }
    curl_setopt_array($ch, [CURLOPT_HTTPHEADER => $headers, CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 30]);
    $res  = curl_exec($ch);
    $code = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    $err  = curl_error($ch);
    curl_close($ch);
    if ($res === false) return ['status' => 0, 'body' => ['error' => $err]];
    return ['status' => $code, 'body' => json_decode($res, true)];
}

$request = json_decode(file_get_contents($argv[1] ?? 'sample-design-request.json'), true);
$body    = json_encode($request, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

// 1. Ask for the design. On a network error or 5xx, send the same body again (safe: one design per erpSurveyId).
for ($try = 1; $try <= 4; $try++) {
    $r = portal_call('POST', '/design-requests', $body);
    if ($r['status'] !== 0 && $r['status'] < 500) break;
    sleep(2 ** $try);
}
echo "POST /design-requests -> HTTP {$r['status']}\n" . json_encode($r['body'], JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE) . "\n";
if ($r['status'] !== 202 && $r['status'] !== 200) exit(1);   // 400: fix body.errors; 401: key, secret or clock

$designId = $r['body']['designId'];   // store this against the survey in PVERP

// 2. Track it.
$s = portal_call('GET', '/design-requests/' . rawurlencode($designId));
echo "GET /design-requests/$designId -> HTTP {$s['status']}: {$s['body']['status']} (with {$s['body']['currentOwner']['role']})\n";
