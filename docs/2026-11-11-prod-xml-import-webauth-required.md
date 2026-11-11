# Importing a prod project XML locally: `webauth_required` error

Date: 2026-11-11. Project: LBRE TEST (prod export `LBRETEST_2026-11-11_1102.REDCap.xml`).

## Symptom

Creating a local project from the prod XML fails with:

```
Unsupported REDCap XML vendor extension attribute: redcap_surveys=>webauth_required
```

## Cause

- Prod and local both run REDCap 17.5.9. The `<redcap:Surveys>` element in the export holds one attribute for
  each column of prod's `redcap_surveys` row (`ODM.php` exports `$Proj->surveys` as-is).
- Prod's `redcap_surveys` table has an extra Stanford-specific column, `webauth_required`. It doesn't exist in stock
  REDCap 17.5.9: the name appears nowhere in `redcap_v17.5.9/` and isn't in the local table.
- `ODM::validateVendorExtensionsForImport()` (`Classes/ODM.php:154`) rejects any attribute that has no matching local
  column, and it stops at the first one it finds.

This has nothing to do with the LBRE module. Any prod project with a survey will fail to import the same way.

## Fix (local only)

Remove the attribute from a copy of the export. Its value is `0` (no WebAuth requirement), so nothing is lost.

```sh
sed 's/ webauth_required="[^"]*"//' IN.REDCap.xml > OUT.local.REDCap.xml
```

After stripping it, every remaining `<redcap:Surveys>` attribute matched a local `redcap_surveys` column. Checked end
to end on 2026-11-11 through the New Project page (`e2e/lbre-lookup.js create`): the unmodified export shows the
error above, and the stripped copy imported as local PID 356.

Alternative: add the column locally (`ALTER TABLE redcap_surveys ADD webauth_required TINYINT(1) NOT NULL DEFAULT 0`)
so future prod exports import unchanged. Not applied; it changes the local core schema.

## After importing

The XML doesn't carry EM settings. To use LBRE on the new project:

1. The module is already enabled system-wide locally. In system settings, the `version` row is what means "enabled
   in the Control Center"; `enabled=false` there only means "not on for every project by default".
2. Enable it on the new project with `project-category` = rooms, buildings (both list flags on) and `result-count` 20,
   matching local PID 202 (`e2e/lbre-lookup.js enable <pid>` does this through the UI).
3. The local settings point at the dev Cognito and dev Locations API. Tokens last 300 s, so most lookups fetch a new
   one.

The module stopping on prod is a separate bug: see `2026-11-11-guzzle8-lowercase-http-method.md`.
