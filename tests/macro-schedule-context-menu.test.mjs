// Macro Schedule Editor: 右クリックメニュー(編集、子の追加、折りたたみ、複製、強調表示、削除)とキーボード操作
import { chromium } from 'playwright-core';
import http from 'node:http';
import { appHtml, outDir } from './helpers.mjs';

setTimeout(() => { console.log('WATCHDOG'); process.exit(3); }, 70000);
process.on('unhandledRejection', (e) => { console.log('REJECT', String(e).slice(0, 500)); process.exit(2); });
const OUT = outDir('macro-schedule-context-menu');
const html = appHtml('macro-schedule-editor');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const O = `http://127.0.0.1:${srv.address().port}`;
const b = await chromium.launch({ channel: 'chrome', headless: true });
const page = await (await b.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
await page.addInitScript(() => { const dir = () => navigator.storage.getDirectory(); window.showSaveFilePicker = async (o) => (await dir()).getFileHandle(window.__saveName || o.suggestedName, { create: true }); });
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('ok  ', n); } else { fail++; console.log('FAIL', n, x); } };
const T = (f, a) => page.evaluate(f, a);

await page.goto(O);
await page.waitForSelector('.tab');
const tasks = [
  { level: 1, name: 'G', start: '2026-04', end: '2026-11', highlight: false },
  { level: 2, name: '設計', start: '2026-04', end: '2026-06', highlight: true, color: 'blue' },
  { level: 2, name: '開発', start: '2026-07', end: '2026-11', highlight: false, collapsed: true },
  { level: 3, name: '実装', start: '2026-07', end: '2026-09', highlight: false },
  { level: 3, name: '試験', start: '2026-10', end: '2026-11', highlight: false },
  { type: 'milestone', level: 2, name: '承認', date: '2026-06-30', highlight: false, color: 'green' },
  { level: 1, name: '孤立', start: '2026-04', end: '2026-05', highlight: false },
];
await page.setInputFiles('#fileInput', { name: 'a.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ version: 3, tasks })) });
await page.waitForSelector('tbody .name');
const names = () => page.$$eval('tbody .name', (e) => e.map((x) => x.textContent).join(' '));
const menu = () => page.$$eval('#ctx button', (e) => e.map((x) => x.textContent).join(','));
const row = (n) => `tbody tr:has(.name:text-is("${n}"))`;
ok('start', await names() === 'G 設計 開発 承認 孤立', await names());

await page.click(`${row('設計')} .bar`, { button: 'right' });
await page.waitForSelector('#ctx');
ok('leaf menu', await menu() === '編集,子タスクを追加,子マイルストーンを追加,複製,強調表示を解除,タスクを削除', await menu());
ok('menu title', (await page.textContent('#ctx .ctx-title')) === '設計');
ok('first item focused', await T(() => document.activeElement.textContent === '編集'));
await page.click('#ctx button:has-text("複製")');
ok('menu closed', await page.$('#ctx') === null);
ok('copy right after the original', await names() === 'G 設計 設計 のコピー 開発 承認 孤立', await names());
const cp = await T(() => { const b = [...document.querySelectorAll('#gantt .bar')][1]; return { style: b.style.backgroundColor, hi: b.classList.contains('hi'), period: b.closest('tr').querySelector('.period').textContent }; });
ok('copy keeps props', cp.style === 'rgb(42, 112, 200)' && cp.hi && cp.period === '2026/04 – 2026/06', JSON.stringify(cp));
ok('flash', await page.$('tr.added') !== null);
ok('dirty', (await page.textContent('#status')).includes('未保存'));

await page.click(`${row('承認')} .ms`, { button: 'right' });
ok('milestone menu has no child items', await menu() === '編集,複製,強調表示する,マイルストーンを削除', await menu());
await page.click('#ctx button:has-text("複製")');
ok('milestone copy', (await names()).includes('承認 承認 のコピー'), await names());
ok('ms copy color', await page.$eval(`${row('承認 のコピー')} .ms`, (e) => e.style.backgroundColor) === 'rgb(46, 158, 91)');

// 折りたたんだ行の中の矢羽は、その子のメニューになる
await page.click(`${row('開発')} .bar:text-is("実装")`, { button: 'right' });
ok('arrow in collapsed row opens the child menu', (await page.textContent('#ctx .ctx-title')) === '実装' && await menu() === '編集,複製,強調表示する,タスクを削除', await menu());
await page.click('#ctx button:has-text("複製")');
ok('child copy appears in the same collapsed row', (await page.$$eval(`${row('開発')} .bar`, (e) => e.map((x) => x.textContent))).join() === '実装,実装 のコピー,試験');
await page.click(`${row('開発')} th`, { button: 'right' });
ok('parent menu', await menu() === '編集,子タスクを追加,子マイルストーンを追加,展開する,複製,強調表示する,タスクを子タスクごと削除', await menu());
await page.click('#ctx button:has-text("展開する")');
ok('expand from menu', (await names()).includes('開発 実装 実装 のコピー 試験'), await names());
await page.click(`${row('開発')} th`, { button: 'right' });
await page.click('#ctx button:has-text("折りたたむ")');
ok('collapse from menu', !(await names()).includes('実装'));
await page.click(`${row('開発')} th`, { button: 'right' });
await page.click('#ctx button:has-text("複製")');
ok('parent copied with its children', (await names()).includes('開発 のコピー') && (await page.$$(`${row('開発 のコピー')} .bar`)).length === 3, await names());

// 子の追加
await page.click(`${row('孤立')} th`, { button: 'right' });
await page.click('#ctx button:has-text("子タスクを追加")');
await page.waitForSelector('#taskDlg[open]');
ok('add child preselects parent', (await page.$eval('#fParent', (s) => s.options[s.selectedIndex].text)) === '孤立');
await page.fill('#fName', '子');
await page.click('#fOk');
await page.waitForFunction(() => !document.getElementById('taskDlg').open);
ok('child added under parent', (await names()).endsWith('孤立 子') && await page.$eval(row('子'), (e) => e.classList.contains('lv2')), await names());
await page.click(`${row('孤立')} th`, { button: 'right' });
await page.click('#ctx button:has-text("子マイルストーンを追加")');
await page.waitForSelector('#taskDlg[open]');
ok('add child milestone opens milestone form', await page.$eval('#kMs', (e) => e.checked) && (await page.textContent('#taskTitle')) === 'マイルストーンの追加');
await page.keyboard.press('Escape');

await page.click(`${row('子')} th`, { button: 'right' });
await page.click('#ctx button:has-text("強調表示する")');
ok('toggle highlight', await page.$eval(`${row('子')} .bar`, (e) => e.classList.contains('hi')));
await page.click(`${row('子')} .bar`, { button: 'right' });
await page.click('#ctx button:has-text("編集")');
await page.waitForSelector('#taskDlg[open]');
ok('edit opens', await page.inputValue('#fName') === '子');
await page.keyboard.press('Escape');

// 削除: 親は子ごと
await page.click(`${row('開発 のコピー')} th`, { button: 'right' });
await page.click('#ctx button:has-text("削除")');
await page.waitForSelector('#askDlg[open]');
ok('delete parent asks with child count', (await page.textContent('#askMsg')).includes('子タスク 3 件'), await page.textContent('#askMsg'));
await page.click('#askYes');
await page.waitForTimeout(80);
ok('parent deleted with children', !(await names()).includes('開発 のコピー'));
await page.click(`${row('孤立')} th`, { button: 'right' });
await page.keyboard.press('Escape');
ok('esc closes', await page.$('#ctx') === null);
await page.click(`${row('設計')} .bar`, { button: 'right' });
await page.mouse.click(1200, 650);
ok('outside click closes', await page.$('#ctx') === null);

// キーボード
await page.focus(`${row('設計')} .bar`);
await page.keyboard.press('Shift+F10');
await page.waitForSelector('#ctx', { timeout: 2000 }).then(() => ok('keyboard opens', true)).catch(() => ok('keyboard opens', false));
await page.keyboard.press('Escape');
await page.focus(`${row('承認')} .ms`);
await T(() => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 0, clientY: 0 }); document.activeElement.dispatchEvent(e); });
ok('windows-style key event positions at element', await T(() => { const m = document.getElementById('ctx'); return !!m && parseFloat(m.style.left) > 300; }));
await page.keyboard.press('Escape');
await page.focus(`${row('設計')} .bar`);
await page.keyboard.press('Shift+F10');
await page.waitForSelector('#ctx');
await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
ok('arrow moves', await T(() => document.activeElement.textContent === '複製'));
await page.keyboard.press('Enter');
ok('enter runs & numbered name', (await names()).includes('設計 のコピー 2'), await names());
await page.mouse.move(640, 400);
await page.click(`${row('開発')} th`, { button: 'right' });
await page.screenshot({ path: OUT + '/menu.png' });
await page.keyboard.press('Escape');

await T(() => { window.__saveName = 'c.json'; });
await page.click('#saveAs');
await page.waitForSelector('#status.saved');
const j = await T(async () => JSON.parse(await (await (await (await navigator.storage.getDirectory()).getFileHandle('c.json')).getFile()).text()));
const lv = j.tasks.map((t) => `${t.level}:${t.name}`).join(' ');
ok('saved copies with levels', lv === '1:G 2:設計 2:設計 のコピー 2 2:設計 のコピー 2:開発 3:実装 3:実装 のコピー 3:試験 2:承認 2:承認 のコピー 1:孤立 2:子', lv);
await T(() => { window.onbeforeunload = null; window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true); });
console.log('errors', errs);
console.log(`\n${pass} passed, ${fail} failed`);
await b.close().catch(() => {});
process.exit(fail ? 1 : 0);
