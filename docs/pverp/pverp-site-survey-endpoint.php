<?php
// Example of the endpoint PVERP provides: GET <your site-survey URL>/{erpSurveyId}
// The portal calls it (server to server) whenever a designer opens a design request. Nothing from it is stored there.
// Check the portal's signature, then answer the whole site survey as JSON (format: sample-site-survey.json),
// with FRESH signed links for every photo, video and document (valid at least 1 hour).

$SECRET = getenv('EVG_SIGNING_SECRET');   // the same signing secret as for your calls to the portal

// 1. Check the signature: HMAC-SHA256(secret, X-Timestamp + ".") — the GET body is empty.
$ts  = $_SERVER['HTTP_X_TIMESTAMP'] ?? '';
$sig = $_SERVER['HTTP_X_SIGNATURE'] ?? '';
$want = 'sha256=' . hash_hmac('sha256', $ts . '.', $SECRET);
if (!ctype_digit($ts) || abs(time() - (int) $ts) > 300 || !hash_equals($want, strtolower($sig))) {
    http_response_code(401);
    header('Content-Type: application/json');
    echo json_encode(['error' => 'Bad signature']);
    exit;
}

// 2. Which survey: from the URL, e.g. /api/evergreen/site-surveys/81246CDC
$erpSurveyId = basename(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH));

// 3. Load it from PVERP's database (your code). Return 404 when it does not exist.
$survey = load_survey_from_pverp($erpSurveyId);   // your function: returns an array like sample-site-survey.json, or null
if ($survey === null) {
    http_response_code(404);
    header('Content-Type: application/json');
    echo json_encode(['error' => 'Survey not found']);
    exit;
}

// 4. Answer it. Metres, not feet; null (not 0) for things that do not exist; fresh https links for the files.
header('Content-Type: application/json');
header('Cache-Control: no-store');
echo json_encode($survey, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
