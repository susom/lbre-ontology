# LBRE lookups stopped working on REDCap 17.5.9: lowercase HTTP method

Date: 2026-11-11. Reproduced locally on REDCap 17.5.9 (the same version as prod) with PID 356, which was imported from
the prod "LBRE TEST" XML (see `2026-11-11-prod-xml-import-webauth-required.md`).

## What users see

- **Buildings:** searching returns `[__NR__] No Results` for real buildings ("clark", "clark center"). Only the three
  buildings hard-coded in `manual/buildings.php` ever appear.
- **Rooms:** searching only finds the rooms in `manual/rooms.php` (buildings 07-330 / 07-335). These look like real
  results, which hides the outage.
- **No browser errors:** there are no JS errors. The page, override.js, the `@filterby` wiring and fields embedded in
  a descriptive-field table all work.
- **Logging:** each search writes three `Error:` rows to the project log (cut off at 100 characters):
  - `ClientException: Client error: `post https://…amazoncognito.com…` (token)
  - `Error : bearer token not generated correctly`
  - `ClientException: Client error: `get https://lbre…/v1/…` (search)

## Cause

- REDCap 17.5.9 bundles `guzzlehttp/guzzle` 8.3.0 and `guzzlehttp/psr7` 3.2.0.
- psr7 3's changelog says: "Preserve request method casing". `new Request('get', …)->getMethod()` now returns `'get'`.
  Older versions uppercased the method.
- The module passes the method in lowercase: `createRequest('post', …)` for the token and
  `createRequest("get", …)` for searches. Both go to `Client::createRequest`, which calls `parent::request($method, …)`.
- HTTP methods are case-sensitive, so the request line goes out as `post /oauth2/token`. The LBRE auth and API servers
  answer with an HTML `400 Bad Request`.

The probe proves it (same client, headers, body and credentials; only the case of the method changes):

```
token  request('post') -> 400        search request('get') -> 400
token  request('POST') -> 200        search request('GET') -> 200
```

Credentials, URLs and the API itself are fine.

## Fix

`models/Client.php`, `createRequest()`:

```php
$response = parent::request(strtoupper($method), $uri, $requestOptions);
```

This covers both call sites. Not committed yet.

## Verification (Playwright, `e2e/lbre-lookup.js`)

- **Coverage:** data entry (record 1) and the public survey link, each on desktop (1400×950) and iPhone 13: 70/70
  checks pass.
- **The checks can only pass if the live API answered:**
  - no new `Error:` log rows during the run;
  - a fresh bearer token is stored;
  - the building search returns rows that aren't in `manual/buildings.php`;
  - the room request carries `clientFilter=<chosen building>`, and every returned room ID starts with that building.
- **Also covered:** labels are complete, they show again after save and reload, and the survey reaches its thank-you
  page.
- **Without the fix:** the same spec fails 4 checks (no API buildings, logged 400s, no new token).
- **One error ignored:** a page error on survey pages comes from the local-only `instance_indicator` EM (the LOCALHOST
  ribbon reads `.navbar`, and survey pages have none). The spec reports it but doesn't count it.

### Seen but not fixed (REDCap core, existed before)

- **Mobile dropdown overflow:** with long room labels, the jQuery UI suggestion list runs past the right edge of the
  phone screen, so the page scrolls sideways while the list is open.
- **Cut-off labels:** in the PI's three-column descriptive table, chosen labels and codes are cut off on a phone
  ("CLARK CE…", "(S146) FO…").

## Same pattern elsewhere

`snapdx_client_v9.9.9/src/Client.php` passes lowercase `'post'`/`'get'` straight to `GuzzleHttp\Client::request()`.
It probably breaks the same way on 17.5.9, depending on how strict its API server is. Not checked or changed.

## Running it

```sh
docker exec redcap_2023_1_web php /var/www/html/modules-local/lbre_ontology_v9.9.9/e2e/e2e-admin-user.php setup
NODE_PATH=../proj_mica_v9.9.9/node_modules node e2e/lbre-lookup.js create <stripped.xml>   # prints PID
NODE_PATH=../proj_mica_v9.9.9/node_modules node e2e/lbre-lookup.js enable <pid>
NODE_PATH=../proj_mica_v9.9.9/node_modules node e2e/lbre-lookup.js lookup <pid> [--mobile]
NODE_PATH=../proj_mica_v9.9.9/node_modules node e2e/lbre-lookup.js survey <pid> [--mobile]
docker exec redcap_2023_1_web php /var/www/html/modules-local/lbre_ontology_v9.9.9/e2e/e2e-admin-user.php teardown
```

`LBRE_BUILDING`, `LBRE_BUILDING_PICK` and `LBRE_ROOM` override the search terms (defaults: "clark center", CLARK CENTER,
"S1"). Most "clark" buildings are apartment blocks with no rooms in the API.

`e2e/probe-api.php` replays the token and search requests from the CLI and prints status codes and bodies, never
credentials or tokens. Every e2e PHP script returns 404 when requested over HTTP.
