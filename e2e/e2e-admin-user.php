<?php
/**
 * Throwaway LOCAL super user for the LBRE E2E scripts.
 *
 *   docker exec redcap_2023_1_web php /var/www/html/modules-local/lbre_ontology_v9.9.9/e2e/e2e-admin-user.php setup
 *   docker exec redcap_2023_1_web php /var/www/html/modules-local/lbre_ontology_v9.9.9/e2e/e2e-admin-user.php teardown
 *
 * Super user because the run creates a project from XML and enables the module on it without a request
 * to an admin. The password is known, so tear the account down when finished.
 *
 * Table auth only. The password is hashed with REDCap's own helper (hash + per-user salt), not
 * password_hash(), or login fails with "invalid user name or password".
 */
$mode = (string) ($argv[1] ?? '');

if (PHP_SAPI !== 'cli') { http_response_code(404); exit; } // the module folder is web-served: CLI only
define('NOAUTH', true);
require_once '/var/www/html/redcap_connect.php';

const USER = 'e2e_lbre_admin';
const PASS = 'E2eLbreAdmin!2026';
$u = db_escape(USER);

function out(string $label, string $value): void { printf("  [ok] %-30s %s\n", $label, $value); }
function fail(string $msg): void { fwrite(STDERR, "  [FAIL] $msg\n"); exit(1); }

function remove_user(string $u): void {
    db_query("delete from redcap_user_rights where username = '$u'");
    db_query("delete from redcap_auth where username = '$u'");
    db_query("delete from redcap_user_information where username = '$u'");
}

if ($mode === 'teardown') {
    remove_user($u);
    out('removed', USER);
    exit(0);
}
if ($mode !== 'setup') fail("unknown mode '$mode' - expected setup or teardown");

// Recreate from scratch so a half-finished earlier run cannot leave a stale password behind.
remove_user($u);

$salt = \Authentication::generatePasswordSalt();
$hash = \Authentication::hashPassword(PASS, $salt);
if (!db_query("insert into redcap_auth
        (username, password, password_salt, legacy_hash, password_question, password_answer, temp_pwd)
        values ('$u', '" . db_escape($hash) . "', '" . db_escape($salt) . "', 0, null, null, 0)")) {
    fail('redcap_auth insert failed: ' . db_error());
}
if (!\Authentication::verifyTableUsernamePassword(USER, PASS)) {
    fail("the seeded password does not verify against REDCap's own check");
}
if (!db_query("insert into redcap_user_information
        (username, user_email, user_firstname, user_lastname, user_creation, super_user,
         account_manager, allow_create_db)
        values ('$u', '$u@example.invalid', 'E2E', 'LBRE', now(), 1, 0, 1)")) {
    fail('redcap_user_information insert failed: ' . db_error());
}
out('user', USER . ' (super_user=1, password verified)');
echo "  username: " . USER . "\n  password: " . PASS . "\n";
