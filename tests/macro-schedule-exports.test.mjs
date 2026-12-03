// Macro Schedule Editor の出力の中身: 階層ごとの見え方、PowerPoint のスライド分割、長期間、色、はみ出し。Excel のシート、セル固定位置、結合セル、色
import { chromium } from 'playwright-core';
import { appPath, outDir, unzipFile, badXml } from './helpers.mjs';

setTimeout(() => { console.log('WATCHDOG'); process.exit(3); }, 150000);
process.on('unhandledRejection', (e) => { console.log('REJECT', String(e).slice(0, 500)); process.exit(2); });
const OUT = outDir('macro-schedule-exports');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 720 } });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('ok  ', n); } else { fail++; console.log('FAIL', n, x); } };

const T = (lv, n, s, e, extra = {}) => ({ level: lv, name: n, start: s, end: e, highlight: false, ...extra });
const M = (lv, n, d, extra = {}) => ({ type: 'milestone', level: lv, name: n, date: d, highlight: false, ...extra });
const open = async (name, tasks) => { await page.setInputFiles('#fileInput', { name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ version: 3, tasks })) }); await page.waitForFunction((n) => document.getElementById('status').textContent.includes(n), name); };
const dl = async (btn, f) => { const [d] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click(btn)]); await d.saveAs(`${OUT}/${f}`); return unzipFile(`${OUT}/${f}`); };
const slides = (z) => Object.keys(z).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/\d+/)) - parseInt(b.match(/\d+/)));
/** 名前付きの図形ごとに、位置と色を取り出す(グループの外枠は除く) */
const shapes = (xml) => [...xml.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)].map((m) => {
  const s = m[0], name = (s.match(/<p:cNvPr id="\d+" name="([^"]*)"/) || [])[1] || '';
  const [, x, y] = s.match(/<a:off x="(-?\d+)" y="(-?\d+)"\/>/) || [], [, cx, cy] = s.match(/<a:ext cx="(\d+)" cy="(\d+)"\/>/) || [];
  return { name, x: +x, y: +y, cx: +cx, cy: +cy, fill: (s.match(/<a:solidFill><a:srgbClr val="(\w+)"/) || [])[1] };
});
const outside = (list, w, h) => list.filter((s) => s.x < 0 || s.y < 0 || s.x + s.cx > w + 9000 || s.y + s.cy > h + 9000).map((s) => s.name);

await page.goto(`file://${appPath('macro-schedule-editor')}`);
await page.waitForSelector('table');

// ---- PowerPoint: 色と分割 ----
const sample = [
  T(1, '企画', '2026-04', '2026-08'),
  T(2, '青いバー', '2026-04', '2026-06', { color: 'blue' }),
  T(2, '強調バー', '2026-05', '2026-08', { highlight: true }),
  M(2, '緑の節目', '2026-07-15', { color: 'green' }),
  ...Array.from({ length: 18 }, (_, i) => T(1, `単独${i + 1}`, '2026-04', '2026-05')),
  T(1, '開発', '2026-04', '2026-09'),
  ...Array.from({ length: 8 }, (_, i) => T(2, `作業${i + 1}`, '2026-04', '2026-09')),
];
await open('many.json', sample);
const p = await dl('#pptx', 'many.pptx');
ok('pptx xml valid', (await badXml(page, p)).length === 0);
const [w, h] = (p['ppt/presentation.xml'].match(/<p:sldSz cx="(\d+)" cy="(\d+)"/) || []).slice(1).map(Number);
const list = slides(p);
// 第1階層: 20 行で1枚。第2階層: 31 行で2枚
ok('level 1 view in 1 slide, level 2 view split into 2', list.length === 3, String(list.length));
ok('slide titles name the level', p[list[0]].includes('many(第1階層)') && p[list[1]].includes('many(第2階層)') && p[list[2]].includes('many(第2階層)'));
ok('page numbers per view', !p[list[0]].includes(' / ') && p[list[1]].includes('1 / 2') && p[list[2]].includes('2 / 2'));
const lastRow = (xml) => [...xml.matchAll(/name="タスク名: ([^"]+)"/g)].map((m) => m[1]).pop();
ok('open parent not orphaned at slide end', lastRow(p[list[1]]) !== '開発', lastRow(p[list[1]]));
ok('level 1 view: closed parent row holds child bars', p[list[0]].includes('name="バー: 青いバー"') && !p[list[0]].includes('name="タスク名: 青いバー"'));
const all = list.flatMap((n) => shapes(p[n]));
ok('every shape fits on the slide', outside(all, w, h).length === 0, outside(all, w, h).join());
const byName = (n) => all.find((s) => s.name === n);
ok('custom color on bar', byName('バー: 青いバー')?.fill === '2A70C8', byName('バー: 青いバー')?.fill);
ok('highlight color on bar', byName('バー: 強調バー')?.fill === 'C8102E', byName('バー: 強調バー')?.fill);
ok('custom color on milestone', byName('マイルストーン: 緑の節目')?.fill === '2E9E5B');
ok('every slide is one group', list.every((n) => (p[n].match(/name="スケジュール全体"/g) || []).length === 1));

// ---- PowerPoint: 長期間 ----
await open('long.json', [T(1, '長期', '2019-04', '2031-03'), M(1, '終端', '2031-03-31')]);
const pl = await dl('#pptx', 'long.pptx');
const sl = shapes(pl[slides(pl)[0]]);
// マイルストーンの名前を出す余白として、暦の末尾に2か月を足すので 144 + 2
ok('long range: month headers incl. margin', sl.filter((s) => s.name.startsWith('月: ')).length === 146);
ok('long range fits on the slide', outside(sl, w, h).length === 0, outside(sl, w, h).join());
ok('long range: era boundary 令和元年度', pl[slides(pl)[0]].includes('令和元年度'));
ok('single level: one view, plain title', slides(pl).length === 1 && pl[slides(pl)[0]].includes('<a:t>long</a:t>'));

// ---- Excel ----
await open('cells.json', [T(1, '企画', '2026-04', '2026-08'), T(2, '要件定義', '2026-04', '2026-06', { color: 'blue' }), T(2, '予算', '2026-05', '2026-08', { highlight: true }), M(2, '承認', '2026-06-30'), T(1, '全体', '2026-04', '2027-03')]);
const x = await dl('#xlsx', 'cells.xlsx');
ok('xlsx xml valid', (await badXml(page, x)).length === 0);
ok('two sheets for two levels', /<sheet name="第1階層" sheetId="1" r:id="rId1"\/><sheet name="第2階層" sheetId="2" r:id="rId2"\/>/.test(x['xl/workbook.xml']) && x['[Content_Types].xml'].includes('/xl/worksheets/sheet2.xml') && x['xl/_rels/workbook.xml.rels'].includes('Target="styles.xml"'));
// 第1階層のシート: 企画の行に子の矢羽と◆を並べる
const d1 = x['xl/drawings/drawing1.xml'], s1 = x['xl/worksheets/sheet1.xml'];
const a1 = (name) => { const a = d1.split(/<xdr:(?:two|one)CellAnchor>/).find((s) => s.includes(`name="${name}"`)) || ''; return [...a.matchAll(/<xdr:row>(\d+)<\/xdr:row>/g)].map((m) => +m[1]).join(); };
ok('level 1 sheet: children in the parent row with names', a1('バー: 要件定義') === '5,5' && a1('バー: 予算') === '5,5' && a1('マイルストーン: 承認') === '5' && /<a:t>要件定義<\/a:t>/.test(d1), a1('バー: 要件定義'));
ok('level 1 sheet rows', s1.includes('>企画<') && s1.includes('>全体<') && !s1.includes('★ 予算'));
const sheet = x['xl/worksheets/sheet2.xml'], draw = x['xl/drawings/drawing2.xml'];
const anchor = (name) => { const a = draw.split(/<xdr:(?:two|one)CellAnchor>/).find((s) => s.includes(`name="${name}"`)) || ''; return { cols: [...a.matchAll(/<xdr:col>(\d+)<\/xdr:col>/g)].map((m) => +m[1]), rows: [...a.matchAll(/<xdr:row>(\d+)<\/xdr:row>/g)].map((m) => +m[1]), fill: (a.match(/srgbClr val="(\w+)"/) || [])[1] }; };
const req = anchor('バー: 要件定義');
ok('bar anchored from start month to end month', req.cols.join() === '2,5', JSON.stringify(req));
ok('bar anchored to its row', req.rows.join() === '6,6', JSON.stringify(req));
ok('bar color', req.fill === '2A70C8' && anchor('バー: 予算').fill === 'C8102E');
ok('milestone anchored in its month', anchor('マイルストーン: 承認').cols.join() === '4', JSON.stringify(anchor('マイルストーン: 承認')));
ok('fiscal year merged cells', /<mergeCell ref="C3:N3"\/>/.test(sheet), (sheet.match(/<mergeCell ref="[^"]+"\/>/g) || []).join());
ok('header and task column frozen', /<pane xSplit="2" ySplit="5" topLeftCell="C6"/.test(sheet));
ok('milestone name in the next cell', /<c r="F9"[^>]*t="inlineStr"><is><t xml:space="preserve">6\/30 承認<\/t>/.test(sheet));
ok('highlight star in task cell', sheet.includes('★ 予算'));
ok('print setup: A4 landscape, fit width, repeat headers on every sheet', /paperSize="9" orientation="landscape" fitToWidth="1"/.test(sheet) && x['xl/workbook.xml'].includes(`localSheetId="1">'第2階層'!$3:$5`));
ok('open parent shown as a band of cells, bold with indent for children', sheet.includes('企画') && (sheet.match(/<c r="[C-N]6" s="(\d+)"/g) || []).length > 0);
await open('flat.json', [T(1, 'A', '2026-04', '2026-05')]);
const xf = await dl('#xlsx', 'flat.xlsx');
ok('single level: one sheet named スケジュール', /<sheets><sheet name="スケジュール" sheetId="1"/.test(xf['xl/workbook.xml']) && !xf['xl/worksheets/sheet2.xml']);

// ---- 折りたたんだ行で重なる矢羽は段に分けてずらす ----
await open('lanes.json', [
  T(1, '二段', '2026-04', '2026-09', { collapsed: true }), T(2, '前', '2026-04', '2026-06'), T(2, '後', '2026-06', '2026-09'), T(2, '離れ', '2026-11', '2026-12'),
  T(1, '三段', '2026-04', '2026-09', { collapsed: true }), T(2, 'x', '2026-04', '2026-09'), T(2, 'y', '2026-05', '2026-08'), T(2, 'z', '2026-06', '2026-07'),
  T(1, '重ならない', '2026-04', '2026-09', { collapsed: true }), T(2, 'p', '2026-04', '2026-05'), T(2, 'q', '2026-06', '2026-09'),
]);
const tops = await page.$$eval('tbody tr', (rs) => Object.fromEntries(rs.map((r) => [r.querySelector('.name').textContent, [...r.querySelectorAll('.bar')].map((b) => [b.textContent, Math.round(b.getBoundingClientRect().top - r.getBoundingClientRect().top), Math.round(b.getBoundingClientRect().height)])])));
const tp = (row, n) => tops[row].find((b) => b[0] === n);
ok('screen: overlapping bars shifted down by lane', tp('二段', '後')[1] > tp('二段', '前')[1] && tp('二段', '前')[2] === tp('二段', '後')[2], JSON.stringify(tops['二段']));
ok('screen: a later bar that fits goes back to the top lane', tp('二段', '離れ')[1] === tp('二段', '前')[1]);
const rowH = await page.$$eval('tbody tr', (rs) => Object.fromEntries(rs.map((r) => [r.querySelector('.name').textContent, Math.round(r.getBoundingClientRect().height)])));
ok('screen: three lanes keep the normal bar height and make the row taller', tp('三段', 'x')[1] < tp('三段', 'y')[1] && tp('三段', 'y')[1] < tp('三段', 'z')[1] && ['x', 'y', 'z'].every((n) => tp('三段', n)[2] === 23) && rowH['三段'] > 38 && tp('三段', 'z')[1] + 23 <= rowH['三段'], JSON.stringify([tops['三段'], rowH['三段']]));
ok('screen: lanes shifted by 21px, rows grow to fit', tp('二段', '後')[1] - tp('二段', '前')[1] === 21 && tp('二段', '後')[2] === 23 && rowH['二段'] === 51 && rowH['三段'] === 72 && rowH['重ならない'] === 38, JSON.stringify(rowH));
ok('screen: rows without overlap keep the normal position', tp('重ならない', 'p')[1] === tp('重ならない', 'q')[1] && tp('重ならない', 'p')[2] === 23, JSON.stringify(tops['重ならない']));
const pl2 = await dl('#pptx', 'lanes.pptx');
const ls = shapes(pl2[slides(pl2)[0]]), sy = (n) => ls.find((x) => x.name === `バー: ${n}`);
ok('pptx: overlapping bars shifted, others aligned', sy('後').y > sy('前').y && sy('前').cy === sy('後').cy && sy('離れ').y === sy('前').y && sy('p').y === sy('q').y && sy('z').y > sy('y').y, JSON.stringify(['前', '後', 'p', 'q'].map((n) => [n, sy(n).y, sy(n).cy])));
const xl2 = await dl('#xlsx', 'lanes.xlsx');
const off = (n) => { const a = xl2['xl/drawings/drawing1.xml'].split(/<xdr:twoCellAnchor>/).find((x) => x.includes(`name="バー: ${n}"`)) || ''; return [...a.matchAll(/<xdr:rowOff>(\d+)<\/xdr:rowOff>/g)].map((m) => +m[1]); };
ok('xlsx: overlapping bars anchored lower in the row', off('後')[0] > off('前')[0] && off('p').join() === off('q').join() && off('p')[0] === 40000, JSON.stringify([off('前'), off('後'), off('p')]));
ok('xlsx: bars keep their normal size', ['前', '後', 'x', 'y', 'z', 'p'].every((n) => off(n)[1] - off(n)[0] === 186700), JSON.stringify(['前', '後', 'z'].map(off)));
const ht = (r) => +((xl2['xl/worksheets/sheet1.xml'].match(new RegExp(`<row r="${r}" ht="([\\d.]+)"`)) || [])[1]);
ok('xlsx: rows with lanes are taller, others unchanged', ht(6) > 21 && ht(7) > ht(6) && ht(8) === 21 && off('後')[1] <= ht(6) * 12700 && off('z')[1] <= ht(7) * 12700, `${ht(6)} ${ht(7)} ${ht(8)}`);
const yOf = (n) => +((xl2['xl/drawings/drawing1.xml'].split(/<xdr:twoCellAnchor>/).find((x) => x.includes(`name="バー: ${n}"`)) || '').match(/<a:off x="\d+" y="(\d+)"/) || [])[1];
ok('xlsx: shape coordinates follow taller rows', Math.abs(yOf('x') - yOf('前') - ht(6) * 12700) < 200 && Math.abs(yOf('p') - yOf('x') - ht(7) * 12700) < 200, `${yOf('前')} ${yOf('x')} ${yOf('p')}`);

// ---- マイルストーンは、折りたたんだ行の中で常に上の段に置く ----
await open('mslanes.json', [
  T(1, '節目あり', '2026-04', '2026-09', { collapsed: true }), T(2, '作業', '2026-04', '2026-06'), T(2, '次の作業', '2026-05', '2026-07'), M(2, '途中', '2026-05-15'), M(2, '後で', '2026-08-10'), M(2, '近い', '2026-05-20'),
  T(1, '節目と矢羽', '2026-04', '2026-09', { collapsed: true }), T(2, '先', '2026-04', '2026-05'), M(2, '離れた節目', '2026-08-10'),
  T(1, '節目だけ', '2026-04', '2026-09', { collapsed: true }), M(2, 'ひとつ', '2026-06-10'), M(2, 'ふたつ', '2026-09-10'),
]);
const msInfo = await page.$$eval('tbody tr', (rs) => Object.fromEntries(rs.map((r) => [r.querySelector('.name').textContent, { h: Math.round(r.getBoundingClientRect().height), items: [...r.querySelectorAll('.bar, .ms')].map((b) => [b.classList.contains('ms') ? b.title.split(':')[0] : b.textContent, Math.round(b.getBoundingClientRect().top - r.getBoundingClientRect().top)]), labels: [...r.querySelectorAll('.ms-label')].map((l) => [l.textContent, Math.round(l.getBoundingClientRect().top - r.getBoundingClientRect().top), l.hidden]) }])));
const mi = (row, n) => msInfo[row].items.find((x) => x[0] === n)[1];
ok('screen: milestones on the top lanes, arrows below', mi('節目あり', '途中') < mi('節目あり', '作業') && mi('節目あり', '後で') === mi('節目あり', '途中') && mi('節目あり', '作業') < mi('節目あり', '次の作業'), JSON.stringify(msInfo['節目あり']));
ok('screen: milestones whose names would collide take separate lanes', mi('節目あり', '近い') > mi('節目あり', '途中') && mi('節目あり', '近い') < mi('節目あり', '作業') && msInfo['節目あり'].h === 3 * 2 + 23 + 21 * 3 + 1, JSON.stringify(msInfo['節目あり']));
ok('screen: milestone names follow their lane', msInfo['節目あり'].labels.every((l) => !l[2]) && msInfo['節目あり'].labels.find((l) => l[0].includes('近い'))[1] > msInfo['節目あり'].labels.find((l) => l[0].includes('途中'))[1], JSON.stringify(msInfo['節目あり'].labels));
ok('screen: milestone that does not overlap still goes above the arrow', mi('節目と矢羽', '離れた節目') < mi('節目と矢羽', '先') && msInfo['節目と矢羽'].h === 51, JSON.stringify(msInfo['節目と矢羽']));
ok('screen: a row of milestones only stays one lane, centered', msInfo['節目だけ'].h === 38 && mi('節目だけ', 'ひとつ') === 9 && mi('節目だけ', 'ふたつ') === 9, JSON.stringify(msInfo['節目だけ']));
const pm = await dl('#pptx', 'mslanes.pptx'), pms = shapes(pm[slides(pm)[0]]), pf = (n) => pms.find((x) => x.name === n);
ok('pptx: milestones above arrows, names aligned with them', pf('マイルストーン: 途中').y < pf('バー: 作業').y && pf('マイルストーン: 後で').y === pf('マイルストーン: 途中').y && Math.abs((pf('マイルストーン名: 途中').y + pf('マイルストーン名: 途中').cy / 2) - (pf('マイルストーン: 途中').y + pf('マイルストーン: 途中').cy / 2)) < 20000, JSON.stringify(['バー: 作業', 'マイルストーン: 途中', 'マイルストーン名: 途中'].map((n) => [n, pf(n).y, pf(n).cy])));
const xm2 = await dl('#xlsx', 'mslanes.xlsx'), dm = xm2['xl/drawings/drawing1.xml'], sm = xm2['xl/worksheets/sheet1.xml'];
const one = (n) => dm.split(/<xdr:(?:one|two)CellAnchor>/).find((x) => x.includes(`name="${n}"`)) || '';
const rOff = (n) => +(one(n).match(/<xdr:rowOff>(\d+)<\/xdr:rowOff>/) || [])[1];
ok('xlsx: milestones on the top lane with text box names at the same height, arrows below', rOff('マイルストーン: 途中') < rOff('バー: 作業') && rOff('マイルストーン名: 途中') === 40000 && one('マイルストーン名: 途中').includes('<a:t>5/15 途中</a:t>') && !sm.includes('5/15 途中'), JSON.stringify([rOff('マイルストーン: 途中'), rOff('バー: 作業'), rOff('マイルストーン名: 途中')]));
ok('xlsx: a row of milestones only keeps names in cells', sm.includes('6/10 ひとつ') && !dm.includes('マイルストーン名: ひとつ'));

// ---- Excel の◆と名前が重ならない(月初め・月末、四半期表示) ----
await open('msgap.json', [
  M(1, '月初', '2026-05-01'), M(1, '月末', '2026-06-30'),
  T(1, '親', '2026-04', '2026-09', { collapsed: true }), T(2, '作業', '2026-04', '2026-09'), M(2, '始め', '2026-05-01'), M(2, '終わり', '2026-07-31'),
]);
const colIdx = (ref) => [...ref.replace(/\d+$/, '')].reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0) - 1;
for (const unit of ['month', 'quarter']) {
  await page.click(`button[data-unit="${unit}"]`);
  const xg = await dl('#xlsx', `msgap-${unit}.xlsx`), dg = xg['xl/drawings/drawing1.xml'], sg = xg['xl/worksheets/sheet1.xml'];
  const M = +((sg.match(/<col min="3" max="\d+" width="([\d.]+)"/) || [])[1]) === 6 ? 400050 : Math.round(400050 * 2.6 / 6);
  const abs = (n) => { const a = dg.split(/<xdr:oneCellAnchor>/).find((x) => x.includes(`name="${n}"`)) || ''; const c = +a.match(/<xdr:col>(\d+)<\/xdr:col>/)[1], o = +a.match(/<xdr:colOff>(\d+)<\/xdr:colOff>/)[1], w = +a.match(/<xdr:ext cx="(\d+)"/)[1]; return [(c - 2) * M + o, (c - 2) * M + o + w]; };
  // 段に分けた行: 名前の図形は◆の右端より右から始まる
  const boxes = ['始め', '終わり'].map((n) => [n, abs(`マイルストーン: ${n}`), abs(`マイルストーン名: ${n}`)]);
  ok(`xlsx ${unit}: text box names start right of the diamond`, boxes.every(([, d, b]) => b[0] >= d[1]), JSON.stringify(boxes));
  // 普段の行: 名前のセルは◆がかかる列より右
  const cells = ['月初', '月末'].map((n) => { const d = abs(`マイルストーン: ${n}`), ref = (sg.match(new RegExp(`<c r="([A-Z]+\\d+)"[^>]*t="inlineStr"><is><t xml:space="preserve">[\\d/]+ ${n}</t>`)) || [])[1]; return [n, Math.floor((d[1] - 1) / M), ref ? colIdx(ref) - 2 : -1]; });
  ok(`xlsx ${unit}: cell names are in a column the diamond does not reach`, cells.every(([, last, at]) => at > last), JSON.stringify(cells));
}
await page.click('button[data-unit="month"]');

// ---- 矢羽の文字は画面と同じく左寄せ ----
const barSp = (xml, n) => (xml.match(new RegExp(`<p:sp>(?:(?!</p:sp>)[\\s\\S])*name="バー: ${n}"[\\s\\S]*?</p:sp>`)) || [''])[0];
const pb = barSp(pl2[slides(pl2)[0]], '前');
ok('pptx bar caption left-aligned with left inset', /<a:pPr[^>]*algn="l"/.test(pb) && /lIns="(\d+)"/.test(pb) && +pb.match(/lIns="(\d+)"/)[1] > 50000 && !/rIns="[1-9]/.test(pb), pb.slice(0, 600));
const xa = xl2['xl/drawings/drawing1.xml'].split(/<xdr:twoCellAnchor>/).find((x) => x.includes('name="バー: 前"')) || '';
ok('xlsx bar caption left-aligned with left inset', xa.includes('<a:pPr algn="l"/>') && xa.includes('lIns="85725"') && !xa.includes('algn="ctr"'));

console.log('errors', errs);
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close().catch(() => {});
process.exit(fail ? 1 : 0);
