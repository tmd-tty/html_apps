// Macro Schedule Editor の基本機能: 画面、入力、3階層と折りたたみ、階層の変更、保存と読み込み、タブ、PowerPoint と Excel の出力
import { chromium } from 'playwright-core';
import http from 'node:http';
import { appHtml, outDir, MOD, unzipInPage, badXml } from './helpers.mjs';

setTimeout(() => { console.log('WATCHDOG'); process.exit(3); }, 150000);
process.on('unhandledRejection', (e) => { console.log('REJECT', String(e).slice(0, 500)); process.exit(2); });

const OUT = outDir('macro-schedule-core');
const html = appHtml('macro-schedule-editor');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const O = `http://127.0.0.1:${srv.address().port}`;

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, acceptDownloads: true });
const page = await ctx.newPage();
const reqs = [], errs = [];
page.on('request', (r) => { if (/^https:/.test(r.url())) reqs.push(r.url()); });
page.on('pageerror', (e) => errs.push(e.message));
await ctx.addInitScript(() => {
  window.__x = 0;
  const dir = () => navigator.storage.getDirectory();
  window.showSaveFilePicker = async (o) => (await dir()).getFileHandle(window.__saveName || o.suggestedName, { create: true });
  window.showOpenFilePicker = async () => [await (await dir()).getFileHandle(window.__openName)];
});

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('ok  ', n); } else { fail++; console.log('FAIL', n, x); } };
const T = (f, a) => page.evaluate(f, a);
const put = (n, t) => T(async ([n, t]) => { const h = await (await navigator.storage.getDirectory()).getFileHandle(n, { create: true }); const w = await h.createWritable(); await w.write(t); await w.close(); }, [n, t]);
const read = (n) => T(async (n) => JSON.parse(await (await (await (await navigator.storage.getDirectory()).getFileHandle(n)).getFile()).text()), n);
const openF = async (n) => { await T((n) => { window.__openName = n; }, n); await page.click('#open'); await page.waitForTimeout(150); };
const names = () => page.$$eval('tbody .name', (e) => e.map((x) => x.textContent).join(' '));
const months = () => page.$$eval('thead tr:nth-child(3) th', (e) => e.map((x) => x.textContent));
const row = (n) => `tbody tr:has(.name:text-is("${n}"))`;
const per = (n) => page.textContent(`${row(n)} .period`);
const cls = (n) => page.$eval(row(n), (e) => e.className);
const captions = (n) => page.$$eval(`${row(n)} .bar`, (e) => e.map((x) => x.textContent).join(','));
/** 親タスクの選択肢を、名前で選ぶ(字下げの全角空白を除いて比べる) */
const pickParent = (name) => T((name) => { const s = document.getElementById('fParent'); s.value = [...s.options].find((o) => o.text.trim() === name).value; }, name);
const parentOptions = () => page.$$eval('#fParent option', (e) => e.map((x) => x.text).join('|'));

await page.goto(O);
await T(() => localStorage.clear());
await page.reload();
await page.waitForSelector('table');
await T(async () => { const r = await navigator.storage.getDirectory(); for await (const [n] of r.entries()) await r.removeEntry(n, { recursive: true }); });

// ---- 画面と入力 ----
ok('dark theme by default', await T(() => document.documentElement.dataset.theme) === 'dark');
ok('15 months when empty', (await months()).length === 15);
const add = async (parent, n, s, e, { hi, ms, date, color } = {}) => {
  await page.click(ms ? '#addMs' : '#add');
  if (parent) await pickParent(parent); else await page.selectOption('#fParent', '');
  await page.fill('#fName', n);
  if (ms) await page.fill('#fDate', date); else { await page.fill('#fStart', s); await page.fill('#fEnd', e); }
  if (hi) await page.check('#fHi');
  if (color) await page.click(`.swatch[title="${color}"]`);
  await page.click('#fOk');
  await page.waitForFunction(() => !document.getElementById('taskDlg').open);
};
await add('', 'フェーズ1', '2026-04', '2026-05');
await add('フェーズ1', '要件定義', '2026-04', '2026-09');
await add('フェーズ1', '基本設計', '2026-08', '2027-02', { hi: true });
await add('', '全体管理', '2026-04', '2028-03');
await add('フェーズ1', '承認', '', '', { ms: true, date: '2026-06-30', color: '緑' });
ok('children placed under parent in order', await names() === 'フェーズ1 要件定義 基本設計 承認 全体管理', await names());
ok('levels and parent styles', (await cls('フェーズ1')).includes('lv1') && (await cls('フェーズ1')).includes('parent') && (await cls('フェーズ1')).includes('top') && (await cls('要件定義')).includes('lv2'));
ok('parent period comes from children', await per('フェーズ1') === '2026/04 – 2027/02', await per('フェーズ1'));
ok('open parent shows summary line', !!(await page.$(`${row('フェーズ1')} .summary`)) && !(await page.$(`${row('フェーズ1')} .bar`)));
ok('calendar grows to 24 months', (await months()).length === 24);
const fy = await page.$$eval('thead tr:nth-child(1) th:not(.corner)', (e) => e.map((x) => `${x.textContent}:${x.colSpan}`).join());
ok('japanese fiscal years', fy === '令和8年度:12,令和9年度:12', fy);
ok('highlight bar', await page.$eval(`${row('基本設計')} .bar`, (e) => e.classList.contains('hi')));
ok('milestone color', await page.$eval(`${row('承認')} .ms`, (e) => e.style.backgroundColor) === 'rgb(46, 158, 91)');
const geo = await T(() => { const b = [...document.querySelectorAll('.bar')][0]; const r = b.getBoundingClientRect(), t = b.closest('td').getBoundingClientRect(); return { l: r.left - t.left, w: r.width }; });
ok('bar geometry', geo.l === 3 && geo.w === 6 * 72 - 6, JSON.stringify(geo));
await page.click('#add'); await page.fill('#fName', 'x'); await page.fill('#fStart', '2027-05'); await page.fill('#fEnd', '2027-01'); await page.click('#fOk');
ok('end before start rejected', (await page.textContent('#fError')).includes('終了月'));
ok('year limited to 4 digits', await page.$eval('#fStart', (e) => e.min === '1927-01' && e.max === '2199-12'));
await page.keyboard.press('Escape');

// 親を編集するときは、期間を入力しない(子から決まる)
await page.click(`${row('フェーズ1')} .name`); await page.waitForSelector('#taskDlg[open]');
ok('parent edit hides period and milestone kind', await page.$eval('#fAuto', (e) => !e.hidden) && await page.$eval('#fMonths', (e) => e.hidden) && await page.$eval('#kMs', (e) => e.disabled));
ok('parent cannot be its own parent', !(await parentOptions()).includes('フェーズ1'), await parentOptions());
await page.keyboard.press('Escape');

// ---- 3階層 ----
await add('基本設計', '詳細設計', '2026-10', '2027-01');
ok('third level', (await cls('詳細設計')).includes('lv3') && (await names()) === 'フェーズ1 要件定義 基本設計 詳細設計 承認 全体管理', await names());
ok('second level becomes parent with own period from child', (await cls('基本設計')).includes('parent') && await per('基本設計') === '2026/10 – 2027/01', await per('基本設計'));
await page.click('#add');
const opts = await parentOptions();
ok('level 3 and milestones cannot be parents', !opts.includes('詳細設計') && !opts.includes('承認') && opts.includes('\u3000基本設計'), opts);
await page.keyboard.press('Escape');
await page.click(`${row('フェーズ1')} .name`); await page.waitForSelector('#taskDlg[open]');
ok('subtree too deep to move under level 2', !(await parentOptions()).includes('要件定義'), await parentOptions());
await page.keyboard.press('Escape');

// ---- 折りたたみ ----
await page.click(`${row('基本設計')} .tg`);
ok('collapsed parent shows direct children as named arrows', (await cls('基本設計')).includes('closed') && await captions('基本設計') === '詳細設計' && !(await names()).includes('詳細設計'), await captions('基本設計'));
await page.click(`${row('フェーズ1')} .tg`);
ok('collapsing level 1 shows child bars, parent span and milestone in one row', await names() === 'フェーズ1 全体管理' && await captions('フェーズ1') === '要件定義,基本設計' && !!(await page.$(`${row('フェーズ1')} .ms`)), `${await names()} / ${await captions('フェーズ1')}`);
ok('child with children drawn as summary arrow', await page.$eval(`${row('フェーズ1')} .bar:text-is("基本設計")`, (e) => e.classList.contains('sum')));
ok('toggle is accessible', await page.$eval(`${row('フェーズ1')} .tg`, (e) => e.getAttribute('aria-expanded') === 'false'));
await page.click('[data-level="3"]');
ok('level 3 button expands all', await names() === 'フェーズ1 要件定義 基本設計 詳細設計 承認 全体管理', await names());
await page.click('[data-level="2"]');
ok('level 2 button folds level 2', await names() === 'フェーズ1 要件定義 基本設計 承認 全体管理' && (await cls('基本設計')).includes('closed'), await names());
await page.click('[data-level="1"]');
ok('level 1 button folds level 1', await names() === 'フェーズ1 全体管理', await names());
await page.click('[data-level="3"]');

// ---- 階層の変更と並べ替え ----
await page.hover(row('全体管理'));
await page.click(`${row('全体管理')} .act:text-is("→")`);
ok('indent makes it the last child of previous sibling', (await cls('全体管理')).includes('lv2') && (await names()).endsWith('承認 全体管理') && await per('フェーズ1') === '2026/04 – 2028/03', await per('フェーズ1'));
await page.hover(row('全体管理'));
await page.click(`${row('全体管理')} .act:text-is("←")`);
ok('outdent moves it back to level 1 after the parent', (await cls('全体管理')).includes('lv1') && (await names()).endsWith('承認 全体管理') && await per('フェーズ1') === '2026/04 – 2027/01', await per('フェーズ1'));
await page.hover(row('要件定義'));
ok('first child cannot indent', await page.$eval(`${row('要件定義')} .act:text-is("→")`, (e) => e.disabled));
await page.click(`${row('要件定義')} .act:text-is("▼")`);
ok('move down swaps with next sibling including its children', await names() === 'フェーズ1 基本設計 詳細設計 要件定義 承認 全体管理', await names());
await page.hover(row('要件定義'));
await page.click(`${row('要件定義')} .act:text-is("▲")`);
ok('move up', await names() === 'フェーズ1 要件定義 基本設計 詳細設計 承認 全体管理', await names());
await page.hover(row('承認'));
ok('milestone can become a child of the previous sibling', await page.$eval(`${row('承認')} .act:text-is("→")`, (e) => !e.disabled));

// ---- ドラッグ ----
const box = await page.locator(`${row('全体管理')} .bar`).boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + 10); await page.mouse.down();
await page.mouse.move(box.x + box.width / 2 + 36, box.y + 10, { steps: 2 }); await page.mouse.move(box.x + box.width / 2 + 72, box.y + 10, { steps: 2 });
await page.mouse.up(); await page.waitForTimeout(400);
ok('drag moves period', await per('全体管理') === '2026/05 – 2028/04', await per('全体管理'));
ok('no dialog after drag', await T(() => !document.getElementById('taskDlg').open));

// ---- 保存と読み込み ----
await page.click(`${row('基本設計')} .tg`);
await T(() => { window.__saveName = 'plan.json'; });
await page.keyboard.press(`${MOD}+s`);
await page.waitForSelector('#status.saved');
ok('saved status visible', /plan\.json に保存しました.*\d+:\d\d:\d\d/.test(await page.textContent('#status')));
const j = await read('plan.json');
const lv = j.tasks.map((t) => `${t.level}${t.collapsed ? 'c' : ''}:${t.name}`).join(' ');
ok('file content: version 3, levels, collapsed, milestone color', j.version === 3 && lv === '1:フェーズ1 2:要件定義 2c:基本設計 3:詳細設計 2:承認 1:全体管理' && j.tasks.some((t) => t.type === 'milestone' && t.color === 'green') && !j.tasks.some((t) => 'group' in t || 'row' in t), lv);
for (const [n, t] of [['bad1.json', '{oops'], ['bad2.json', '{"tasks":[{"name":"a","start":"2026-13","end":"2026-14"}]}'], ['bad3.json', '{"tasks":[{"level":1,"name":"a"}]}']]) {
  await put(n, t); const before = await page.$$eval('.tab', (e) => e.length);
  await openF(n); await page.waitForFunction(() => document.getElementById('toast').textContent);
  ok(`reject ${n}`, await page.$$eval('.tab', (e) => e.length) === before, await page.textContent('#toast'));
  await T(() => { document.getElementById('toast').textContent = ''; });
}
await put('evil.json', JSON.stringify({ tasks: [{ group: '<img src=x onerror=__x=1>', name: '<script>__x=2</script>', start: '2026-01', end: '2026-02', highlight: false }] }));
await openF('evil.json');
ok('xss inert', await T(() => window.__x === 0 && !document.querySelector('tbody img, tbody script')));
ok('opened in new tab', (await page.$$eval('.tab .tn', (e) => e.map((x) => x.textContent))).join() === 'plan.json,evil.json');
await openF('plan.json');
ok('same file switches tab', (await page.$$eval('.tab', (e) => e.length)) === 2 && (await page.textContent('.tab.on')).includes('plan.json'));
ok('collapsed state restored from file', (await cls('基本設計')).includes('closed'));

// ---- 出力(階層ごとの見え方を別々に出す) ----
const dl = async (btn, f) => { const [d] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click(btn)]); await d.saveAs(`${OUT}/${f}`); return d.suggestedFilename(); };
ok('no network before export', reqs.length === 0, reqs.join());
ok('pptx file name', await dl('#pptx', 'plan.pptx') === 'plan.pptx');
ok('only pptxgen fetched', reqs.length === 1 && /pptxgenjs@4\.0\.1/.test(reqs[0]), reqs.join());
const p = await unzipInPage(page, `${OUT}/plan.pptx`);
ok('pptx xml valid', (await badXml(page, p)).length === 0);
const sl = Object.keys(p).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort();
ok('one slide set per level', sl.length === 3 && p['ppt/slides/slide1.xml'].includes('plan(第1階層)') && p['ppt/slides/slide2.xml'].includes('plan(第2階層)') && p['ppt/slides/slide3.xml'].includes('plan(第3階層)'), sl.join());
const s1 = p['ppt/slides/slide1.xml'], s3 = p['ppt/slides/slide3.xml'];
ok('level 1 view puts children in the parent row', s1.includes('name="バー: 要件定義"') && s1.includes('name="バー: 基本設計"') && !s1.includes('name="タスク名: 要件定義"') && s1.includes('name="タスク名: フェーズ1"'));
ok('level 3 view expands everything', s3.includes('name="タスク名: 詳細設計"') && s3.includes('name="親タスクの期間: 基本設計"'));
ok('export ignores screen folding', p['ppt/slides/slide2.xml'].includes('name="タスク名: 要件定義"') && !p['ppt/slides/slide2.xml'].includes('name="タスク名: 詳細設計"'));
ok('pptx grouped', s1.includes('name="スケジュール全体"') && s1.includes('name="スケジュール表"'));
ok('pptx native shapes, no images', /prst="homePlate"/.test(s1) && /prst="diamond"/.test(s1) && !s1.includes('<p:pic>'));
ok('pptx fixed arrow tips', !s1.includes('prst="homePlate"><a:avLst></a:avLst>'));
ok('xlsx file name', await dl('#xlsx', 'plan.xlsx') === 'plan.xlsx');
const x = await unzipInPage(page, `${OUT}/plan.xlsx`);
ok('xlsx xml valid', (await badXml(page, x)).length === 0);
ok('one sheet per level', /<sheet name="第1階層"[^>]*\/><sheet name="第2階層"[^>]*\/><sheet name="第3階層"/.test(x['xl/workbook.xml']) && (x['xl/workbook.xml'].match(/_xlnm\.Print_Titles/g) || []).length === 3, x['xl/workbook.xml']);
const sh1 = x['xl/worksheets/sheet1.xml'], d1 = x['xl/drawings/drawing1.xml'], d3 = x['xl/drawings/drawing3.xml'];
ok('xlsx cells', sh1.includes('令和8年度') && sh1.includes('フェーズ1') && !sh1.includes('>要件定義<') && sh1.includes('state="frozen"'));
ok('xlsx level 1 sheet: child arrows with names in parent row', (d1.match(/name="バー: /g) || []).length === 3 && /<a:t>要件定義<\/a:t>/.test(d1) && /"diamond"/.test(d1));
ok('xlsx level 1 sheet: milestone inside an arrow gets its own lane with its name beside it', d1.includes('name="マイルストーン名: 承認"') && !sh1.includes('6/30 承認'));
ok('xlsx level 3 sheet: leaf bars and milestone are shapes, open parents are cell bands', (d3.match(/<xdr:sp /g) || []).length === 4 && !d3.includes('バー: 基本設計'), String((d3.match(/<xdr:sp /g) || []).length));
ok('no other network', reqs.length === 1, reqs.join());

console.log('errors', errs);
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close().catch(() => {});
process.exit(fail ? 1 : 0);
