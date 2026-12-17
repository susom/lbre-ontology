// LBRE Ontology E2E on a project built from a prod XML export.
//
//   docker exec redcap_2023_1_web php /var/www/html/modules-local/lbre_ontology_v9.9.9/e2e/e2e-admin-user.php setup
//   NODE_PATH=../proj_mica_v9.9.9/node_modules node e2e/lbre-lookup.js create <stripped.xml>
//   NODE_PATH=../proj_mica_v9.9.9/node_modules node e2e/lbre-lookup.js enable <pid>
//   NODE_PATH=../proj_mica_v9.9.9/node_modules node e2e/lbre-lookup.js lookup <pid> [--mobile]   (data entry, record 1)
//   NODE_PATH=../proj_mica_v9.9.9/node_modules node e2e/lbre-lookup.js survey <pid> [--mobile]   (public survey link)
//   docker exec redcap_2023_1_web php /var/www/html/modules-local/lbre_ontology_v9.9.9/e2e/e2e-admin-user.php teardown
//
// `create` fills in REDCap's New Project page with the XML file, the way a user would.
// `lookup` opens record 1's data entry form and types into testb/testr. Both fields are embedded in a
// descriptive-field table. The script reports what the autocomplete shows and every LBRE request.
const { chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');

const HOST_RULES = 'MAP redcap.local 127.0.0.1';
const BASE = 'http://redcap.local';
const V = process.env.REDCAP_VERSION_DIR || 'redcap_v17.6.7';
const USER = 'e2e_lbre_admin';
const PASS = 'E2eLbreAdmin!2026';
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' - ' + detail : ''}`);
};

async function open(opts = {}) {
  const browser = await chromium.launch({ args: [`--host-resolver-rules=${HOST_RULES}`] });
  const ctx = await browser.newContext(opts.mobile ? { ...devices['iPhone 13'] } : { viewport: { width: 1400, height: 950 } });
  const p = await ctx.newPage();
  p.on('dialog', (d) => d.accept());
  if (opts.anonymous) return { browser, p };
  await p.goto(`${BASE}/${V}/index.php`, { waitUntil: 'domcontentloaded' });
  await p.locator('input[name="username"]').first().fill(USER);
  await p.locator('input[name="password"]').first().fill(PASS);
  await p.locator('#login_btn').first().click();
  await p.waitForLoadState('networkidle');
  check('signed in', (await p.locator('input[name="password"]').count()) === 0);
  return { browser, p };
}

async function create(xml) {
  const { browser, p } = await open();
  await p.goto(`${BASE}/index.php?action=create`, { waitUntil: 'networkidle' });
  await p.fill('#app_title', `LBRE TEST (prod XML ${new Date().toISOString().slice(0, 10)})`);
  await p.selectOption('#purpose', '0');
  await p.check('#project_template_radio2');
  await p.setInputFiles('input[name="odm"]', xml);
  await p.waitForTimeout(1500); // the page reads the file header before it enables Create
  await p.click('#createProjectBtn');
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline && !/pid=\d+/.test(p.url())) {
    await p.waitForTimeout(2000);
    const stillForm = await p.locator('#createProjectBtn').count().catch(() => 1);
    if (!stillForm && !/pid=\d+/.test(p.url())) break;
  }
  const pid = new URL(p.url()).searchParams.get('pid');
  await p.screenshot({ path: `${SHOTS}/create-done.png`, fullPage: true });
  if (!pid) console.log(`  page said: ${(await p.innerText('body').catch(() => '')).replace(/\s+/g, ' ').slice(0, 600)}`);
  check('project created from the XML', /^\d+$/.test(pid || ''), p.url());
  await browser.close();
  console.log(`\nPID=${pid}`);
}

// The query goes in as $0 of the container's shell, so nothing in it is reparsed by a host shell, and the
// password stays in the container's environment.
const sql = (q) => require('child_process').execFileSync('docker', ['exec', 'redcap_2023_1_db', 'sh', '-c',
  'mysql -uredcap -p"$MYSQL_PASSWORD" redcap -N -e "$0" 2>/dev/null', q]).toString().trim();

// Enable on the project and configure it like PID 202, through the project's External Modules page.
async function enable(pid) {
  const { browser, p } = await open();
  await p.goto(`${BASE}/${V}/ExternalModules/manager/project.php?pid=${pid}`, { waitUntil: 'networkidle' });
  const row = p.locator('tr[data-module="lbre_ontology"]');
  if (!(await row.count())) {
    await p.click('#external-modules-enable-modules-button');
    const avail = p.locator('#external-modules-disabled-modal tr[data-module="lbre_ontology"]');
    await avail.waitFor({ timeout: 15000 });
    // Project level: Enable reloads the page straight away. (The Control Center adds a confirm modal.)
    await Promise.all([p.waitForNavigation({ timeout: 20000 }).catch(() => {}), avail.locator('.enable-button').click()]);
    await p.waitForLoadState('networkidle');
    await row.waitFor({ timeout: 20000 });
  }
  check('module listed as enabled on the project', (await row.count()) > 0);

  await row.locator('.external-modules-configure-button').click();
  const modal = p.locator('#external-modules-configure-modal');
  await modal.waitFor({ state: 'visible', timeout: 15000 });
  await p.waitForTimeout(800);
  await p.screenshot({ path: `${SHOTS}/enable-config-open.png`, fullPage: true });
  const selects = () => modal.locator('select[name^="project-category____"]');
  await selects().nth(0).selectOption('rooms');
  if ((await selects().count()) < 2) {
    await modal.locator('tr[field="project-category-list"] .external-modules-add-instance, button.external-modules-add-instance').first().click();
    await p.waitForTimeout(500);
  }
  await selects().nth(1).selectOption('buildings');
  await modal.locator('input[name="result-count"][value="20"]').check();
  await p.screenshot({ path: `${SHOTS}/enable-config-filled.png`, fullPage: true });
  await modal.locator('button.save').click();
  await modal.waitFor({ state: 'hidden', timeout: 15000 });
  await browser.close();

  const rows = sql(`select s.\`key\`, s.value from redcap_external_module_settings s join redcap_external_modules m using(external_module_id) where m.directory_prefix='lbre_ontology' and s.project_id=${Number(pid)} order by s.\`key\``);
  console.log(rows.split('\n').map((l) => '    ' + l).join('\n'));
  check('project-category saved as rooms, buildings', /project-category\t\["rooms","buildings"\]/.test(rows));
  check('result-count saved as 20', /result-count\t20/.test(rows));
  check('enabled on the project', /enabled\ttrue/.test(rows));
}

// Type into one ontology field the way a user does: click the field, type, wait for the list.
async function search(p, field, term, tag) {
  await p.locator(`#${field}-autosuggest-span`).click();
  const box = p.locator(`input#${field}-autosuggest`);
  check(`${field}: search box opens on click`, await box.isVisible());
  // On a saved record REDCap pre-fills the search box with the current label; clear it like a user would.
  await box.fill('');
  await box.pressSequentially(term, { delay: 120 });
  const items = p.locator('ul.ui-autocomplete:visible li');
  await items.first().waitFor({ timeout: 20000 }).catch(() => {});
  const labels = await items.allInnerTexts();
  await p.screenshot({ path: `${SHOTS}/lookup-${tag}-${field}.png`, fullPage: true });
  console.log(`    ${field} "${term}" -> ${labels.length} item(s): ${labels.slice(0, 5).join(' | ')}`);
  return { items, labels };
}

const MANUAL_BUILDINGS = ['07-330', '14-690', '07-335']; // manual/buildings.php: these show even when the API is down
const nowSec = () => Math.floor(Date.now() / 1000);
const maxLogId = () => Number(sql('select coalesce(max(log_event_id),0) from redcap_log_event9') || 0);
const newErrors = (pid, since) => sql(`select left(description,100) from redcap_log_event9 where project_id=${Number(pid)} and log_event_id>${since} and description like 'Error:%'`);
const tokenExpiry = () => Number(sql("select s.value from redcap_external_module_settings s join redcap_external_modules m using(external_module_id) where m.directory_prefix='lbre_ontology' and s.`key`='bearer-expiration' and s.project_id is null") || 0);
const autosuggestValues = (body) => { try { return JSON.parse(body).map((i) => i.value); } catch (e) { return []; } };

// where = 'form' (data entry, record 1) or 'survey' (the public survey link).
async function lookup(pid, where, mobile) {
  const tag = `${where}-${mobile ? 'mobile' : 'desktop'}`;
  const logStart = maxLogId();
  let surveyUrl = '';
  if (where === 'survey') {
    const admin = await open();
    await admin.p.goto(`${BASE}/${V}/Surveys/invite_participants.php?pid=${pid}`, { waitUntil: 'networkidle' });
    surveyUrl = (await admin.p.locator('input#longurl, input[id^="longurl"]').first().inputValue().catch(() => '')).trim();
    await admin.browser.close();
    check('public survey link available from Survey Distribution Tools', /\/surveys\/\?s=\w+/.test(surveyUrl), surveyUrl);
  }
  const { browser, p } = await open({ mobile, anonymous: where === 'survey' });
  const consoleErrors = [], pageErrors = [], ajax = [];
  p.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  p.on('pageerror', (e) => pageErrors.push(String(e.message || e) + (process.env.LBRE_STACK ? '\n' + String(e.stack || '').split('\n').slice(1, 5).join('\n') : '')));
  p.on('response', async (r) => {
    if (!/web_service_auto_suggest/.test(decodeURIComponent(r.url()))) return;
    const body = await r.text().catch(() => '');
    ajax.push({ url: decodeURIComponent(r.url().replace(BASE, '')), status: r.status(), body });
  });

  let url;
  if (where === 'survey') {
    url = surveyUrl.replace(/^https?:\/\/[^/]+/, BASE);
  } else {
    url = `${BASE}/${V}/DataEntry/index.php?pid=${pid}&id=1&page=form_1`;
  }
  await p.goto(url, { waitUntil: 'networkidle' });
  await p.screenshot({ path: `${SHOTS}/lookup-${tag}-page.png`, fullPage: true });

  const state = await p.evaluate(() => ({
    actionTagTable: typeof window.actionTagTable === 'undefined' ? 'undefined' : window.actionTagTable,
    inTable: ['testb', 'testr'].every((f) => !!document.querySelector(`#matrix-tr table [name="${f}"]`)),
    docWidth: document.documentElement.scrollWidth, viewWidth: window.innerWidth,
  }));
  check(`${tag}: override.js loaded (actionTagTable = ${JSON.stringify(state.actionTagTable)})`, state.actionTagTable !== 'undefined');
  check(`${tag}: testb/testr are inside the descriptive-field table`, state.inTable);
  check(`${tag}: no horizontal page scroll`, state.docWidth <= state.viewWidth, `scrollWidth ${state.docWidth}, viewport ${state.viewWidth}`);

  // Buildings: the result must come from the API, not only from manual/buildings.php.
  const b = await search(p, 'testb', process.env.LBRE_BUILDING || 'clark center', tag);
  const bResp = ajax.filter((a) => /field=testb/.test(a.url)).pop();
  const bVals = autosuggestValues(bResp ? bResp.body : '[]');
  check(`${tag}: building search returned API rows`, bVals.some((v) => v !== '__NR__' && !MANUAL_BUILDINGS.includes(v)), bVals.slice(0, 5).join(', '));
  let building = '', buildingLabel = '';
  if (bVals.length && bVals[0] !== '__NR__') {
    const pick = process.env.LBRE_BUILDING_PICK || 'CLARK CENTER';
    const target = b.items.filter({ hasText: pick });
    await ((await target.count()) ? target.first() : b.items.first()).click();
    await p.waitForTimeout(800);
    building = await p.locator('input[name="testb"]').inputValue();
    buildingLabel = await p.locator('#testb-autosuggest-span').inputValue();
    check(`${tag}: picking a building stores its id and shows its name`, !!building && !!buildingLabel, `${building} = ${buildingLabel}`);
  }

  // Rooms: the request must carry the chosen building, and every room must belong to it.
  const r = await search(p, 'testr', process.env.LBRE_ROOM || 'S1', tag);
  const rResp = ajax.filter((a) => /field=testr/.test(a.url)).pop();
  const rVals = autosuggestValues(rResp ? rResp.body : '[]');
  check(`${tag}: room request filtered by the chosen building`, !!rResp && rResp.url.includes(`clientFilter=${building}`), rResp && rResp.url);
  check(`${tag}: room search returned rows`, rVals.length > 0 && rVals[0] !== '__NR__', `${rVals.length} row(s)`);
  check(`${tag}: every room belongs to ${building}`, rVals.length > 0 && rVals.every((v) => v.startsWith(building + '-')), rVals.slice(0, 4).join(', '));
  check(`${tag}: room labels are complete (no empty "- " or "()" parts)`, r.labels.every((l) => !/\(\)|\s-\s*$|^\s*-|\s-\s-/.test(l)), r.labels.slice(0, 3).join(' | '));
  let roomLabel = '';
  if (rVals.length && rVals[0] !== '__NR__') {
    await r.items.first().click();
    await p.waitForTimeout(800);
    roomLabel = await p.locator('#testr-autosuggest-span').inputValue();
    check(`${tag}: picking a room shows its label`, !!roomLabel, roomLabel);
  }
  await p.screenshot({ path: `${SHOTS}/lookup-${tag}-chosen.png`, fullPage: true });

  // Save, then load the record again: the stored labels must come back (getLabelForValue / cache).
  if (where === 'form' && building) {
    await Promise.all([p.waitForNavigation({ timeout: 30000 }), p.locator('#submit-btn-saverecord').first().click()]);
    await p.goto(url, { waitUntil: 'networkidle' });
    const back = { b: await p.locator('#testb-autosuggest-span').inputValue(), r: await p.locator('#testr-autosuggest-span').inputValue() };
    check(`${tag}: after save + reload, labels shown again`, back.b === buildingLabel && back.r === roomLabel, JSON.stringify(back));
    await p.screenshot({ path: `${SHOTS}/lookup-${tag}-reloaded.png`, fullPage: true });
  }
  if (where === 'survey' && building) {
    await Promise.all([p.waitForNavigation({ timeout: 30000 }), p.locator('button[name="submit-btn-saverecord"]').first().click()]);
    const body = await p.innerText('body');
    check(`${tag}: survey submits to the thank-you page`, /Thank you for taking the survey/.test(body));
    await p.screenshot({ path: `${SHOTS}/lookup-${tag}-submitted.png`, fullPage: true });
  }

  const errs = newErrors(pid, logStart);
  check(`${tag}: module logged no errors during the run`, errs === '', errs.split('\n').slice(0, 3).join(' / '));
  check(`${tag}: a fresh bearer token was stored`, tokenExpiry() > nowSec(), new Date(tokenExpiry() * 1000).toISOString());
  console.log('    console errors:', consoleErrors.length ? consoleErrors : 'none');
  // The local-only Instance Indicator EM (the LOCALHOST ribbon) reads `.navbar` offsetHeight, and survey
  // pages have no navbar. It isn't LBRE and isn't on prod, so it's reported, not counted.
  const ribbon = (m) => /reading 'offsetHeight'/.test(m);
  const ignored = pageErrors.filter(ribbon);
  if (ignored.length) console.log(`    ignored ${ignored.length} page error(s) from the local instance_indicator EM`);
  const real = pageErrors.filter((m) => !ribbon(m));
  check(`${tag}: no uncaught page errors`, real.length === 0, real.join(' / '));
  await browser.close();
}

async function main() {
  const [mode, arg] = process.argv.slice(2);
  const mobile = process.argv.includes('--mobile');
  if (mode === 'create') await create(arg);
  else if (mode === 'enable') await enable(arg);
  else if (mode === 'lookup') await lookup(arg, 'form', mobile);
  else if (mode === 'survey') await lookup(arg, 'survey', mobile);
  else { console.error('usage: lbre-lookup.js create <xml> | enable <pid> | lookup <pid> [--mobile] | survey <pid> [--mobile]'); process.exit(2); }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
