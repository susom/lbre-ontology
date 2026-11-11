<?php
/**
 * Read-only probe of the LBRE auth + Locations API, using this server's module system settings.
 *
 *   docker exec redcap_2023_1_web php /var/www/html/modules-local/lbre_ontology_v9.9.9/e2e/probe-api.php [building-term] [room-term]
 *
 * Prints HTTP status codes and response bodies (or the start of them). It never prints the client id,
 * secret or bearer token, and it never saves a token. The module's own log only keeps the first 100
 * characters of an error, which hides the status and the body; this shows both.
 */
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; } // the module folder is web-served: CLI only
define('NOAUTH', true);
require_once '/var/www/html/redcap_connect.php';

use ExternalModules\ExternalModules;

$prefix = 'lbre_ontology';
$s = fn($k) => ExternalModules::getSystemSetting($prefix, $k);
$authUrl = (string) $s('auth-url');
$queryUrl = rtrim((string) $s('query-url'), '/') . '/';
$id = (string) $s('auth-login');
$secret = (string) $s('auth-password');
$bTerm = $argv[1] ?? 'clark';
$rTerm = $argv[2] ?? '10';

printf("auth-url:  %s\nquery-url: %s\nclient id: %s, secret: %s\n", $authUrl, $queryUrl,
    $id === '' ? 'MISSING' : 'set (' . strlen($id) . ' chars)', $secret === '' ? 'MISSING' : 'set (' . strlen($secret) . ' chars)');
$exp = (int) $s('bearer-expiration');
printf("stored token expires: %s (%s)\n\n", $exp ? gmdate('Y-m-d H:i', $exp) . ' UTC' : 'never set', $exp && $exp < time() ? 'EXPIRED' : 'valid');

$http = new \GuzzleHttp\Client(['http_errors' => false, 'timeout' => 20]);
$redact = fn(string $b) => preg_replace('/"access_token"\s*:\s*"[^"]+"/', '"access_token":"<redacted>"', $b);

$r = $http->post($authUrl, [
    'headers' => ['Accept' => 'application/json'],
    'form_params' => ['grant_type' => 'client_credentials', 'client_id' => $id, 'client_secret' => $secret],
]);
$body = (string) $r->getBody();
printf("POST token -> %d\n  %s\n\n", $r->getStatusCode(), substr($redact($body), 0, 300));
$token = json_decode($body, true)['access_token'] ?? null;

// The module's own request (models/Client.php generateBearerToken + createRequest), byte for byte:
// same constructor config, same headers, same form_params. Only http_errors is off so the status shows.
$moduleClient = new \GuzzleHttp\Client(['Content-Type' => 'application/json', 'http_errors' => false, 'timeout' => 20]);
$r = $moduleClient->request('post', $authUrl, [
    'headers' => ['Content-Type' => 'application/x-www-form-urlencoded', 'Accept' => 'application/json'],
    'form_params' => ['grant_type' => 'client_credentials', 'client_id' => $id, 'client_secret' => $secret],
]);
printf("POST token, module's exact request -> %d\n  %s\n\n", $r->getStatusCode(), substr($redact((string) $r->getBody()), 0, 300));

// What the module actually reads its credentials from: getSystemSettings()[key]['system_value'].
$mod = ExternalModules::getModuleInstance($prefix);
$ss = $mod->getSystemSettings();
foreach (['auth-login', 'auth-password', 'auth-url'] as $k) {
    $v = $ss[$k]['system_value'] ?? null;
    $same = $v === $s($k);
    printf("module sees %-13s %s%s\n", $k . ':', $v === null ? 'NULL' : gettype($v) . ' len ' . strlen((string) $v), $same ? '' : '  <-- DIFFERS from getSystemSetting()');
}
echo "\n";
if (!$token) { echo "no token: the API calls below would go out unauthenticated, as the module's do\n\n"; }

foreach (["locations/all?srch1=" . urlencode(strtolower($bTerm)), "rooms/all?srch1=" . urlencode(strtoupper($rTerm))] as $path) {
    $r = $http->get($queryUrl . $path, ['headers' => ['Accept' => 'application/json'] + ($token ? ['Authorization' => "Bearer $token"] : [])]);
    $b = (string) $r->getBody();
    $j = json_decode($b, true);
    $n = is_array($j) && isset($j['buildings']) && is_array($j['buildings']) ? count($j['buildings']) . ' row(s) in "buildings"' : 'no "buildings" key';
    printf("GET %s -> %d, %s\n  %s\n", $path, $r->getStatusCode(), $n, substr($b, 0, 300));
    if (!empty($j['buildings'][0])) {
        $row = $j['buildings'][0];
        printf("  first row keys: %s\n", implode(', ', array_keys($row)));
        foreach (['id', 'name', 'roomID', 'roomName', 'roomTypeDescription', 'roomCategoryDescription'] as $k)
            if (array_key_exists($k, $row)) printf("    %-24s %s\n", $k, var_export($row[$k], true));
    }
    echo "\n";
}
