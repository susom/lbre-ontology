// RSSD-29520: building search by name. Types search terms into a SIMPLE:buildings field the way a user does
// and checks which buildings the autocomplete list shows.
//
//   docker exec redcap_2023_1_web php /var/www/html/modules-local/lbre_ontology_v9.9.9/e2e/e2e-admin-user.php setup
//   NODE_PATH=../proj_mica_v9.9.9/node_modules node e2e/building-search.js <pid> [--mobile]
//   docker exec redcap_2023_1_web php /var/www/html/modules-local/lbre_ontology_v9.9.9/e2e/e2e-admin-user.php teardown
//
// <pid> must have the module on with project-category "buildings" and a SIMPLE:buildings field (LBRE_FIELD,
// default testb on form LBRE_FORM, default form_1, which matches local PID 356). The form is opened for a new
// record id and never saved, so no record data is read or written.
//
// The expectations below come from the dev Locations API (2026-12-17). WILBUR - DINING (06-400K) is the
// building from the ticket: the API returns it 21st of 22 for "wilbur", and returns nothing for "wilbur dining".
const { chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.LBRE_BASE || 'http://redcap.local';
const V = process.env.REDCAP_VERSION_DIR || 'redcap_v17.6.7';
const USER = 'e2e_lbre_admin';
const PASS = 'E2eLbreAdmin!2026';
const FIELD = process.env.LBRE_FIELD || 'testb';
const FORM = process.env.LBRE_FORM || 'form_1';
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

// [what the user types, building id that must be in the reply, why]. The visible row is matched on the name:
// scripts/override.js shortens every code in the list to its last segment (06-400K shows as [400K]).
const NAMES = {"06-400K": "WILBUR - DINING", "07-340": "CLARK CENTER", "07-317": "ADVANCED MEDICINE CENTER", "06-440": "WILBUR FIELD GARAGE"};
const CASES = [
  ['wilbur dining', '06-400K', 'the ticket: words typed without the " - " from the official name'],
  ['Wilbur Dining', '06-400K', 'same, typed with capitals'],
  ['wilbur', '06-400K', 'one word: 22 API matches, more than the result count'],
  ['wilbur d', '06-400K', 'mid-typing'],
  ['dining wilbur', '06-400K', 'words in another order'],
  ['wilbur - dining', '06-400K', 'the official name (worked before)'],
  ['06-400k', '06-400K', 'the building code (worked before)'],
  ['clark center', '07-340', 'regression: multi-word name that the API matches as typed'],
  ['cancer center', '07-317', 'regression: match on a building alias'],
  ['ps 6', '06-440', 'regression: match on a short alias'],
];

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' - ' + detail : ''}`);
};

async function main() {
  const pid = process.argv[2];
  const mobile = process.argv.includes('--mobile');
  if (!/^\d+$/.test(pid || '')) { console.error('usage: building-search.js <pid> [--mobile]'); process.exit(2); }
  const tag = mobile ? 'mobile' : 'desktop';

  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP redcap.local 127.0.0.1'] });
  const ctx = await browser.newContext(mobile ? { ...devices['iPhone 13'] } : { viewport: { width: 1400, height: 950 } });
  const p = await ctx.newPage();
  const pageErrors = [];
  p.on('pageerror', (e) => pageErrors.push(String(e.message || e)));

  await p.goto(`${BASE}/${V}/index.php`, { waitUntil: 'domcontentloaded' });
  await p.locator('input[name="username"]').first().fill(USER);
  await p.locator('input[name="password"]').first().fill(PASS);
  await p.locator('#login_btn').first().click();
  await p.waitForLoadState('networkidle');
  check(`${tag}: signed in`, (await p.locator('input[name="password"]').count()) === 0);

  const newId = `e2e-rssd29520-${Date.now()}`;
  await p.goto(`${BASE}/${V}/DataEntry/index.php?pid=${pid}&id=${newId}&page=${FORM}`, { waitUntil: 'networkidle' });
  check(`${tag}: ${FIELD} is on the form`, (await p.locator(`#${FIELD}-autosuggest-span`).count()) > 0);

  // REDCap shows a read-only label until the field is clicked, then swaps in the search box. After a search the
  // box stays open, so only click the label when the box is hidden.
  const openBox = async () => {
    const b = p.locator(`input#${FIELD}-autosuggest`);
    if (!(await b.isVisible())) await p.locator(`#${FIELD}-autosuggest-span`).click();
    return b;
  };

  for (const [term, want, why] of CASES) {
    const box = await openBox();
    await box.fill('');
    // Wait for the request carrying the whole term, so a reply to an earlier keystroke isn't read by mistake.
    const reply = p.waitForResponse((r) => {
      if (!/web_service_auto_suggest/.test(r.url())) return false;
      return new URL(r.url()).searchParams.get('term') === term;
    }, { timeout: 30000 });
    await box.pressSequentially(term, { delay: 90 });
    const r = await reply.catch(() => null);
    let values = [];
    try { values = (await r.json()).map((i) => i.value); } catch (e) { /* no reply or not JSON */ }
    const items = p.locator('ul.ui-autocomplete:visible li');
    await items.first().waitFor({ timeout: 10000 }).catch(() => {});
    const labels = await items.allInnerTexts();
    const shown = labels.some((l) => l.includes(NAMES[want]));
    const pos = values.indexOf(want);
    check(`${tag}: "${term}" lists ${want} (${why})`, shown && pos >= 0,
      `${values.length} row(s)${pos >= 0 ? `, ${want} at #${pos + 1}` : ''}; first: ${labels.slice(0, 3).join(' | ')}`);
    if (term === 'wilbur dining') await p.screenshot({ path: `${SHOTS}/rssd29520-${tag}-wilbur-dining.png`, fullPage: false });
    if (term === 'wilbur') await p.screenshot({ path: `${SHOTS}/rssd29520-${tag}-wilbur.png`, fullPage: false });
    await box.press('Escape');
  }

  // Pick the building from the ticket the way a user would: type the words, click the row.
  const box = await openBox();
  await box.fill('');
  await box.pressSequentially('wilbur dining', { delay: 90 });
  const row = p.locator('ul.ui-autocomplete:visible li', { hasText: 'WILBUR - DINING' });
  await row.first().waitFor({ timeout: 20000 }).catch(() => {});
  if (await row.count()) {
    await row.first().click();
    await p.waitForTimeout(800);
  }
  const stored = await p.locator(`input[name="${FIELD}"]`).inputValue();
  const label = await p.locator(`#${FIELD}-autosuggest-span`).inputValue();
  check(`${tag}: picking it stores 06-400K and shows WILBUR - DINING`, stored === '06-400K' && /WILBUR - DINING/.test(label), `${stored} = ${label}`);
  const widths = await p.evaluate(() => ({ doc: document.documentElement.scrollWidth, view: window.innerWidth }));
  check(`${tag}: no horizontal page scroll`, widths.doc <= widths.view, `scrollWidth ${widths.doc}, viewport ${widths.view}`);
  await p.screenshot({ path: `${SHOTS}/rssd29520-${tag}-picked.png`, fullPage: false });

  // The local-only instance_indicator EM (LOCALHOST ribbon) can throw on some pages; it isn't LBRE.
  const real = pageErrors.filter((m) => !/reading 'offsetHeight'/.test(m));
  check(`${tag}: no uncaught page errors`, real.length === 0, real.join(' / '));

  // Leave the unsaved form without saving.
  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
