// Macro Schedule Editor の四半期表示: 切り替え、見出し、暦の区切り、矢羽の位置と文字、ドラッグ、設定の保持、PowerPoint と Excel の出力
import { chromium } from 'playwright-core';
import { appPath, outDir, unzipFile, badXml } from './helpers.mjs';

setTimeout(() => { console.log('WATCHDOG'); process.exit(3); }, 120000);
process.on('unhandledRejection', (e) => { console.log('REJECT', String(e).slice(0, 500)); process.exit(2); });
const OUT = outDir('macro-schedule-quarter');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 720 } });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('ok  ', n); } else { fail++; console.log('FAIL', n, x); } };
const T = (lv, n, s, e, extra = {}) => ({ level: lv, name: n, start: s, end: e, highlight: false, ...extra });
const open = async (name, tasks) => { await page.setInputFiles('#fileInput', { name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ version: 3, tasks })) }); await page.waitForFunction((n) => document.getElementById('status').textContent.includes(n), name); };
const dl = async (btn, f) => { const [d] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click(btn)]); await d.saveAs(`${OUT}/${f}`); return unzipFile(`${OUT}/${f}`); };
const row = (n) => `tbody tr:has(.name:text-is("${n}"))`;
const heads = () => page.$$eval('thead tr:nth-child(3) th', (e) => e.map((x) => `${x.textContent}:${x.colSpan}`).join(' '));

await page.goto(`file://${appPath('macro-schedule-editor')}`);
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.waitForSelector('table');
await open('q.json', [T(1, '企画', '2026-05', '2026-09'), T(2, '要件', '2026-05', '2026-06'), T(2, '設計', '2026-07', '2026-09'), { type: 'milestone', level: 2, name: '承認', date: '2026-09-30', highlight: false }, T(1, '全体', '2026-05', '2027-03')]);

ok('month view by default', await page.$eval('button[data-unit="month"]', (b) => b.classList.contains('on')) && (await heads()).startsWith('5月:1 6月:1'), await heads());
await page.click('button[data-unit="quarter"]');
ok('quarter button pressed', await page.$eval('button[data-unit="quarter"]', (b) => b.getAttribute('aria-pressed') === 'true'));
// 5月から始まるデータでも、暦は四半期の始まり(4月)からにそろえ、少なくとも8四半期を見せる
ok('quarter headers aligned to fiscal quarters', (await heads()) === '1Q:3 2Q:3 3Q:3 4Q:3 1Q:3 2Q:3 3Q:3 4Q:3', await heads());
ok('quarter header tooltip', (await page.getAttribute('thead tr:nth-child(3) th:first-child', 'title')) === '令和8年度 第1四半期(4月〜6月)');
ok('fiscal year header still by year', (await page.$$eval('thead tr:nth-child(1) th:not(.corner)', (e) => e.map((x) => `${x.textContent}:${x.colSpan}`).join())) === '令和8年度:12,令和9年度:12');
const bar = await page.evaluate(() => { const b = [...document.querySelectorAll('tbody tr')].find((r) => r.querySelector('.name').textContent === '設計').querySelector('.bar'); const r = b.getBoundingClientRect(), t = b.closest('td').getBoundingClientRect(); return { l: Math.round(r.left - t.left), w: Math.round(r.width), text: b.textContent }; });
ok('bars keep month precision with 24px months', bar.l === 3 * 24 + 3 && bar.w === 3 * 24 - 6, JSON.stringify(bar));
ok('caption shows quarters when aligned', bar.text === '2Q', bar.text);
ok('caption shows months when not aligned', (await page.textContent(`${row('要件')} .bar`)) === '5月〜6月');
ok('multi-quarter caption', (await page.textContent(`${row('全体')} .bar`)) === '5月〜3月');
ok('grid lines every quarter', await page.$eval('tbody td', (td) => getComputedStyle(td).backgroundImage.includes('72px')), await page.$eval('tbody td', (td) => getComputedStyle(td).backgroundImage));
ok('current quarter highlighted', await page.$$eval('thead tr:nth-child(3) th.now', (e) => e.length === 1 && e[0].colSpan === 3));
ok('toolbar fits in one line at 1280px', await page.$eval('header', (h) => h.offsetHeight < 60), String(await page.$eval('header', (h) => h.offsetHeight)));

// ドラッグは1か月単位のまま
const b = await page.locator(`${row('設計')} .bar`).boundingBox();
await page.mouse.move(b.x + b.width / 2, b.y + 10); await page.mouse.down();
await page.mouse.move(b.x + b.width / 2 + 12, b.y + 10, { steps: 2 }); await page.mouse.move(b.x + b.width / 2 + 24, b.y + 10, { steps: 2 });
await page.mouse.up(); await page.waitForTimeout(400);
ok('drag moves by one month', (await page.textContent(`${row('設計')} .period`)) === '2026/08 – 2026/10', await page.textContent(`${row('設計')} .period`));
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');

// 設定はブラウザに残る(ファイルは未保存にならない)
await page.reload();
await page.waitForSelector('table');
ok('unit remembered after reload', await page.evaluate(() => document.documentElement.dataset.unit) === 'quarter' && /^(\dQ:3 ){7}\dQ:3$/.test(await heads()), await heads());
await open('q.json', [T(1, '企画', '2026-05', '2026-09'), T(2, '要件', '2026-05', '2026-06'), T(2, '設計', '2026-07', '2026-09'), { type: 'milestone', level: 2, name: '承認', date: '2026-09-30', highlight: false }, T(1, '全体', '2026-05', '2027-03')]);
await page.click('button[data-unit="month"]');
await page.click('button[data-unit="quarter"]');
ok('changing the unit is not an edit', !(await page.textContent('#status')).includes('未保存'));

// ---- 出力も四半期の見出しにする ----
const p = await dl('#pptx', 'q.pptx');
ok('pptx xml valid', (await badXml(page, p)).length === 0);
const s1 = p['ppt/slides/slide2.xml'];
const qcells = [...s1.matchAll(/name="四半期: ([^"]+)"/g)].map((m) => m[1]);
ok('pptx quarter header cells', qcells.length === 8 && qcells[0] === '令和8年度 1Q' && qcells[3] === '令和8年度 4Q' && !s1.includes('name="月: '), qcells.join());
ok('pptx lines only at quarter boundaries', [...s1.matchAll(/name="(?:月境界|年度境界): (\d+)年(\d+)月"/g)].every((m) => (+m[2] - 1) % 3 === 0));
const x = await dl('#xlsx', 'q.xlsx');
ok('xlsx xml valid', (await badXml(page, x)).length === 0);
const sh = x['xl/worksheets/sheet2.xml'];
ok('xlsx quarter headers merged over 3 month columns', /<mergeCell ref="C5:E5"\/>/.test(sh) && /<c r="C5"[^>]*t="inlineStr"><is><t xml:space="preserve">1Q<\/t>/.test(sh) && /<mergeCell ref="R5:T5"\/>/.test(sh), (sh.match(/<mergeCell ref="[^"]+5"\/>/g) || []).join());
ok('xlsx narrow month columns', /<col min="3" max="\d+" width="2.6" customWidth="1"\/>/.test(sh));
ok('xlsx bars still anchored to months', (x['xl/drawings/drawing2.xml'].split(/<xdr:twoCellAnchor>/).find((a) => a.includes('name="バー: 設計"')) || '').match(/<xdr:col>(\d+)<\/xdr:col>/g).join() === '<xdr:col>5</xdr:col>,<xdr:col>8</xdr:col>');

await page.click('button[data-unit="month"]');
const xm = await dl('#xlsx', 'm.xlsx');
ok('month view export unchanged', /<col min="3" max="\d+" width="6" customWidth="1"\/>/.test(xm['xl/worksheets/sheet2.xml']) && xm['xl/worksheets/sheet2.xml'].includes('>5月<'));

console.log('errors', errs);
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close().catch(() => {});
process.exit(fail ? 1 : 0);
