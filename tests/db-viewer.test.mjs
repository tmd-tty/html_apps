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

// ---- 履歴と保存した SQL ----
const cfgNow = () => JSON.parse(fs.readFileSync(path.join(srv.home, 'html_apps', 'db-viewer', 'settings.json'), 'utf8'));
const hist = () => page.$$eval('#histList .hrow .hs', (e) => e.map((x) => x.textContent));
const treeRows = () => page.$$eval('#libTree .lrow', (e) => e.map((x) => `${(parseInt(x.style.paddingLeft) - 8) / 16}:${x.classList.contains('folder') ? '[' + x.querySelector('.ln').textContent + ']' : x.querySelector('.ln').textContent}`).join(' '));
ok('only successful runs are kept in the history, newest first', (await hist()).join('|') === `SELECT 'a;b' AS "x;y" FROM dual -- ; ok|SELECT 1 AS X FROM dual;`, (await hist()).join('|'));
await runSql('SELECT 1 AS X FROM dual;');
ok('running the same SQL again moves it to the top without duplicating', (await hist()).join('|') === `SELECT 1 AS X FROM dual;|SELECT 'a;b' AS "x;y" FROM dual -- ; ok`, (await hist()).join('|'));
ok('history saved in the settings file with time', cfgNow().history.length === 2 && !isNaN(Date.parse(cfgNow().history[0].at)));
await page.fill('#sqlText', '');
await page.click('#histList .hrow:nth-child(2) .hs');
ok('clicking a history item loads it into the editor', (await page.inputValue('#sqlText')).startsWith("SELECT 'a;b'"));
ok('library starts empty with a hint', (await page.textContent('#libTree')).includes('履歴の「保存」'));
// フォルダを作る
await page.click('#newFolder');
await page.waitForSelector('.modal input.txt');
await page.fill('.modal input.txt', '月次');
await page.click('.modal .btn.primary');
await page.waitForFunction(() => document.querySelectorAll('#libTree .lrow').length === 1);
ok('new folder at the top level', (await treeRows()) === '0:[月次]');
// 履歴から保存する(フォルダを選ぶ)
await page.hover('#histList .hrow:nth-child(1)');
await page.click('#histList .hrow:nth-child(1) .ib[title="この SQL を保存"]');
await page.waitForSelector('.modal select.sel');
ok('save dialog suggests the first line as the name', (await page.inputValue('.modal input.txt')) === 'SELECT 1 AS X FROM dual;');
await page.fill('.modal input.txt', '件数確認');
await page.selectOption('.modal select.sel', { label: '月次' });
await page.click('.modal .btn.primary');
await page.waitForFunction(() => document.querySelectorAll('#libTree .lrow').length === 2);
ok('saved into the chosen folder, folder opened', (await treeRows()) === '0:[月次] 1:件数確認', await treeRows());
ok('library written as a tree', JSON.stringify(cfgNow().library) === JSON.stringify([{ type: 'folder', name: '月次', open: true, children: [{ type: 'query', name: '件数確認', sql: 'SELECT 1 AS X FROM dual;' }] }]), JSON.stringify(cfgNow().library));
// 入れ子のフォルダ(右クリック)
await page.click('#libTree .lrow.folder', { button: 'right' });
await page.click('#ctx button:has-text("この中に新しいフォルダ")');
await page.waitForSelector('.modal input.txt');
await page.fill('.modal input.txt', '詳細');
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.querySelectorAll('#libTree .lrow').length === 3);
ok('nested folder from the context menu', (await treeRows()) === '0:[月次] 1:件数確認 1:[詳細]', await treeRows());
// ドラッグで移す
const dndTree = (from, to) => page.evaluate(([from, to]) => {
  const rows = [...document.querySelectorAll('#libTree .lrow')], find = (n) => (n ? rows.find((r) => r.querySelector('.ln').textContent === n) : document.getElementById('libTree'));
  const src = find(from), dst = find(to), dt = new DataTransfer();
  const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
  fire(src, 'dragstart'); fire(dst, 'dragover'); fire(dst, 'drop'); fire(src, 'dragend');
}, [from, to]);
await dndTree('件数確認', '詳細');
await page.waitForFunction(() => document.querySelectorAll('#libTree .lrow')[2]?.style.paddingLeft === '40px');
ok('drag a query onto a folder moves it inside', (await treeRows()) === '0:[月次] 1:[詳細] 2:件数確認', await treeRows());
await dndTree('件数確認', null);
await page.waitForFunction(() => document.querySelectorAll('#libTree .lrow')[2]?.style.paddingLeft === '8px');
ok('drop on empty space moves it to the top level', (await treeRows()) === '0:[月次] 1:[詳細] 0:件数確認', await treeRows());
const before = await treeRows();
await dndTree('月次', '詳細');
await page.waitForTimeout(200);
ok('a folder cannot be moved into itself', (await treeRows()) === before);
// 名前の変更と、開く
await page.click('#libTree .lrow:has-text("件数確認")', { button: 'right' });
await page.click('#ctx button:has-text("名前の変更")');
await page.waitForSelector('.modal input.txt');
await page.fill('.modal input.txt', '件数');
await page.keyboard.press('Enter');
await page.waitForFunction(() => [...document.querySelectorAll('#libTree .ln')].some((x) => x.textContent === '件数'));
ok('rename', cfgNow().library.some((n) => n.name === '件数'));
await page.fill('#sqlText', '書きかけの SQL');
page.once('dialog', (d) => d.accept());
await page.click('#libTree .lrow:has-text("件数")');
ok('clicking a saved SQL loads it (asks before replacing unsaved text)', (await page.inputValue('#sqlText')) === 'SELECT 1 AS X FROM dual;' && await page.$eval('#libTree .lrow.sel .ln', (e) => e.textContent) === '件数');
await page.click('#libTree .lrow.folder:has-text("月次") .tw');
await page.waitForFunction(() => document.querySelectorAll('#libTree .lrow').length === 2);
ok('folders open and close', (await treeRows()) === '0:[月次] 0:件数');
// 削除
page.once('dialog', (d) => { ok('delete asks first', d.message().includes('月次')); d.accept(); });
await page.click('#libTree .lrow:has-text("月次")', { button: 'right' });
await page.click('#ctx button:has-text("削除")');
await page.waitForFunction(() => document.querySelectorAll('#libTree .lrow').length === 1);
ok('folder deleted with its contents', JSON.stringify(cfgNow().library.map((n) => n.name)) === '["件数"]');
// 履歴を消す
await page.hover('#histList .hrow:nth-child(2)');
await page.click('#histList .hrow:nth-child(2) .ib[title="履歴から消す"]');
await page.waitForFunction(() => document.querySelectorAll('#histList .hrow').length === 1);
ok('remove one history item', cfgNow().history.length === 1);
// サーバー側の検証
const lib = (library) => raw(port, { headers: { 'X-Token': token }, p: '/api/saveLibrary', body: JSON.stringify({ library }) }).then((r) => JSON.parse(r.body));
let deep = { type: 'query', name: 'q', sql: 'SELECT 1 FROM dual' };
for (let k = 0; k < 9; k++) deep = { type: 'folder', name: `f${k}`, children: [deep] };
ok('server rejects folders deeper than 8', (await lib([deep])).ok === false);
const clean = await lib([{ type: 'query', name: '件数', sql: 'SELECT 1 AS X FROM dual;' }, { type: 'query', name: '', sql: 'x' }, { type: 'evil', name: 'e' }, { type: 'folder', name: '空', children: [] }]);
ok('server drops invalid nodes', clean.ok && JSON.stringify(clean.library.map((n) => n.name)) === '["件数","空"]', JSON.stringify(clean));
await page.click('#clearHist');
ok('profiles kept when saving the library', cfgNow().profiles.length === 1);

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
ok('history and saved SQL are read back after a restart', JSON.parse((await raw(+new URL(old.url).port, { headers: { 'X-Token': new URL(old.url).hash.slice(3) } })).body).library.some((n) => n.name === '件数') && (await p2.$$eval('#profile option', (o) => o.map((x) => x.value))).includes('販売(参照用)'));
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

// ---- 以前の形(フォルダのない一覧)で保存した SQL は、いちばん上に移す ----
const legacyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dbv-legacy-'));
fs.mkdirSync(path.join(legacyHome, 'html_apps', 'db-viewer'), { recursive: true });
fs.writeFileSync(path.join(legacyHome, 'html_apps', 'db-viewer', 'settings.json'), JSON.stringify({ theme: 'light', profiles: [], queries: [{ name: '旧A', sql: 'SELECT 1 FROM dual' }, { name: '旧B', sql: 'SELECT 2 FROM dual' }] }));
const leg = await start({ APPDATA: legacyHome });
const lst = JSON.parse((await raw(+new URL(leg.url).port, { headers: { 'X-Token': new URL(leg.url).hash.slice(3) } })).body);
ok('old saved SQL list becomes top-level items in the library', JSON.stringify(lst.library) === JSON.stringify([{ type: 'query', name: '旧A', sql: 'SELECT 1 FROM dual' }, { type: 'query', name: '旧B', sql: 'SELECT 2 FROM dual' }]) && Array.isArray(lst.history) && lst.history.length === 0, JSON.stringify(lst.library));
leg.proc.kill();
await exited(leg.proc);

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close().catch(() => {});
process.exit(fail ? 1 : 0);
