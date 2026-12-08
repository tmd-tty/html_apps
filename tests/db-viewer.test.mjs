// DB Viewer: PowerShell のサーバーを sqlplus の代わり(fixtures/mock-sqlplus.py)で起動し、画面を Chrome で操作して確かめる。
// PowerShell(pwsh)がない環境では省略する。場所は環境変数 PWSH でも指定できる。
import { chromium } from 'playwright-core';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(dir, '..', 'db-viewer', 'db-viewer.ps1');
const MOCK = path.join(dir, 'fixtures', 'mock-sqlplus.py');
const pwsh = process.env.PWSH || (spawnSync('which', ['pwsh'], { encoding: 'utf8' }).stdout || '').trim();
if (!pwsh || !fs.existsSync(pwsh)) { console.log('pwsh が見つからないため省略しました'); console.log('\n0 passed, 0 failed'); process.exit(0); }
fs.chmodSync(MOCK, 0o755);

setTimeout(() => { console.log('WATCHDOG'); process.exit(3); }, 170000);
process.on('unhandledRejection', (e) => { console.log('REJECT', String(e).slice(0, 500)); process.exit(2); });

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('ok  ', n); } else { fail++; console.log('FAIL', n, x); } };

/** サーバーを起動し、表示された URL を返す */
async function start(extraEnv = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dbv-'));
  const env = { ...process.env, APPDATA: home, MOCK_SQLPLUS_LOG: path.join(home, 'sqlplus.log'), ...extraEnv };
  const proc = spawn(pwsh, ['-NoProfile', '-File', SCRIPT, '-SqlPlus', MOCK, '-NoBrowser'], { env });
  let out = '';
  proc.stdout.on('data', (d) => { out += d; });
  proc.stderr.on('data', (d) => { out += d; });
  for (let i = 0; i < 300 && !/画面: (\S+)/.test(out); i++) await new Promise((r) => setTimeout(r, 100));
  const url = (/画面: (\S+)/.exec(out) || [])[1];
  if (!url) throw new Error('起動しませんでした: ' + out);
  return { proc, url, home, log: () => fs.readFileSync(env.MOCK_SQLPLUS_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)), out: () => out };
}
const exited = (proc, ms = 8000) => new Promise((r) => { if (proc.exitCode != null) return r(true); const t = setTimeout(() => r(false), ms); proc.on('exit', () => { clearTimeout(t); r(true); }); });
/** Node から直接リクエストを送る(ヘッダーを自由に付けられる) */
const raw = (port, { method = 'POST', p = '/api/state', headers = {}, body = '{}' } = {}) => new Promise((resolve) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b })); });
  req.on('error', (e) => resolve({ status: 0, body: String(e) }));
  req.end(method === 'POST' ? body : undefined);
});

const srv = await start();
const port = +new URL(srv.url).port, token = new URL(srv.url).hash.slice(3);
ok('listens on 127.0.0.1 with token in URL', /^http:\/\/127\.0\.0\.1:\d+\/#t=[0-9a-f]{64}$/.test(srv.url), srv.url);

// ---- 合言葉と宛先の確認 ----
ok('api without token is rejected', (await raw(port, { headers: { 'Content-Type': 'application/json' } })).status === 403);
ok('api with token works', JSON.parse((await raw(port, { headers: { 'X-Token': token } })).body).ok === true);
ok('wrong Host is rejected (DNS rebinding)', (await raw(port, { headers: { 'X-Token': token, Host: 'evil.example:' + port } })).status === 403);
ok('foreign Origin is rejected', (await raw(port, { headers: { 'X-Token': token, Origin: 'https://evil.example' } })).status === 403);
ok('GET api is rejected', (await raw(port, { method: 'GET', headers: { 'X-Token': token } })).status === 405);
const page0 = await raw(port, { method: 'GET', p: '/' });
ok('page served with CSP header', page0.status === 200 && /connect-src 'self'/.test(page0.headers['content-security-policy']) && /default-src 'none'/.test(page0.headers['content-security-policy']));
ok('page has CSP meta first in head', /<head>\s*<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'self'; form-action 'none'; base-uri 'none'">/.test(page0.body));
ok('page has no external URLs', !/https?:\/\/(?!www\.w3\.org)/.test(page0.body.replace(/xmlns='http:\/\/www\.w3\.org\/2000\/svg'/g, '')));

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: `http://127.0.0.1:${port}` });
const page = await ctx.newPage();
const reqs = [], errs = [];
page.on('request', (r) => { if (!/^(data|blob):/.test(r.url())) reqs.push(r.url()); });
page.on('pageerror', (e) => errs.push(e.message));
await page.goto(srv.url);
await page.waitForSelector('#login:not([hidden])');
ok('token removed from address bar', !page.url().includes('#t='));
ok('sqlplus found, no warning', await page.$eval('#sqlplusWarn', (e) => e.hidden));

// ---- 接続 ----
await page.fill('#cUser', 'scott');
await page.fill('#cPass', 'wrong');
await page.fill('#cConn', 'dbserver:1521/ORCLPDB');
await page.click('#btnConnect');
await page.waitForSelector('#loginErr:not([hidden])');
ok('wrong password shows ORA-01017', (await page.textContent('#loginErr')).includes('ORA-01017'));
await page.fill('#cPass', 'tiger"x');
await page.click('#btnConnect');
await page.waitForFunction(() => document.querySelector('#loginErr').textContent.includes('"'));
ok('password with quote rejected', true);
await page.fill('#cPass', 'ti ger@1');
await page.fill('#cName', '販売(参照用)');
await page.click('#btnConnect');
await page.waitForSelector('#app:not([hidden])');
ok('connected and header shows user', (await page.textContent('#connInfo')).includes('SCOTT') && (await page.textContent('#connInfo')).includes('dbserver:1521/ORCLPDB'));
const logs = srv.log();
ok('sqlplus started with -S /nolog only (no password on command line)', logs.every((l) => l.argv.join(' ') === '-S /nolog'), JSON.stringify(logs[0].argv));
ok('password passed on stdin, NLS_LANG is UTF-8', logs.at(-1).script.includes('CONNECT scott/"ti ger@1"@dbserver:1521/ORCLPDB') && logs.at(-1).nls === 'JAPANESE_JAPAN.AL32UTF8');
ok('script disables substitution and stops on error', /SET DEFINE OFF/.test(logs.at(-1).script) && /WHENEVER SQLERROR EXIT 1/.test(logs.at(-1).script));
const cfg = JSON.parse(fs.readFileSync(path.join(srv.home, 'html_apps', 'db-viewer', 'settings.json'), 'utf8'));
ok('profile saved without password', cfg.profiles.length === 1 && cfg.profiles[0].name === '販売(参照用)' && cfg.profiles[0].user === 'scott' && !JSON.stringify(cfg).includes('ti ger'), JSON.stringify(cfg));
await page.waitForSelector('.trow');
ok('schemas listed and own schema selected', await page.$eval('#schema', (s) => s.value === 'SCOTT' && [...s.options].map((o) => o.value).join() === 'HR,SCOTT'));
ok('tables listed with view badge and comments', (await page.$$eval('.trow', (rs) => rs.map((r) => r.textContent).join('|'))) === 'TABLEDEPT部署|TABLEEMP社員|VIEWV_EMP');
await page.fill('#tableFilter', '社員');
ok('table filter by comment', (await page.$$('.trow')).length === 1);
await page.fill('#tableFilter', '');

// ---- テーブル名のコピー ----
const clip = () => page.evaluate(() => navigator.clipboard.readText());
ok('copy button hidden until hover', await page.$eval('.trow[data-name="DEPT"] .tcopy', (b) => getComputedStyle(b).opacity === '0'));
await page.hover('.trow[data-name="DEPT"]');
await page.click('.trow[data-name="DEPT"] .tcopy');
ok('row button copies the table name', (await clip()) === 'DEPT' && (await page.textContent('#toast')).includes('DEPT をコピーしました'));
ok('copying does not open the table', !(await page.$('.trow.sel')) && await page.$eval('#objCopy', (e) => e.hidden));

// ---- テーブルを開く ----
await page.click('.trow[data-name="EMP"]');
await page.waitForSelector('#gridData table');
ok('header copy buttons shown for the open table', await page.$eval('#objCopy', (e) => !e.hidden));
await page.click('#copyName');
ok('copy name from the header', (await clip()) === 'EMP');
await page.click('#copyFull');
ok('copy with schema from the header', (await clip()) === 'SCOTT.EMP');
const head = await page.$$eval('#gridData thead th', (ths) => ths.map((t) => t.textContent));
ok('data grid columns', head.join() === '#,EMPNO,ENAME,HIREDATE,SAL,NOTE,PHOTO', head.join());
ok('100 rows on first page', (await page.$$('#gridData tbody tr')).length === 100);
const cells = await page.$$eval('#gridData tbody tr', (trs) => trs.slice(0, 5).map((tr) => [...tr.children].map((td) => td.textContent)));
ok('csv parsing: quotes, commas, newlines, .5 and NULL', cells[0][4] === '0.5' && cells[1][2] === 'A,"B"' && cells[2][5] === '1行目\n2行目 3' && cells[4][5] === 'NULL' && cells[0][6] === '(BLOB 1 バイト)', JSON.stringify(cells.slice(0, 3)));
ok('numbers right-aligned', await page.$eval('#gridData tbody tr td:nth-child(2)', (td) => td.classList.contains('num')));
let sql = await page.textContent('#genSql');
ok('browse sql orders by primary key and hides BLOB', /ORDER BY "EMPNO"$/.test(sql) && sql.includes(`CASE WHEN "PHOTO" IS NULL THEN NULL ELSE '(BLOB ' || DBMS_LOB.GETLENGTH("PHOTO") || ' バイト)' END AS "PHOTO"`), sql);
ok('page info', (await page.textContent('#dataBar .info')) === '1 – 100 件目');
await page.click('.tab[data-tab="cols"]');
const colRows = await page.$$eval('#gridCols tbody tr', (trs) => trs.map((tr) => [...tr.children].slice(1).map((td) => td.textContent).join('|')));
ok('column definitions', colRows[0] === 'EMPNO|NUMBER(4)|不可|1|社員番号' && colRows[1] === 'ENAME|VARCHAR2(10 CHAR)|可|-|氏名' && colRows[3] === 'SAL|NUMBER(7,2)|可|-|-', colRows.join(' / '));
await page.click('.tab[data-tab="data"]');

// ---- ページ送り・件数・並べ替え ----
await page.click('#dataBar button:has-text("次へ")');
await page.waitForFunction(() => document.querySelector('#dataBar .info').textContent.startsWith('101'));
ok('next page', (await page.$eval('#gridData tbody tr td.rn', (td) => td.textContent)) === '101');
await page.click('#dataBar button:has-text("件数を数える")');
await page.waitForFunction(() => document.querySelector('#dataBar .info').textContent.includes('全 250 件'));
ok('count rows', true);
ok('count sql has no paging columns', srv.log().at(-1).script.includes('SELECT COUNT(*) AS CNT\nFROM "SCOTT"."EMP"\r\n) q__'));
await page.click('#gridData th[data-col="ENAME"]');
await page.waitForFunction(() => document.querySelector('#genSql').textContent.endsWith('ORDER BY "ENAME" ASC'));
await page.waitForSelector('#gridData th[data-col="ENAME"] .ar');
ok('sort by header resets to first page', (await page.textContent('#dataBar .info')).startsWith('1 –') && (await page.textContent('#gridData th[data-col="ENAME"]')).includes('▲'));
await page.click('#gridData th[data-col="ENAME"]');
await page.waitForFunction(() => document.querySelector('#genSql').textContent.endsWith('ORDER BY "ENAME" DESC'));
await page.waitForFunction(() => document.querySelector('#gridData th[data-col="ENAME"] .ar').textContent === '▼');
ok('sort descending', true);
ok('lob columns not sortable', !(await page.$('#gridData th.sortable[data-col="NOTE"]')));
ok('paging uses ROWNUM wrapper', /ROWNUM <= 101\r\n\) WHERE RN__ > 0/.test(srv.log().at(-1).script));

// ---- 絞り込み ----
await page.click('#addFilter');
await page.selectOption('#filterRows .frow:nth-child(1) select.col', 'ENAME');
await page.selectOption('#filterRows .frow:nth-child(1) select.op', 'contains');
await page.fill('#filterRows .frow:nth-child(1) input.val', "O'K_%");
await page.click('#addFilter');
await page.selectOption('#filterRows .frow:nth-child(2) select.col', 'SAL');
await page.selectOption('#filterRows .frow:nth-child(2) select.op', 'ge');
await page.fill('#filterRows .frow:nth-child(2) input.val', 'abc');
await page.click('#applyFilter');
await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('数値'));
ok('invalid number rejected before running', true);
await page.fill('#filterRows .frow:nth-child(2) input.val', '1000');
await page.click('#addFilter');
await page.selectOption('#filterRows .frow:nth-child(3) select.col', 'HIREDATE');
await page.selectOption('#filterRows .frow:nth-child(3) select.op', 'eq');
await page.fill('#filterRows .frow:nth-child(3) input.val', '2026/4/1');
await page.click('#addFilter');
await page.selectOption('#filterRows .frow:nth-child(4) select.col', 'NOTE');
await page.selectOption('#filterRows .frow:nth-child(4) select.op', 'null');
await page.press('#filterRows .frow:nth-child(1) input.val', 'Enter');
await page.waitForFunction(() => document.querySelector('#genSql').textContent.includes('WHERE'));
sql = await page.textContent('#genSql');
ok('filters build escaped where clause', sql.includes(`WHERE ("ENAME" LIKE '%O''K\\_\\%%' ESCAPE '\\')`) && sql.includes(`AND ("SAL" >= 1000)`)
  && sql.includes(`AND (("HIREDATE" >= TO_DATE('2026-04-01 00:00:00', 'YYYY-MM-DD HH24:MI:SS') AND "HIREDATE" < TO_DATE('2026-04-01 00:00:00', 'YYYY-MM-DD HH24:MI:SS') + 1))`)
  && sql.includes(`AND ("NOTE" IS NULL)`), sql);
ok('value hidden for null operator', await page.$eval('#filterRows .frow:nth-child(4) input.val', (i) => i.hidden));
await page.selectOption('#match', 'any');
await page.click('#applyFilter');
await page.waitForFunction(() => document.querySelector('#genSql').textContent.includes('\n   OR '));
ok('match any uses OR', true);
await page.click('#clearFilter');
await page.waitForFunction(() => !document.querySelector('#genSql').textContent.includes('WHERE'));
ok('clear filters', (await page.$$('#filterRows .frow')).length === 0);

// ---- 範囲での絞り込み(yyyymmdd の日付を含む) ----
const f1 = '#filterRows .frow:nth-child(1)';
await page.click('#addFilter');
await page.selectOption(`${f1} select.col`, 'ENAME');
await page.selectOption(`${f1} select.op`, 'ymd');
ok('range shows two inputs with yyyymmdd placeholders', (await page.$$(`${f1} input.val`)).length === 2 && (await page.getAttribute(`${f1} input.val >> nth=0`, 'placeholder')).startsWith('20260401'));
await page.fill(`${f1} input.val >> nth=0`, '2026/4/1');
await page.fill(`${f1} input.val >> nth=1`, '20260430');
await page.click('#applyFilter');
await page.waitForFunction(() => document.querySelector('#genSql').textContent.includes('WHERE'));
ok('yyyymmdd range on a text column compares as text, input normalized', (await page.textContent('#genSql')).includes(`WHERE ("ENAME" >= '20260401' AND "ENAME" <= '20260430')`), await page.textContent('#genSql'));
await page.fill(`${f1} input.val >> nth=0`, '2026/13/01');
await page.click('#applyFilter');
await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('20260401'));
ok('invalid date rejected before running', (await page.textContent('#toast')).includes('「ENAME」の日付'));
await page.selectOption(`${f1} select.col`, 'SAL');
await page.selectOption(`${f1} select.op`, 'ymd');
await page.fill(`${f1} input.val >> nth=0`, '20260401');
await page.fill(`${f1} input.val >> nth=1`, '');
await page.click('#applyFilter');
await page.waitForFunction(() => document.querySelector('#genSql').textContent.includes('"SAL" >='));
ok('yyyymmdd range on a number column, one side only means "from"', (await page.textContent('#genSql')).includes('WHERE ("SAL" >= 20260401)'), await page.textContent('#genSql'));
await page.selectOption(`${f1} select.col`, 'HIREDATE');
await page.selectOption(`${f1} select.op`, 'between');
ok('date columns offer the plain range, not yyyymmdd', !(await page.$$eval(`${f1} select.op option`, (o) => o.map((x) => x.value))).includes('ymd'));
await page.fill(`${f1} input.val >> nth=0`, '2026-04-01');
await page.fill(`${f1} input.val >> nth=1`, '2026-04-30');
await page.click('#applyFilter');
await page.waitForFunction(() => document.querySelector('#genSql').textContent.includes('"HIREDATE" <'));
ok('date range includes the whole last day', (await page.textContent('#genSql')).includes(`WHERE ("HIREDATE" >= TO_DATE('2026-04-01 00:00:00', 'YYYY-MM-DD HH24:MI:SS') AND "HIREDATE" < TO_DATE('2026-04-30 00:00:00', 'YYYY-MM-DD HH24:MI:SS') + 1)`), await page.textContent('#genSql'));
await page.selectOption(`${f1} select.col`, 'ENAME');
await page.selectOption(`${f1} select.op`, 'between');
await page.fill(`${f1} input.val >> nth=0`, '');
await page.fill(`${f1} input.val >> nth=1`, "O'K");
await page.click('#applyFilter');
await page.waitForFunction(() => document.querySelector('#genSql').textContent.includes('"ENAME" <='));
ok('plain range on text, "to" only, quotes escaped', (await page.textContent('#genSql')).includes(`WHERE ("ENAME" <= 'O''K')`), await page.textContent('#genSql'));
await page.selectOption(`${f1} select.op`, 'contains');
ok('non-range operators show one input', (await page.$$(`${f1} input.val`)).length === 1);
await page.click('#clearFilter');
await page.waitForFunction(() => !document.querySelector('#genSql').textContent.includes('WHERE'));

// ---- セルの全体表示 ----
await page.dblclick('#gridData tbody tr:nth-child(1) td:nth-child(3)');
await page.waitForSelector('.modal textarea');
ok('double-click shows full value', (await page.$eval('.modal textarea', (t) => t.value)).length > 0);
await page.keyboard.press('Escape');
ok('modal closes', !(await page.$('.modal')));

// ---- CSV に保存 ----
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#dataBar button:has-text("CSV に保存")')]);
const csvPath = path.join(srv.home, 'out.csv');
await dl.saveAs(csvPath);
const csv = fs.readFileSync(csvPath, 'utf8');
ok('csv download: BOM, header, all rows, quoting', csv.startsWith('﻿"EMPNO","ENAME","HIREDATE","SAL","NOTE","PHOTO"\r\n') && csv.includes('"2","A,""B"""') && csv.includes('"1行目\n2行目 3"') && csv.trim().split('\r\n').length === 251 && /^EMP_\d{8}_\d{6}\.csv$/.test(dl.suggestedFilename()), dl.suggestedFilename());

// ---- SQL タブ ----
await page.click('#sqlBox summary');
await page.click('#toSqlTab');
ok('generated sql copied to SQL tab', (await page.inputValue('#sqlText')).startsWith('SELECT "EMPNO"'));
const runSql = async (text) => { await page.fill('#sqlText', text); await page.press('#sqlText', 'Control+Enter'); await page.waitForTimeout(400); await page.waitForSelector('#busy[hidden]', { state: 'attached' }); };
await runSql('SELECT 1 AS X FROM dual;');
ok('select runs, trailing semicolon allowed', (await page.$$eval('#gridSql thead th', (t) => t.map((x) => x.textContent).join())) === '#,X');
const rejects = [
  ['UPDATE emp SET sal = 0', 'SELECT か WITH'],
  ['DELETE FROM emp', 'SELECT か WITH'],
  ['SELECT * FROM emp; DROP TABLE emp', '1つだけ'],
  ['SELECT * FROM emp FOR UPDATE', 'FOR UPDATE'],
  ['SELECT *\n#HOST calc\nFROM emp', '#'],
  ['SELECT *\nFROM emp;\nDROP TABLE x', '1つだけ'],
  ['SELECT * FROM NO_SUCH', 'ORA-00942'],
];
for (const [q, msg] of rejects) {
  await runSql(q);
  const t = await page.textContent('#gridSql');
  ok(`rejected: ${q.split('\n')[0]}`, t.includes(msg), t);
}
await runSql("SELECT 'a;b' AS \"x;y\" FROM dual -- ; ok\n");
ok('semicolons inside literals and comments are allowed', !(await page.textContent('#gridSql')).includes('1つだけ'));
const nRuns = srv.log().length;
await raw(port, { headers: { 'X-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify({ sql: 'UPDATE emp SET sal = 0', offset: 0, limit: 10 }), p: '/api/run' });
ok('server enforces select-only even without the page', srv.log().length === nRuns);

// ---- SQL の保存 ----
const cfgNow = () => JSON.parse(fs.readFileSync(path.join(srv.home, 'html_apps', 'db-viewer', 'settings.json'), 'utf8'));
ok('saved SQL list starts empty', (await page.$$eval('#savedSql option', (o) => o.map((x) => x.textContent).join())) === '(保存した SQL はありません)' && await page.$eval('#delSql', (b) => b.disabled));
await page.fill('#sqlText', 'SELECT 1 AS X\nFROM dual');
await page.click('#saveSql');
await page.waitForSelector('.modal input.txt');
await page.fill('.modal input.txt', '確認用');
await page.click('.modal .btn.primary');
await page.waitForFunction(() => document.getElementById('savedSql').value === '確認用');
ok('save with a name: selected in the list and written to the settings file', cfgNow().queries.length === 1 && cfgNow().queries[0].name === '確認用' && cfgNow().queries[0].sql === 'SELECT 1 AS X\nFROM dual', JSON.stringify(cfgNow().queries));
await page.fill('#sqlText', "SELECT 'b' AS Y FROM dual");
await page.focus('#sqlText');
await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+s`);
await page.waitForSelector('.modal input.txt');
ok('Ctrl+S opens the save dialog with the current name', (await page.inputValue('.modal input.txt')) === '確認用');
await page.fill('.modal input.txt', '二つ目');
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.getElementById('savedSql').options.length === 3);
ok('second query saved after the first', cfgNow().queries.map((q) => q.name).join() === '確認用,二つ目');
page.once('dialog', (d) => d.accept());
await page.fill('#sqlText', '入力中のもの');
await page.selectOption('#savedSql', '確認用');
ok('choosing a saved SQL loads it (after confirming)', (await page.inputValue('#sqlText')) === 'SELECT 1 AS X\nFROM dual');
await page.selectOption('#savedSql', '二つ目');
ok('switching between saved SQL needs no confirmation', (await page.inputValue('#sqlText')) === "SELECT 'b' AS Y FROM dual");
await page.press('#sqlText', 'Control+Enter');
await page.waitForTimeout(400);
ok('loaded SQL runs', !(await page.textContent('#gridSql')).includes('ORA-') && (await page.$$('#gridSql table')).length === 1);
await page.fill('#sqlText', "SELECT 'c' FROM dual");
page.once('dialog', (d) => d.accept());
await page.click('#saveSql');
await page.waitForSelector('.modal input.txt');
await page.fill('.modal input.txt', '確認用');
await page.click('.modal .btn.primary');
await page.waitForTimeout(300);
ok('same name overwrites in place after confirming', cfgNow().queries.map((q) => `${q.name}=${q.sql}`).join('|') === "確認用=SELECT 'c' FROM dual|二つ目=SELECT 'b' AS Y FROM dual", JSON.stringify(cfgNow().queries));
await page.click('#saveSql');
await page.waitForSelector('.modal input.txt');
await page.keyboard.press('Escape');
ok('cancel saves nothing', !(await page.$('.modal')) && cfgNow().queries.length === 2);
page.once('dialog', (d) => d.accept());
await page.selectOption('#savedSql', '二つ目');
await page.click('#delSql');
await page.waitForTimeout(300);
ok('delete removes it from the list and the file', cfgNow().queries.map((q) => q.name).join() === '確認用' && (await page.$$eval('#savedSql option', (o) => o.length)) === 2);
ok('server rejects an empty name', JSON.parse((await raw(port, { headers: { 'X-Token': token }, p: '/api/saveQuery', body: JSON.stringify({ name: ' ', sql: 'SELECT 1 FROM dual' }) })).body).ok === false);
ok('profiles kept when saving queries', cfgNow().profiles.length === 1);

// ---- テーマ・切断 ----
const theme0 = await page.evaluate(() => document.documentElement.dataset.theme);
await page.click('#btnTheme');
await page.waitForTimeout(300);
ok('theme saved', JSON.parse(fs.readFileSync(path.join(srv.home, 'html_apps', 'db-viewer', 'settings.json'), 'utf8')).theme === (theme0 === 'dark' ? 'light' : 'dark'));
await page.click('#btnDisconnect');
await page.waitForSelector('#login:not([hidden])');
ok('disconnect returns to login with saved profile', (await page.$eval('#profile', (s) => s.value)) === '販売(参照用)' && (await page.inputValue('#cUser')) === 'scott' && (await page.inputValue('#cPass')) === '');
ok('run after disconnect fails', JSON.parse((await raw(port, { headers: { 'X-Token': token }, p: '/api/run', body: '{"sql":"SELECT 1 FROM dual"}' })).body).ok === false);

// ---- 通信と終了 ----
ok('browser only talked to its own server', reqs.every((u) => u.startsWith(`http://127.0.0.1:${port}/`)), reqs.filter((u) => !u.startsWith(`http://127.0.0.1:${port}/`)).join());
ok('no page errors', errs.length === 0, errs.join(' / '));
page.once('dialog', (d) => d.accept());
await page.click('#btnQuit');
await page.waitForSelector('#ended:not([hidden])');
ok('quit stops PowerShell', await exited(srv.proc));

// ---- 古い sqlplus(CSV 形式なし)では HTML 形式で受け取る ----
const old = await start({ MOCK_NO_CSV: '1', APPDATA: srv.home }); // 同じ設定フォルダで起動し直す
const p2 = await ctx.newPage();
await p2.goto(old.url);
await p2.waitForSelector('#login:not([hidden])');
ok('saved SQL and profiles are read back after a restart', (await p2.$$eval('#savedSql option', (o) => o.map((x) => x.value))).includes('確認用') && (await p2.$$eval('#profile option', (o) => o.map((x) => x.value))).includes('販売(参照用)'));
await p2.fill('#cUser', 'scott'); await p2.fill('#cPass', 'tiger'); await p2.uncheck('#cSave');
await p2.click('#btnConnect');
await p2.waitForSelector('#app:not([hidden])');
await p2.click('.trow[data-name="EMP"]');
await p2.waitForSelector('#gridData table');
const c2 = await p2.$$eval('#gridData tbody tr', (trs) => trs.slice(0, 5).map((tr) => [...tr.children].map((td) => td.textContent)));
ok('html fallback parses the same values', old.log().at(-1).script.includes('SET MARKUP HTML ON') && c2[1][2] === 'A,"B"' && c2[0][4] === '0.5' && c2[4][5] === 'NULL', JSON.stringify(c2.slice(0, 2)));
ok('profile not saved when unchecked', JSON.parse(fs.readFileSync(path.join(srv.home, 'html_apps', 'db-viewer', 'settings.json'), 'utf8')).profiles.length === 1);
old.proc.kill();
await exited(old.proc);

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close().catch(() => {});
process.exit(fail ? 1 : 0);
