<?php
// Sends one completed site survey from PVERP to the Evergreen Design Portal.
// PHP 7.4+ with the curl extension. Usage: php send-survey.php sample-survey.json
// Set the three values below from Surveys -> ERP connection in the portal (keep the key and secret on the server only).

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

$survey = json_decode(file_get_contents($argv[1] ?? 'sample-survey.json'), true);
$body   = json_encode($survey, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

// 1. Send the survey. On a network error or 5xx, send the same body again (safe: erpSurveyId makes it idempotent).
for ($try = 1; $try <= 4; $try++) {
    $r = portal_call('POST', '/surveys', $body);
    if ($r['status'] !== 0 && $r['status'] < 500) break;
    sleep(2 ** $try);
}
echo "POST /surveys -> HTTP {$r['status']}\n" . json_encode($r['body'], JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE) . "\n";
if ($r['status'] !== 202) exit(1);   // 400: fix the fields listed in body.errors; 401: key, secret or clock

// Store $r['body']['portalSurveyId'] against the survey in PVERP.

// 2. Read the status and current owner.
$s = portal_call('GET', '/surveys/' . rawurlencode($survey['erpSurveyId']) . '/status');
echo "GET status -> HTTP {$s['status']}: {$s['body']['status']} (with {$s['body']['currentOwner']['role']})\n";
