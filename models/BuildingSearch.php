<?php
namespace Stanford\LBRE;

/**
 * Building search on top of the LBRE Locations API (RSSD-29520).
 *
 * The API's srch1 parameter is a single, case-sensitive substring match against a building's id, name,
 * aliases and street. Two things follow, and both hid buildings from users:
 *
 *  1. Words typed in another form than the official name find nothing. "wilbur dining" returns 0 rows
 *     because the name is "WILBUR - DINING".
 *  2. The API returns rows in no useful order, and the module cut the list at the project's result count
 *     (10/15/20). "wilbur" has 22 matches and WILBUR - DINING came back 21st, so it never showed.
 *
 * This class keeps the API call as it was (the full phrase first). When a multi-word phrase finds fewer rows
 * than will be shown, it also queries one word and adds the rows that contain every word. It then ranks rows
 * so the best matches survive the cut. It has no REDCap dependencies so it can be tested on its own.
 */
class BuildingSearch
{
    /**
     * Lower-cased words of a search term. Splits on whitespace only so codes like "06-400k" stay one word;
     * strips punctuation at the edges of each word ("wilbur," -> "wilbur") and drops words that are only
     * punctuation (the "-" in "wilbur - dining").
     * @return string[]
     */
    public static function tokens(string $term): array
    {
        $out = [];
        foreach (preg_split('/\s+/u', mb_strtolower(trim($term))) as $word) {
            $word = preg_replace('/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/u', '', $word);
            if ($word !== '' && $word !== null) $out[] = $word;
        }
        return $out;
    }

    /** The word sent to the API on the fallback query: the longest one, which is usually the most specific. */
    public static function queryToken(array $tokens): string
    {
        $best = '';
        foreach ($tokens as $t) if (mb_strlen($t) > mb_strlen($best)) $best = $t;
        return $best;
    }

    /** All text the API itself searches for a row, lower-cased: id, name, aliases, street. */
    public static function haystack(array $row): string
    {
        $alias = $row['buildingAlias'] ?? [];
        $parts = [$row['id'] ?? $row['code'] ?? '', $row['name'] ?? $row['display'] ?? '', $row['street'] ?? ''];
        foreach ((is_array($alias) ? $alias : [$alias]) as $a) $parts[] = (string) $a;
        return mb_strtolower(implode(' | ', $parts));
    }

    /** True when every word appears somewhere in the row (in any order). */
    public static function matches(array $row, array $tokens): bool
    {
        if (!$tokens) return false;
        $hay = self::haystack($row);
        foreach ($tokens as $t) if (mb_strpos($hay, $t) === false) return false;
        return true;
    }

    /**
     * Runs the search. $fetch(string $term): array returns the API's "buildings" rows for one srch1 term.
     *
     * The phrase is always queried first, as before. For a multi-word term that returns fewer than $enough
     * rows, the longest word is queried too and its rows that contain every word are added after the phrase
     * rows. A row containing the phrase contains every word, so nothing the phrase query found is lost.
     * "wilbur dining" (0 phrase rows) and "wilbur d" (2 unrelated rows via "BLAKE WILBUR DR") both need this.
     *
     * @param int $enough the number of rows that will be shown (the project's result count)
     * @return array[] API rows (id, name, ...); rank() orders them.
     */
    public static function search(callable $fetch, string $term, int $enough = PHP_INT_MAX): array
    {
        $rows = $fetch($term);
        $rows = is_array($rows) ? array_values(array_filter($rows, 'is_array')) : [];
        $tokens = self::tokens($term);
        if (count($rows) >= $enough || count($tokens) < 2) return $rows;

        $word = self::queryToken($tokens);
        if (mb_strlen($word) < 2) return $rows;
        $wide = $fetch($word);
        $seen = [];
        foreach ($rows as $r) $seen[(string) ($r['id'] ?? '')] = true;
        foreach (is_array($wide) ? $wide : [] as $r) {
            if (!is_array($r) || isset($seen[(string) ($r['id'] ?? '')]) || !self::matches($r, $tokens)) continue;
            $seen[(string) ($r['id'] ?? '')] = true;
            $rows[] = $r;
        }
        return $rows;
    }

    /** Name or term with punctuation runs collapsed to one space, so "WILBUR - DINING" == "wilbur dining". */
    private static function normal(string $s): string
    {
        return trim(preg_replace('/[^\p{L}\p{N}]+/u', ' ', mb_strtolower($s)));
    }

    /**
     * Relevance tier, lower is better:
     * 0 id or name equals the term; 1 id or name starts with it; 2 every word starts a word of the name;
     * 3 every word is in the name; 4 the whole phrase is in an alias or the street ("ps 6" -> alias "PS 6");
     * 5 anything else (the words are spread over the row).
     * @param string $haystack the row's haystack(), when known
     */
    public static function score(string $id, string $name, string $term, string $haystack = ''): int
    {
        $t = self::normal($term);
        $n = self::normal($name);
        $idL = mb_strtolower($id);
        $termL = mb_strtolower(trim($term));
        if ($t === '') return 4;
        if ($idL === $termL || $n === $t) return 0;
        if (str_starts_with($idL, $termL) || str_starts_with($n, $t)) return 1;
        $words = explode(' ', $t);
        $padded = ' ' . $n;
        $allStart = true;
        $allIn = true;
        foreach ($words as $w) {
            if (mb_strpos($padded, ' ' . $w) === false) $allStart = false;
            if (mb_strpos($n, $w) === false) $allIn = false;
        }
        if ($allStart) return 2;
        if ($allIn) return 3;
        if ($haystack !== '' && mb_strpos(' ' . self::normal($haystack) . ' ', ' ' . $t) !== false) return 4;
        return 5;
    }

    /**
     * Orders [code => display] results by score() then by name, so cutting the list at the result count keeps
     * the best matches. Keys are preserved.
     * @param array $haystacks optional [code => haystack()] so alias and street matches can be told apart
     */
    public static function rank(array $results, string $term, array $haystacks = []): array
    {
        $keyed = [];
        $i = 0;
        foreach ($results as $code => $display) {
            $score = self::score((string) $code, (string) $display, $term, (string) ($haystacks[$code] ?? ''));
            $keyed[] = [$score, (string) $display, (string) $code, $i++, $display];
        }
        usort($keyed, function ($a, $b) {
            return [$a[0], $a[1], $a[2], $a[3]] <=> [$b[0], $b[1], $b[2], $b[3]];
        });
        $out = [];
        foreach ($keyed as $k) $out[$k[2]] = $k[4];
        return $out;
    }
}
