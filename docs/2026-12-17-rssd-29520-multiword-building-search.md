# RSSD-29520: "Wilbur - Dining" missing from the building lookup

Date: 2026-12-17. Branch: `fix/rssd-29520-multiword-building-search` (local, not pushed).

## Report

A user searched the building lookup for Wilbur Dining and it didn't appear. They could only find it by typing the
building code 06-400K. No project or attachments were given.

## Verdict: bug in the module (not upstream data, not user error)

The building exists in the LBRE Locations API as `06-400K` / `WILBUR - DINING`, status OPEN. Two module behaviours
hide it, depending on what the user types:

| User types | API returns | Module showed (before) | Why |
| --- | --- | --- | --- |
| `wilbur dining` / `Wilbur Dining` | 0 rows | No Results | `srch1` matches the typed text as one exact substring, and the name has " - " in it |
| `wilbur` | 22 rows, 06-400K **21st** | first 20 (or 10/15), no Dining | the module cut the list at the project's result count (max 20) in the API's arbitrary order |
| `dining` | 17 rows, 06-400K **16th** | only at result count 20 | same cut |
| `wilbur - dining`, `06-400k` | 1 row | WILBUR - DINING | exact name or code: the only ways that worked |

Evidence (dev Locations API on 2026-12-17, via the module's own credentials; prod data and order may differ, but
the exact-substring matching does not depend on the data):

```
GET locations/all?srch1=wilbur+dining       -> 200, total 0
GET locations/all?srch1=wilbur+-+dining     -> 200, total 1   06-400K WILBUR - DINING
GET locations/all?srch1=wilbur              -> 200, total 22  (06-400K at position 21)
GET locations/all?srch1=WILBUR              -> 200, total 0   (case-sensitive; the module lower-cases)
GET locations/all?srch1=wilbur&srch2=dining -> 400            (no second search term to lean on)
```

Other API facts that shaped the fix:

- `srch1` also matches aliases and the street: "cancer center" finds 07-317 ADVANCED MEDICINE CENTER through its
  alias; "escondido" finds the Wilbur houses through "658 ESCONDIDO RD".
- A single word returns few rows (center 127, escondido 164, hall 59), well under the module's `perPage=1000`.

REDCap core (`DataEntry/web_service_auto_suggest.php`) shows the provider's results as returned, so the module's
cut was the only one.

## Fix

New `models/BuildingSearch.php` (no REDCap dependencies), called from `LBRE::searchOntology()` for buildings:

1. **Search:** query the typed phrase first, exactly as before. If the phrase has several words and returned
   fewer rows than the result count, also query the longest word and add the rows that contain **every** word
   (any order) in their id, name, aliases or street. A row that contains the phrase contains every word, so
   nothing the phrase query found is lost. Words are split on whitespace only, so `06-400k` stays whole, and a lone
   `-` is dropped.
2. **Rank before the cut:** exact id/name, then name starts with the term, then every word starts a word of the
   name, then the words are in the name, then the whole phrase is in an alias/street, then the rest; alphabetical
   inside each tier. "wilbur" now shows WILBUR - DINING 4th.
3. The `manual/buildings.php` filter uses the same every-word match.

Rooms are unchanged (same API call, order and cut), apart from a guard against a non-array reply.

API calls: one per single-word search, as before. A multi-word search rarely fills a 10-20 row list, so in
practice it makes two calls (phrase + longest word) per keystroke after the first word.

## Tests

- **Unit:** `php tests/BuildingSearchTest.php`, 30 checks. A fake API with the dev API's matching rules runs on a
  fixture of 217 buildings (only public fields: id, name, aliases, street). Control checks show the old flow
  hides 06-400K.
- **E2E:** `e2e/building-search.js <pid> [--mobile]` types the terms into a buildings field on an unsaved new
  record in local PID 356 (LBRE TEST, result count 20).

| Run | Desktop | iPhone 13 |
| --- | --- | --- |
| Before the fix (installed v9.9.9) | 9 passed, 6 failed: the 5 new cases and the pick step fail ("wilbur dining" No Results; "wilbur" 20 rows, no Dining); the 5 "worked before" cases pass | same |
| After the fix | 15/15 | 15/15 |
| `e2e/lbre-lookup.js lookup 356` (buildings + rooms + save/reload regression) | 17/17 | 17/17 |

After the fix: "wilbur dining", "Wilbur Dining", "dining wilbur" → WILBUR - DINING (#1); "wilbur" → #4 of 20;
"wilbur d" → #1; picking it stores `06-400K` and shows `WILBUR - DINING`. "clark center", "cancer center",
"ps 6" and "06-400k" still find their building first or second.

`e2e/lbre-lookup.js` now reads the REDCap folder from `REDCAP_VERSION_DIR` (default `redcap_v17.6.7`; it was
hard-coded to the old `redcap_v17.5.9`).

## How the fixed code was run locally

REDCap derives a module's prefix and version from its real folder path, so a symlink to the worktree fails with
"You must specify a prefix!". After the symlink was replaced by a real copy, the web server kept failing for that
folder name: a cache in the container held the old resolved path (not pinned down: opcache or the Docker file
sharing layer). What worked: copy the worktree to a never-used folder name, point the module's `version`
system setting at it, run, then restore:

```sh
rsync -a --exclude .git --exclude e2e/shots <worktree>/ ../lbre_ontology_v9.9.11/
# redcap_external_module_settings: lbre_ontology 'version' (project_id NULL) v9.9.9 -> v9.9.11, run, then back
```

Local state was restored afterwards (version v9.9.9, copy removed, e2e admin user torn down).

## Prod

Code-only change: no project settings, data dictionary or API changes. After review and merge, deploy the new
module version through the usual EM release process. Until then, the workaround is to type the name as LBRE has
it, `wilbur - dining`, or the code `06-400K`.

## Found, not fixed (separate issues)

1. **Room filter broken on surveys on REDCap 17.6.x (existed before this change).** On 17.6.7 the survey page's
   autocomplete `source` is a function (core POSTs with `surveyOperationBody`), not a URL. `scripts/override.js`
   builds `` `${baseSourceField}&clientFilter=${buildingID}` ``, which turns it into function text, so jQuery
   requests a nonsense URL (403) and room search on a survey shows nothing. Data entry forms still get a URL string
   and work. Reproduced on the original v9.9.9 code with `e2e/lbre-lookup.js survey 356 --mobile` (3 room checks
   fail, same as with the fix). Prod is on 17.5.x, where this passed on 2026-11-11, so it will appear when prod
   moves to 17.6.x. A likely fix: append `clientFilter` in a `$.ajaxPrefilter` for that field's auto-suggest
   request instead of rewriting `source`.
2. **Building codes shown shortened.** `override.js` `truncateRoomID()` runs on every autocomplete list, buildings
   included, so 06-400K shows as `[400K]` and 40-PS6 as `[PS6]`. Meant for room IDs. The stored value is correct.
3. **Mobile layout (REDCap core, seen 2026-11-11):** the suggestion list runs past the right edge of a phone screen,
   and in the PI's three-column table the chosen label is cut off ("WILBUR - D…").
4. Room results are still cut at the result count in API order: same pattern, but no report of a missing room.
