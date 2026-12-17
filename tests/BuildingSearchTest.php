<?php
/**
 * Unit tests for models/BuildingSearch.php (RSSD-29520). No REDCap or network needed:
 *
 *   php tests/BuildingSearchTest.php
 *   docker exec redcap_2023_1_web php /var/www/html/modules-local/lbre_ontology_v9.9.9/tests/BuildingSearchTest.php
 *
 * The fake API below behaves like the dev Locations API did on 2026-12-17: srch1 is one substring matched
 * against id, name, aliases and street; an upper-case term finds nothing; and for "wilbur" WILBUR - DINING
 * comes back near the end of the list (21st of 22 in the real reply). The fixture holds only public building
 * fields (id, name, aliases, street).
 */
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; } // the module folder is web-served: CLI only

require_once __DIR__ . '/../models/BuildingSearch.php';

use Stanford\LBRE\BuildingSearch;

$rows = json_decode(file_get_contents(__DIR__ . '/fixtures/buildings-dev-2026-12-17.json'), true);
// API order: put 06-400K last, as the real API did for "wilbur".
usort($rows, fn($a, $b) => ($a['id'] === '06-400K') <=> ($b['id'] === '06-400K'));

$calls = [];
$fakeApi = function (string $term) use ($rows, &$calls) {
    $calls[] = $term;
    if ($term !== mb_strtolower($term)) return [];
    return array_values(array_filter($rows, fn($r) => mb_strpos(BuildingSearch::haystack($r), $term) !== false));
};

$pass = 0;
$fail = 0;
function check(string $name, bool $ok, string $detail = ''): void
{
    global $pass, $fail;
    $ok ? $pass++ : $fail++;
    echo ($ok ? '  PASS  ' : '  FAIL  ') . $name . ($detail !== '' ? " - $detail" : '') . "\n";
}

/** What searchOntology() shows for buildings: [code => name], ranked, cut at the result count. */
function shown(callable $api, string $term, int $count): array
{
    $results = $haystacks = [];
    foreach (BuildingSearch::search($api, $term, $count) as $r) {
        $results[$r['id']] = $r['name'];
        $haystacks[$r['id']] = BuildingSearch::haystack($r);
    }
    return array_slice(BuildingSearch::rank($results, $term, $haystacks), 0, $count, true);
}

/** The module before the fix: one query with the phrase, API order, cut at the result count. */
function shownBefore(callable $api, string $term, int $count): array
{
    $results = [];
    foreach ($api(mb_strtolower($term)) as $r) $results[$r['id']] = $r['name'];
    return array_slice($results, 0, $count, true);
}

echo "tokens\n";
check('splits on spaces and drops a lone "-"', BuildingSearch::tokens('Wilbur - Dining') === ['wilbur', 'dining']);
check('keeps a building code whole', BuildingSearch::tokens('06-400k') === ['06-400k']);
check('strips punctuation at word edges', BuildingSearch::tokens(' wilbur,  trancos ') === ['wilbur', 'trancos']);
check('empty term has no words', BuildingSearch::tokens('  - ') === []);
check('fallback query uses the longest word', BuildingSearch::queryToken(['ps', 'wilbur', 'din']) === 'wilbur');

echo "matches\n";
$dining = ['id' => '06-400K', 'name' => 'WILBUR - DINING', 'buildingAlias' => null, 'street' => '658 ESCONDIDO RD, DINING'];
check('every word, any order', BuildingSearch::matches($dining, ['dining', 'wilbur']));
check('a missing word fails', !BuildingSearch::matches($dining, ['wilbur', 'cedro']));
check('alias text counts', BuildingSearch::matches(['id' => '06-440', 'name' => 'WILBUR FIELD GARAGE', 'buildingAlias' => ['PS 6']], ['ps', '6']));
check('manual-list rows (code/display) work', BuildingSearch::matches(['code' => '14-690', 'display' => 'COMPARATIVE MEDICINE PAVILION'], ['medicine', 'pavilion']));

echo "control: the fake API reproduces the reported behaviour without the fix\n";
check('before: "wilbur dining" shows nothing', !isset(shownBefore($fakeApi, 'wilbur dining', 20)['06-400K']));
check('before: "wilbur" at result count 20 leaves out 06-400K', !isset(shownBefore($fakeApi, 'wilbur', 20)['06-400K']),
    count($fakeApi('wilbur')) . ' API matches');

echo "with the fix\n";
foreach ([
    ['wilbur dining', '06-400K', 10],
    ['Wilbur Dining', '06-400K', 10],
    ['dining wilbur', '06-400K', 10],
    ['wilbur d', '06-400K', 10],
    ['wilbur', '06-400K', 10],
    ['wilbur - dining', '06-400K', 10],
    ['06-400k', '06-400K', 10],
    ['clark center', '07-340', 10],
    ['cancer center', '07-317', 10],
    ['ps 6', '06-440', 10],
] as [$term, $want, $count]) {
    $got = shown($fakeApi, $term, $count);
    $pos = array_search($want, array_keys($got), true);
    check("\"$term\" shows $want within $count", $pos !== false, $pos !== false ? '#' . ($pos + 1) . ' of ' . count($got) : implode(', ', array_slice(array_keys($got), 0, 5)));
}
check('exact name ranks first', array_key_first(shown($fakeApi, 'wilbur - dining', 10)) === '06-400K');
// 40-PS6 PUMP STATION 6 (alias "PS 6" as well) sorts first alphabetically, as in the real UI.
check('a whole-phrase alias match ranks in the top 2 ("ps 6" -> alias PS 6)', in_array('06-440', array_slice(array_keys(shown($fakeApi, 'ps 6', 10)), 0, 2), true),
    implode(', ', array_slice(array_keys(shown($fakeApi, 'ps 6', 10)), 0, 3)));
check('exact code ranks first', array_key_first(shown($fakeApi, '06-400k', 10)) === '06-400K');

echo "API calls\n";
$calls = [];
BuildingSearch::search($fakeApi, 'clark center', 1);
check('a phrase that fills the list needs one call', $calls === ['clark center'], implode(' | ', $calls));
$calls = [];
BuildingSearch::search($fakeApi, 'wilbur', 10);
check('one word is never retried', $calls === ['wilbur'], implode(' | ', $calls));
$calls = [];
BuildingSearch::search($fakeApi, 'wilbur dining', 10);
check('a phrase that misses is retried once with the longest word', $calls === ['wilbur dining', 'wilbur'], implode(' | ', $calls));
$phrase = array_column($fakeApi('wilbur d'), 'id');
$merged = array_column(BuildingSearch::search($fakeApi, 'wilbur d', 10), 'id');
check('phrase rows are kept, first, with no duplicates', array_slice($merged, 0, count($phrase)) === $phrase
    && count($merged) === count(array_unique($merged)) && in_array('06-400K', $merged, true), implode(', ', $merged));
check('words with nothing in common return nothing', BuildingSearch::search($fakeApi, 'wilbur zzzz', 10) === []);
check('a non-array API reply is treated as no rows', BuildingSearch::search(fn($t) => null, 'wilbur dining', 10) === []);

echo "\n$pass passed, $fail failed\n";
exit($fail ? 1 : 0);
