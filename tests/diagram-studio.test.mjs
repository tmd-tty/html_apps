// Diagram Studio: 図形の追加、移動、大きさの変更、線でつなぐ、文字の編集、元に戻す、保存と読み込み、不正なファイル、SVG / PNG の書き出し、通信がないこと
import { chromium } from 'playwright-core';
import http from 'node:http';
import { appHtml, MOD, DGS_HOOK } from './helpers.mjs';

setTimeout(() => { console.log('WATCHDOG'); process.exit(3); }, 150000);
process.on('unhandledRejection', (e) => { console.log('REJECT', String(e).slice(0, 500)); process.exit(2); });

const html = appHtml('diagram-studio', DGS_HOOK);
let hits = [];
const srv = http.createServer((q, r) => { if (q.url !== '/') hits.push(q.url); r.setHeader('content-type', 'text/html'); r.end(q.url === '/' ? html : 'x'); }).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const O = `http://127.0.0.1:${srv.address().port}`;

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await ctx.newPage();
const reqs = [], errs = [];
page.on('request', (r) => { if (!/^(data|blob):/.test(r.url()) && r.url() !== `${O}/`) reqs.push(r.url()); });
page.on('pageerror', (e) => errs.push(e.message));
await ctx.addInitScript(() => { window.__x = 0; window.showDirectoryPicker = async () => navigator.storage.getDirectory(); });

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('ok  ', n); } else { fail++; console.log('FAIL', n, x); } };
const T = (f, a) => page.evaluate(f, a);
const doc = () => T(() => __d.state.active.doc);
const readFile = (n) => T(async (n) => (await (await (await navigator.storage.getDirectory()).getFileHandle(n)).getFile()).text(), n);
const put = (n, t) => T(async ([n, t]) => { const h = await (await navigator.storage.getDirectory()).getFileHandle(n, { create: true }); const w = await h.createWritable(); await w.write(t); await w.close(); }, [n, t]);
/** 図の座標を画面の座標に変換する */
const scr = (x, y) => T(([x, y]) => { const r = document.getElementById('canvas').getBoundingClientRect(), v = __d.state.active.view; return { x: r.left + v.x + x * v.k, y: r.top + v.y + y * v.k }; }, [x, y]);
const drag = async (a, b) => { await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 3 }); await page.mouse.move(b.x, b.y, { steps: 3 }); await page.mouse.up(); };

await page.goto(O);
await page.waitForSelector('#empty h1');
await T(async () => { const r = await navigator.storage.getDirectory(); for await (const [n] of r.entries()) await r.removeEntry(n, { recursive: true }); });
await put('memo.txt', 'x');
await page.click('[data-cmd=openFolder]');
await page.waitForSelector('.row[data-path="memo.txt"]');

// ---- 新しい図 ----
await page.click('#tree', { button: 'right', position: { x: 60, y: 200 } });
await page.click('#ctx button:has-text("新しい図")');
const input = page.locator('.modal input');
ok('new name is dated and caret before extension', await input.evaluate((e) => /^\d{8}_\.diagram\.json$/.test(e.value) && e.selectionStart === e.value.length - '.diagram.json'.length));
await input.fill('flow');
await page.keyboard.press('Enter');
await page.waitForSelector('.tab.on:has-text("flow")');
ok('extension added and file created', JSON.parse(await readFile('flow.diagram.json')).nodes.length === 0);
ok('placeholder hidden', await page.$eval('#empty', (e) => e.hidden));

// ---- 図形の追加と移動 ----
await T(() => { const a = __d.addShape('rect', 0, 0); a.text = '開始'; const b = __d.addShape('diamond', 300, 0); b.text = '判断'; __d.state.active.sel.clear(); });
await T(() => __d.commands.fit.run());
let d = await doc();
ok('two shapes added', d.nodes.length === 2 && d.nodes[0].type === 'rect' && d.nodes[1].type === 'diamond');
ok('snapped to grid', d.nodes.every((n) => n.x % 10 === 0 && n.y % 10 === 0), JSON.stringify(d.nodes.map((n) => [n.x, n.y])));
await page.click('#palette button[data-shape="ellipse"]');
ok('palette click adds at center', (await doc()).nodes.length === 3 && (await doc()).nodes[2].type === 'ellipse');
await page.keyboard.press('Delete');
ok('delete key removes selection', (await doc()).nodes.length === 2);
await page.click('#palette button[data-shape="excel"]');
d = await doc();
ok('excel icon added with name and green color', d.nodes.length === 3 && d.nodes[2].type === 'excel' && d.nodes[2].text === 'Excel' && d.nodes[2].style.stroke === '#2e9e5b', JSON.stringify(d.nodes[2]));
ok('excel icon draws filled badge', await T(() => !!document.querySelector(`#canvas [data-node="${__d.state.active.doc.nodes[2].id}"] path[fill="#2e9e5b"][fill-rule="evenodd"]`)));
ok('excel icon survives save format', await T(() => __d.parseDiagram(__d.serialize(__d.state.active.doc)).nodes[2].type) === 'excel');
await page.keyboard.press('Delete');
ok('excel icon removed', (await doc()).nodes.length === 2);
// API: 六角形の中に文字を塗りで描くアイコン
await page.click('#palette button[data-shape="api"]');
d = await doc();
ok('api icon added with name', d.nodes.length === 3 && d.nodes[2].type === 'api' && d.nodes[2].text === 'API', JSON.stringify(d.nodes[2]));
ok('api icon draws letters', await T(() => !!document.querySelector(`#canvas [data-node="${__d.state.active.doc.nodes[2].id}"] path[fill-rule="evenodd"]`)));
ok('api icon survives save format', await T(() => __d.parseDiagram(__d.serialize(__d.state.active.doc)).nodes[2].type === 'api'));
await page.keyboard.press('Delete');
ok('api icon removed', (await doc()).nodes.length === 2);
// 矢印: 上下左右と斜めの8方向。先端が向きの側の枠の端(斜めは角)に来て、枠からはみ出さない
const ARROWS = { arrowRight: [1, 0], arrowLeft: [-1, 0], arrowUp: [0, -1], arrowDown: [0, 1], arrowUpRight: [1, -1], arrowDownRight: [1, 1], arrowDownLeft: [-1, 1], arrowUpLeft: [-1, -1] };
ok('arrow group in the palette', JSON.stringify(await page.$$eval('#palette .pal:last-of-type button', (b) => b.map((x) => x.dataset.shape))) === JSON.stringify(Object.keys(ARROWS)));
const arrowBad = [];
for (const [type, [dx, dy]] of Object.entries(ARROWS)) {
  await page.click(`#palette button[data-shape="${type}"]`);
  const r = await T(() => { const n = __d.state.active.doc.nodes[2]; const pts = document.querySelector(`#canvas [data-node="${n.id}"] polygon`).getAttribute('points').split(' ').map((q) => q.split(',').map(Number)); return { n, pts }; });
  const { w, h } = r.n, tip = r.pts[3], tail = [(r.pts[0][0] + r.pts[6][0]) / 2, (r.pts[0][1] + r.pts[6][1]) / 2];
  const inside = r.pts.every(([x, y]) => x >= -0.5 && x <= w + 0.5 && y >= -0.5 && y <= h + 0.5);
  const toward = Math.sign(Math.round(tip[0] - tail[0])) === dx && Math.sign(Math.round(tip[1] - tail[1])) === dy;
  const near = (dx ? (dx > 0 ? w - tip[0] : tip[0]) < w * 0.2 : true) && (dy ? (dy > 0 ? h - tip[1] : tip[1]) < h * 0.2 : true);
  if (!(r.n.type === type && inside && toward && near)) arrowBad.push(`${type} ${JSON.stringify(r.pts)}`);
  if ((await T(() => __d.parseDiagram(__d.serialize(__d.state.active.doc)).nodes[2].type)) !== type) arrowBad.push(`${type} save`);
  await page.keyboard.press('Delete');
}
ok('8 arrows point their way, fit in the box and survive saving', arrowBad.length === 0, arrowBad.join(' / '));
ok('arrows removed', (await doc()).nodes.length === 2);
// PDF: Excel と同じく、色付きの札を重ねたアイコン
await page.click('#palette button[data-shape="pdf"]');
d = await doc();
ok('pdf icon added with name and red color', d.nodes.length === 3 && d.nodes[2].type === 'pdf' && d.nodes[2].text === 'PDF' && d.nodes[2].style.stroke === '#c4513a', JSON.stringify(d.nodes[2]));
ok('pdf icon draws filled badge', await T(() => !!document.querySelector(`#canvas [data-node="${__d.state.active.doc.nodes[2].id}"] path[fill="#c4513a"][fill-rule="evenodd"]`)));
ok('pdf icon survives save format', await T(() => __d.parseDiagram(__d.serialize(__d.state.active.doc)).nodes[2].type === 'pdf'));
await page.keyboard.press('Delete');
ok('pdf icon removed', (await doc()).nodes.length === 2);
// ファンクション: 構成のアイコンとして追加でき、保存形式でも種類が残る
await page.click('#palette button[data-shape="function"]');
d = await doc();
ok('function icon added with name', d.nodes.length === 3 && d.nodes[2].type === 'function' && d.nodes[2].text === 'ファンクション' && d.nodes[2].w === 64, JSON.stringify(d.nodes[2]));
ok('function icon survives save format', await T(() => __d.parseDiagram(__d.serialize(__d.state.active.doc)).nodes[2].type === 'function'));
await page.keyboard.press('Delete');
ok('function icon removed', (await doc()).nodes.length === 2);
// 吹き出し: しっぽの向きを書式パネルで変えられ、文字は本体の中央に置く
await page.click('#palette button[data-shape="callout"]');
d = await doc();
ok('callout added with default tail', d.nodes.length === 3 && d.nodes[2].type === 'callout' && d.nodes[2].style.tail === 'bottom-left', JSON.stringify(d.nodes[2]));
await page.selectOption('#props select[aria-label="しっぽの向き"]', 'top-right');
ok('tail changed from panel', (await doc()).nodes[2].style.tail === 'top-right');
ok('callout text centered in body', await T(() => {
  const n = __d.state.active.doc.nodes[2]; n.text = 'こんにちは'; const svg = __d.exportSvg({ nodes: [n], edges: [] });
  const y = +/<text x="[\d.]+" y="([\d.]+)"/.exec(svg)[1]; return svg.includes('<path d="M') && y > n.h / 2; // しっぽが上なので本体の中央は下にずれる
}));
ok('invalid tail replaced by default', await T(() => __d.parseDiagram(JSON.stringify({ nodes: [{ id: 'a', type: 'callout', x: 0, y: 0, w: 140, h: 80, style: { tail: 'evil' } }, { id: 'b', type: 'rect', x: 0, y: 0, w: 10, h: 10, style: { tail: 'left' } }], edges: [] })).nodes.every((n, i) => i ? !('tail' in n.style) : n.style.tail === 'bottom-left')));
await T(() => { const t = __d.state.active; t.sel = new Set([t.doc.nodes[2].id]); t.doc.nodes[2].text = ''; __d.commands.remove.run(); });
ok('callout removed', (await doc()).nodes.length === 2);
// 文字の位置: 書式パネルで左右と上下を選べる
await page.click('#palette button[data-shape="rect"]');
ok('text centered by default', await T(() => { const s = __d.state.active.doc.nodes[2].style; return s.align === 'center' && s.valign === 'middle'; }));
await page.click('#props h3:has-text("文字の位置(左右)") + .seg button:has-text("右")');
await page.click('#props h3:has-text("文字の位置(上下)") + .seg button:has-text("下")');
ok('align set from panel', await T(() => { const s = __d.state.active.doc.nodes[2].style; return s.align === 'right' && s.valign === 'bottom'; }));
ok('text drawn at bottom right', await T(() => {
  const n = { ...__d.state.active.doc.nodes[2], text: 'abc' }, svg = __d.exportSvg({ nodes: [n], edges: [] });
  const m = /<text x="([\d.]+)" y="([\d.]+)" text-anchor="(\w+)"/.exec(svg);
  return m[3] === 'end' && +m[1] > n.w / 2 && +m[2] > n.h / 2; // 文字の座標は図形の左上が原点
}));
ok('frame label stays top-left, icons have no alignment', await T(() => { const f = __d.addShape('frame', 2000, 2000), ic = __d.addShape('server', 2400, 2000), ok = f.style.align === 'left' && f.style.valign === 'top' && !('align' in ic.style); const t = __d.state.active; t.sel = new Set([f.id, ic.id]); __d.commands.remove.run(); return ok; }));
ok('alignment validated on load', await T(() => { const d = __d.parseDiagram(JSON.stringify({ nodes: [{ id: 'a', type: 'rect', x: 0, y: 0, w: 10, h: 10, style: { align: 'left', valign: 'evil' } }, { id: 'b', type: 'frame', x: 0, y: 0, w: 10, h: 10 }], edges: [] })).nodes; return d[0].style.align === 'left' && d[0].style.valign === 'middle' && d[1].style.align === 'left' && d[1].style.valign === 'top'; }));
await T(() => { const t = __d.state.active; t.sel = new Set([t.doc.nodes[2].id]); __d.commands.remove.run(); });
ok('aligned shape removed', (await doc()).nodes.length === 2);
const r0 = d.nodes[0];
await drag(await scr(r0.x + 30, r0.y + 30), await scr(r0.x + 30, r0.y + 130));
d = await doc();
ok('drag moves shape', d.nodes[0].y === r0.y + 100 && d.nodes[0].x === r0.x, JSON.stringify(d.nodes[0]));
ok('tab marked dirty', await page.$eval('.tab.on', (e) => e.classList.contains('dirty')));

// ---- 大きさの変更 ----
await page.mouse.click((await scr(d.nodes[0].x + 10, d.nodes[0].y + 10)).x, (await scr(d.nodes[0].x + 10, d.nodes[0].y + 10)).y);
const se = await page.$('[data-handle="se"]');
ok('resize handles shown', !!se);
const hb = await se.boundingBox();
const k = await T(() => __d.state.active.view.k);
await drag({ x: hb.x + hb.width / 2, y: hb.y + hb.height / 2 }, { x: hb.x + hb.width / 2 + 40 * k, y: hb.y + hb.height / 2 + 20 * k });
d = await doc();
ok('resize via handle', d.nodes[0].w === 160 && d.nodes[0].h === 80, JSON.stringify(d.nodes[0]));
// Shift を押しながらの大きさの変更は縦横比を保つ(角も辺も)
const sdrag = async (handle, dx, dy) => {
  await page.waitForTimeout(500); // 直前の操作と合わせてダブルクリックとみなされないようにする
  const h = await (await page.$(`[data-handle="${handle}"]`)).boundingBox(), c = { x: h.x + h.width / 2, y: h.y + h.height / 2 };
  await page.keyboard.down('Shift'); await drag(c, { x: c.x + dx * k, y: c.y + dy * k }); await page.keyboard.up('Shift');
};
const orig0 = (await doc()).nodes[0];
await sdrag('se', 40, 0);
d = await doc();
ok('shift+corner resize keeps ratio', d.nodes[0].w === 200 && d.nodes[0].h === 100 && d.nodes[0].x === orig0.x && d.nodes[0].y === orig0.y, JSON.stringify(d.nodes[0]));
await page.keyboard.press(`${MOD}+z`);
await sdrag('e', 40, 0);
d = await doc();
ok('shift+edge resize keeps ratio around center', d.nodes[0].w === 200 && d.nodes[0].h === 100 && d.nodes[0].y === orig0.y - 10, JSON.stringify(d.nodes[0]));
await page.keyboard.press(`${MOD}+z`);
ok('undo restores size', JSON.stringify((await doc()).nodes[0]) === JSON.stringify(orig0));
// Shift を押しながらの移動は水平か垂直だけ
await page.waitForTimeout(500);
const from = await scr(orig0.x + orig0.w / 2, orig0.y + orig0.h / 2);
await page.keyboard.down('Shift'); await drag(from, { x: from.x + 50 * k, y: from.y + 20 * k }); await page.keyboard.up('Shift');
d = await doc();
ok('shift+drag moves horizontally only', d.nodes[0].x === orig0.x + 50 && d.nodes[0].y === orig0.y && (await T(() => __d.state.active.sel.size)) === 1, JSON.stringify(d.nodes[0]));
await page.keyboard.press(`${MOD}+z`);
// Shift+クリック(動かさない)は、これまでどおり選択から外す
await page.waitForTimeout(500);
await page.keyboard.down('Shift'); await page.mouse.click(from.x, from.y); await page.keyboard.up('Shift');
ok('shift+click still deselects', await T(() => __d.state.active.sel.size === 0));
d = await doc();

// ---- 線でつなぐ ----
const a = d.nodes[0], b = d.nodes[1];
await page.mouse.move((await scr(a.x + a.w / 2, a.y + a.h / 2)).x, (await scr(a.x + a.w / 2, a.y + a.h / 2)).y);
const dot = await page.$(`[data-connect="right"][data-of="${a.id}"]`);
ok('connection dots on hover', !!dot);
const db = await dot.boundingBox();
await drag({ x: db.x + db.width / 2, y: db.y + db.height / 2 }, await scr(b.x + b.w / 2, b.y + b.h / 2));
d = await doc();
ok('edge created', d.edges.length === 1 && d.edges[0].from === a.id && d.edges[0].to === b.id && d.edges[0].style.arrowEnd, JSON.stringify(d.edges));
ok('edge rendered with arrow', await page.$eval(`[data-edge="${d.edges[0].id}"]`, (g) => !!g.querySelector('polygon')));
const before = await T((id) => __d.edgePoints(__d.state.active.doc, __d.state.active.doc.edges[0]).at(-1), d.edges[0].id);
await T(() => { const n = __d.state.active.doc.nodes[1]; n.y += 200; });
const after = await T(() => __d.edgePoints(__d.state.active.doc, __d.state.active.doc.edges[0]).at(-1));
ok('edge follows moved shape', after.y !== before.y, JSON.stringify([before, after]));
await T(() => { __d.state.active.doc.nodes[1].y -= 200; });

// ---- 双方向の線 ----
ok('bidirectional edges do not overlap', await T(() => {
  const st = { stroke: '#4b5565', dash: false, width: 1.6, route: 'elbow', arrowStart: false, arrowEnd: true };
  const R = (id, x, y) => ({ id, type: 'rect', x, y, w: 120, h: 60, text: '', style: {} });
  const E = (id, from, to, route = 'elbow') => ({ id, from, to, text: 'x', data: [], style: { ...st, route } });
  // 線分どうしが重なる(同一直線上で共有区間がある)か交差するか
  const touch = (p, q, r, s) => { const d = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x); const d1 = d(p, q, r), d2 = d(p, q, s), d3 = d(r, s, p), d4 = d(r, s, q);
    if (d1 === 0 && d2 === 0) return Math.max(Math.min(p.x, q.x), Math.min(r.x, s.x)) <= Math.min(Math.max(p.x, q.x), Math.max(r.x, s.x)) && Math.max(Math.min(p.y, q.y), Math.min(r.y, s.y)) <= Math.min(Math.max(p.y, q.y), Math.max(r.y, s.y));
    return d1 * d2 < 0 && d3 * d4 < 0; };
  const clash = (a, b) => a.slice(1).some((p, i) => b.slice(1).some((q, j) => touch(a[i], p, b[j], q)));
  const mid = (pts) => { const L = pts.slice(1).map((p, i) => Math.hypot(p.x - pts[i].x, p.y - pts[i].y)); let left = L.reduce((x, y) => x + y) * pts.cardAt; for (let i = 0; i < L.length; i++) { if (left <= L[i]) { const t = left / L[i]; return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * t, y: pts[i].y + (pts[i + 1].y - pts[i].y) * t }; } left -= L[i]; } };
  const res = [];
  for (const [bx, by] of [[300, 0], [0, 250], [300, 200], [300, -200], [-300, 200]]) for (const route of ['elbow', 'straight']) {
    const doc = { nodes: [R('a', 0, 0), R('b', bx, by)], edges: [E('e1', 'a', 'b', route), E('e2', 'b', 'a', route)] };
    const p1 = __d.edgePoints(doc, doc.edges[0]), p2 = __d.edgePoints(doc, doc.edges[1]), m1 = mid(p1), m2 = mid(p2);
    res.push(!clash(p1, p2) && Math.hypot(m1.x - m2.x, m1.y - m2.y) > 40);
  }
  // 1本だけなら、これまでどおり辺の中央から引く
  const one = { nodes: [R('a', 0, 0), R('b', 300, 0)], edges: [E('e1', 'a', 'b')] }, q = __d.edgePoints(one, one.edges[0]);
  res.push(q[0].y === 30 && q.cardAt === 0.5);
  // 同じ向きの3本も互いに重ならない
  const three = { nodes: [R('a', 0, 0), R('b', 0, 300)], edges: [E('e1', 'a', 'b'), E('e2', 'b', 'a'), E('e3', 'a', 'b')] }, P = three.edges.map((e) => __d.edgePoints(three, e));
  res.push(!clash(P[0], P[1]) && !clash(P[1], P[2]) && !clash(P[0], P[2]));
  return res.every(Boolean) || res.join();
}) === true);

// ---- 線をつなぐ点の押しやすさ ----
{
  const D = await doc(), A = D.nodes[0], B = D.nodes[1], kk = await T(() => __d.state.active.view.k);
  const c0 = await scr(A.x + A.w / 2, A.y + A.h / 2);
  await page.mouse.move(c0.x, c0.y);
  const dotBox = await page.locator(`[data-connect="bottom"][data-of="${A.id}"]`).boundingBox();
  ok('connection dot hit area is large', dotBox.width >= 24 && dotBox.height >= 24, JSON.stringify(dotBox));
  // 図形の端から点まで、すき間を通ってカーソルを動かしても点が消えない
  const edgeBottom = await scr(A.x + A.w / 2, A.y + A.h);
  await page.mouse.move(edgeBottom.x, edgeBottom.y + 2, { steps: 4 });
  ok('dots stay while moving toward them', !!await page.$(`[data-connect="bottom"][data-of="${A.id}"]`));
  const center = { x: dotBox.x + dotBox.width / 2, y: dotBox.y + dotBox.height / 2 };
  await page.mouse.move(center.x, center.y, { steps: 4 });
  ok('dot under cursor', await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y).closest('[data-connect]'), [center.x, center.y]));
  // 点の端(中心から 10px)を押してもつなげられる。相手の図形の少し外で離してもつながる
  const nEdges = D.edges.length;
  const near = await scr(B.x + B.w / 2, B.y + B.h + 8 / kk);
  await drag({ x: center.x + 10, y: center.y }, near);
  let d2 = await doc();
  ok('drop just outside target connects', d2.edges.length === nEdges + 1 && d2.edges.at(-1).from === A.id && d2.edges.at(-1).to === B.id, JSON.stringify(d2.edges.at(-1)));
  await page.keyboard.press(`${MOD}+z`);
  // 相手の点の上で離すと、その辺につなぐ
  await page.mouse.move(c0.x, c0.y);
  await page.mouse.move(center.x, center.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move((await scr(B.x + B.w / 2, B.y + B.h / 2)).x, (await scr(B.x + B.w / 2, B.y + B.h / 2)).y, { steps: 4 });
  const tb = await page.locator(`[data-connect="top"][data-of="${B.id}"]`).boundingBox();
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2, { steps: 3 });
  ok('target highlighted while connecting', await page.$eval(`[data-connect="top"][data-of="${B.id}"]`, (g) => g.classList.contains('on')));
  await page.mouse.up();
  d2 = await doc();
  ok('drop on target dot sets that side', d2.edges.at(-1).toSide === 'top' && d2.edges.at(-1).fromSide === 'bottom', JSON.stringify(d2.edges.at(-1)));
  await page.keyboard.press(`${MOD}+z`);
  ok('undo removes the extra edges', (await doc()).edges.length === nEdges);
}

// ---- 文字の編集 ----
const c = await scr(b.x + b.w / 2, b.y + b.h / 2);
await page.mouse.dblclick(c.x, c.y);
await page.waitForSelector('#editor:not([hidden])');
ok('editor shows current text', await page.inputValue('#editor') === '判断');
await page.fill('#editor', 'OK?\n<b>x</b>');
await page.keyboard.press(`${MOD}+Enter`);
d = await doc();
ok('text edited', d.nodes[1].text === 'OK?\n<b>x</b>');
ok('text escaped and wrapped in lines', await page.$eval(`[data-node="${b.id}"] text`, (t) => t.querySelectorAll('tspan').length === 2 && !t.querySelector('b')));
const blank = await page.$eval('#canvas', (e) => { const r = e.getBoundingClientRect(); return { x: r.left + 40, y: r.top + 40 }; });
const count = (await doc()).nodes.length;
await page.mouse.dblclick(blank.x, blank.y);
await page.waitForSelector('#editor:not([hidden])');
await page.keyboard.type('メモ');
await page.keyboard.press('Escape');
ok('escape on new text leaves nothing behind', (await doc()).nodes.length === count && await T(() => __d.state.active.past.length) > 0);
await page.mouse.dblclick(blank.x, blank.y);
await page.waitForSelector('#editor:not([hidden])');
await page.keyboard.type('メモ');
await page.mouse.click(blank.x + 300, blank.y + 300);
ok('click outside commits new text', (await doc()).nodes.some((n) => n.type === 'text' && n.text === 'メモ'));
await page.keyboard.press(`${MOD}+z`);
ok('undo removes placed text', (await doc()).nodes.length === count);
await page.click('#palette button[data-shape="text"]');
ok('palette text opens editor', await page.$eval('#editor', (e) => !e.hidden && document.activeElement === e));
await page.keyboard.press('Escape');

// ---- 書式 ----
await page.mouse.click(c.x, c.y);
await page.click('#props .sw button[aria-label="塗り: #e3eefb"]');
ok('fill color applied', (await doc()).nodes[1].style.fill === '#e3eefb');
ok('black, dark gray, red, yellow, dark blue and dark orange fills offered', (await page.$$eval('#props .sw:first-of-type button', (b) => b.map((x) => x.title))).join() === '#ffffff,#f4f5f7,#e6f2f0,#e3eefb,#ece8fb,#fde8ef,#fdecdc,#fff7d6,#e5f4e3,#1f1f1f,#5b6170,#e5484d,#ffd43b,#1f4e9c,#d9601a,なし');
await page.click('#props .sw button[aria-label="塗り: #1f1f1f"]');
ok('dark fill turns the default text white', (await doc()).nodes[1].style.fill === '#1f1f1f' && (await doc()).nodes[1].style.color === '#ffffff');
await page.click('#props .sw button[aria-label="塗り: #1f4e9c"]');
ok('dark blue keeps white text', (await doc()).nodes[1].style.fill === '#1f4e9c' && (await doc()).nodes[1].style.color === '#ffffff');
await page.click('#props .sw button[aria-label="塗り: #d9601a"]');
ok('dark orange keeps white text', (await doc()).nodes[1].style.color === '#ffffff');
await page.click('#props .sw button[aria-label="塗り: #e5484d"]');
ok('dark to dark keeps white text', (await doc()).nodes[1].style.color === '#ffffff');
await page.click('#props .sw button[aria-label="塗り: #ffd43b"]');
ok('light fill brings the text color back', (await doc()).nodes[1].style.fill === '#ffd43b' && (await doc()).nodes[1].style.color === '#1f2430');
await page.click('#props .sw button[aria-label="塗り: #e3eefb"]');
const ep = await T(() => __d.edgePoints(__d.state.active.doc, __d.state.active.doc.edges[0]));
const mid = await scr((ep[1].x + ep[2].x) / 2, (ep[1].y + ep[2].y) / 2);
await page.mouse.click(mid.x, mid.y);
await page.click('#props .seg button:has-text("直線")');
await page.click('#props .seg button:has-text("両端")');
d = await doc();
ok('edge style changed', d.edges[0].style.route === 'straight' && d.edges[0].style.arrowStart && d.edges[0].style.arrowEnd, JSON.stringify(d.edges[0].style));

// ---- やりとりするデータ ----
await page.fill('#props input[aria-label="ラベル"]', 'HTTPS');
await page.keyboard.press('Tab');
await page.click('#props button:has-text("データを追加")');
ok('new data row focused', await T(() => document.activeElement?.getAttribute('aria-label') === 'データ名'));
await page.keyboard.type('注文データ');
// 入力したまま次の行を追加しても、クリックが消えない
await page.click('#props button:has-text("データを追加")');
await page.keyboard.type('注文結果');
await page.locator('#props .drow').nth(1).locator('select').selectOption('backward');
await page.keyboard.press('Enter');
d = await doc();
ok('label and data saved on edge', d.edges[0].text === 'HTTPS' && JSON.stringify(d.edges[0].data) === JSON.stringify([{ name: '注文データ', dir: 'forward' }, { name: '注文結果', dir: 'backward' }]), JSON.stringify(d.edges[0]));
const dirLabels = await page.$$eval('#props .drow select', (s) => s.map((x) => x.selectedOptions[0].textContent));
ok('direction shown with shape names', dirLabels[0] === '開始 → OK?' && dirLabels[1] === 'OK? → 開始', JSON.stringify(dirLabels));
const card = await page.$eval(`[data-edge="${d.edges[0].id}"]`, (g) => [...g.querySelectorAll('text')].map((t) => t.textContent));
ok('card shows label, data and arrows', JSON.stringify(card) === JSON.stringify(['HTTPS', '→', '注文データ', '←', '注文結果']), JSON.stringify(card));
await page.keyboard.press(`${MOD}+z`);
ok('undo removes last added data', (await doc()).edges[0].data.length === 1);
await page.keyboard.press(`${MOD}+Shift+z`);
// 縦の線では上下の矢印にする
const vert = await T(() => { const D = __d.state.active.doc, e = D.edges[0], a = __d.state.active.doc.nodes.find((n) => n.id === e.from), b = D.nodes.find((n) => n.id === e.to); const ox = b.x, oy = b.y; b.x = a.x; b.y = a.y + 300; const svg = __d.exportSvg(D); b.x = ox; b.y = oy; return svg; });
ok('vertical line uses up/down arrows', vert.includes('>↓</text>') && vert.includes('>↑</text>'));
await page.locator('#props .drow').nth(0).locator('button.x').click();
ok('delete data row', JSON.stringify((await doc()).edges[0].data) === JSON.stringify([{ name: '注文結果', dir: 'backward' }]));
await page.keyboard.press(`${MOD}+z`);
ok('undo restores deleted data', (await doc()).edges[0].data.length === 2);
d = await doc();

// ---- コピーと貼り付け、元に戻す ----
await page.mouse.click(c.x, c.y);
await page.keyboard.press(`${MOD}+d`);
ok('duplicate', (await doc()).nodes.filter((n) => n.type === 'diamond').length === 2);
const n1 = (await doc()).nodes.length;
await page.keyboard.press(`${MOD}+z`);
ok('undo', (await doc()).nodes.length === n1 - 1);
await page.keyboard.press(`${MOD}+Shift+z`);
ok('redo', (await doc()).nodes.length === n1);
await page.keyboard.press(`${MOD}+z`);
// 図形を消すと、つながった線も消える
await page.mouse.click(c.x, c.y);
await page.keyboard.press('Delete');
ok('deleting shape removes its edges', (await doc()).edges.length === 0);
await page.keyboard.press(`${MOD}+z`);
ok('undo restores edge', (await doc()).edges.length === 1);

// ---- 保存と読み込み ----
await page.keyboard.press(`${MOD}+s`);
await page.waitForFunction(() => !document.querySelector('.tab.on').classList.contains('dirty'));
const saved = JSON.parse(await readFile('flow.diagram.json'));
ok('saved file content', saved.app === 'Diagram Studio' && saved.version === 1 && saved.nodes.length === d.nodes.length && saved.edges.length === 1);
ok('roundtrip parse', await T((s) => JSON.stringify(__d.parseDiagram(s)) === JSON.stringify(__d.state.active.doc), await readFile('flow.diagram.json')));

for (const [n, t, msg] of [
  ['bad1.diagram.json', '{oops', 'JSON'],
  ['bad2.diagram.json', '{"nodes":[{"id":"a","type":"evil","x":0,"y":0,"w":10,"h":10}],"edges":[]}', '種類'],
  ['bad4.diagram.json', '{"nodes":[{"id":"a","type":"rect","x":0,"y":0,"w":10,"h":10},{"id":"b","type":"rect","x":0,"y":0,"w":10,"h":10}],"edges":[{"id":"e","from":"a","to":"b","data":"x"}]}', 'データ'],
  ['bad3.diagram.json', '{"nodes":[{"id":"a","type":"rect","x":0,"y":0,"w":10,"h":10}],"edges":[{"id":"e","from":"a","to":"zz"}]}', 'つなぎ先'],
]) {
  await put(n, t);
  await page.click('#refresh');
  await page.click(`.row[data-path="${n}"]`);
  await page.waitForTimeout(150);
  const toast = await page.textContent('#toast');
  ok(`reject ${n}`, toast.includes(msg) && (await page.$$('.tab')).length === 1, toast);
}
await put('evil.diagram.json', JSON.stringify({ nodes: [{ id: 'a"><script>__x=1</script>', type: 'rect', x: 0, y: 0, w: 100, h: 50, text: '<img src=x onerror=__x=2>', style: { fill: 'red;}</style><script>__x=3</script>', color: 'url(http://x)' } }], edges: [] }));
await page.click('#refresh');
await page.click('.row[data-path="evil.diagram.json"]');
await page.waitForSelector('.tab.on:has-text("evil")');
await page.waitForTimeout(200);
ok('malicious content inert', await T(() => window.__x === 0 && !document.querySelector('#canvas script, #canvas img')));
ok('invalid colors replaced by defaults', await T(() => __d.state.active.doc.nodes[0].style.fill === '#ffffff' && __d.state.active.doc.nodes[0].style.color === '#1f2430'));
await page.click('.tab:has-text("flow")');

// ---- 書き出し ----
await page.click('[data-cmd=svg]');
await page.waitForSelector('.row[data-path="flow.svg"]');
const svg = await readFile('flow.svg');
ok('svg exported', svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"') && svg.includes('開始') && svg.includes('&lt;b&gt;') && svg.includes('注文データ'));
ok('svg has no external references', !/href|url\(/.test(svg));
ok('svg parses as XML', await T((s) => !new DOMParser().parseFromString(s, 'image/svg+xml').querySelector('parsererror'), svg));
await page.click('[data-cmd=png]');
await page.waitForSelector('.row[data-path="flow.png"]');
const png = await T(async () => { const f = await (await (await navigator.storage.getDirectory()).getFileHandle('flow.png')).getFile(); const b = await createImageBitmap(f); return { type: f.type, w: b.width, h: b.height, sig: [...new Uint8Array(await f.slice(0, 4).arrayBuffer())] }; });
ok('png exported at 2x', png.sig.join() === '137,80,78,71' && png.w > 300, JSON.stringify(png));

// ---- 画像の表示 ----
await page.click('.row[data-path="flow.svg"]');
await page.waitForSelector('.tab.on:has-text("flow.svg")');
await page.waitForFunction(() => document.querySelector('#viewer img').complete);
ok('svg opens in viewer', await T(() => !document.getElementById('viewer').hidden && document.querySelector('#viewer img').src.startsWith('blob:') && document.querySelector('#viewer img').naturalWidth > 300));
ok('palette hidden and edit commands disabled', await T(() => getComputedStyle(document.getElementById('palette')).display === 'none' && document.querySelector('[data-cmd=save]').disabled && document.querySelector('[data-cmd=png]').disabled));
ok('image info shown', /SVG/.test(await page.textContent('#props')) && /px/.test(await page.textContent('#props')));
const z0 = await T(() => __d.state.active.view.k);
const vb = await page.$eval('#viewer', (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
await page.mouse.move(vb.x, vb.y);
await page.keyboard.down(MOD); await page.mouse.wheel(0, -300); await page.keyboard.up(MOD);
ok('ctrl+wheel zooms image', await T(() => __d.state.active.view.k) > z0);
const vx = await T(() => __d.state.active.view.x);
await drag(vb, { x: vb.x + 80, y: vb.y });
ok('drag pans image', Math.round(await T(() => __d.state.active.view.x) - vx) === 80);
await page.click('.row[data-path="flow.png"]');
await page.waitForSelector('.tab.on:has-text("flow.png")');
await page.waitForFunction(() => document.querySelector('#viewer img').complete);
ok('png opens in viewer', await T(() => __d.state.active.kind === 'image' && __d.state.active.w === document.querySelector('#viewer img').naturalWidth));
// 書き出し直すと、開いている画像の表示も新しくなる
const oldUrl = await T(() => __d.state.tabs.find((t) => t.name === 'flow.png').url);
await page.click('#props button:has-text("元の図を開く")');
await page.waitForSelector('.tab.on:has-text("flow")');
ok('back to diagram from image', await T(() => __d.state.active.name === 'flow.diagram.json' && document.getElementById('viewer').hidden && getComputedStyle(document.getElementById('palette')).display !== 'none'));
await page.click('[data-cmd=png]');
await page.waitForFunction((u) => __d.state.tabs.find((t) => t.name === 'flow.png').url !== u, oldUrl);
ok('re-export refreshes open image tab', true);
// スクリプトや外部の参照を含む SVG も、画像として表示するだけで実行も通信もしない
await put('evil.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50" onload="top.__x=5"><script>top.__x=6</script><image href="${O}/svgimg.png" width="10" height="10"/><rect width="100" height="50" fill="red"/></svg>`);
await put('broken.png', 'not an image');
await page.click('#refresh');
await page.click('.row[data-path="evil.svg"]');
await page.waitForSelector('.tab.on:has-text("evil.svg")');
await page.waitForTimeout(300);
ok('svg scripts do not run', await T(() => window.__x === 0));
await page.click('.row[data-path="broken.png"]');
await page.waitForTimeout(200);
ok('broken image shows error and no tab', (await page.textContent('#toast')).includes('画像として表示できません') && !(await page.$('.tab:has-text("broken.png")')));
for (const n of ['evil.svg', 'flow.svg', 'flow.png']) await page.click(`.tab:has-text("${n}") .x`);
await page.click('.tab:has-text("flow")');

// ---- 閉じるときの確認 ----
await page.click('#palette button[data-shape="cloud"]');
await page.click('.tab.on .x');
await page.waitForSelector('.modal:has-text("未保存の変更")');
await page.click('.modal button:has-text("キャンセル")');
ok('close cancelled keeps tab', (await page.$$('.tab')).length === 2, String((await page.$$('.tab')).length));

// ---- グループ ----
await page.click('#tree', { button: 'right', position: { x: 60, y: 400 } });
await page.click('#ctx button:has-text("新しい図")');
await page.locator('.modal input').fill('grp');
await page.keyboard.press('Enter');
await page.waitForSelector('.tab.on:has-text("grp")');
const ids = await T(() => { const f = __d.addShape('frame', 0, 0), a = __d.addShape('rect', -60, -40), b = __d.addShape('rect', 60, 40), c = __d.addShape('ellipse', 400, 0); __d.state.active.sel.clear(); __d.commands.fit.run(); return { f: f.id, a: a.id, b: b.id, c: c.id }; });
const node = async (id) => (await doc()).nodes.find((n) => n.id === id);
const gmid = async (id) => { const n = await node(id); return scr(n.x + n.w / 2, n.y + n.h / 2); };
const ga = await node(ids.a), gf = await node(ids.f);
ok('frame label is 囲み枠', gf.text === '囲み枠');
// 枠を動かしても、中の図形は動かない
await drag(await scr(gf.x + 12, gf.y + gf.h - 12), await scr(gf.x + 62, gf.y + gf.h + 38));
ok('frame moves alone', (await node(ids.f)).x === gf.x + 50 && (await node(ids.a)).x === ga.x && (await node(ids.a)).y === ga.y, JSON.stringify([await node(ids.f), await node(ids.a)]));
ok('group disabled for one shape', await page.$eval('[data-cmd=group]', (b) => b.disabled));
// グループ化
await page.mouse.click(...Object.values(await gmid(ids.a)));
await page.keyboard.down('Shift'); await page.mouse.click(...Object.values(await gmid(ids.b))); await page.keyboard.up('Shift');
await page.keyboard.press(`${MOD}+g`);
let gd = await doc(), gid = gd.nodes.find((n) => n.id === ids.a).group;
ok('ctrl+g groups selection', gid && gd.nodes.find((n) => n.id === ids.b).group === gid && !gd.nodes.find((n) => n.id === ids.c).group && !gd.nodes.find((n) => n.id === ids.f).group);
ok('group buttons reflect state', await page.$eval('[data-cmd=group]', (b) => b.disabled) && !(await page.$eval('[data-cmd=ungroup]', (b) => b.disabled)));
await page.keyboard.press('Escape');
await page.mouse.click(...Object.values(await gmid(ids.a)));
ok('click selects whole group', await T((ids) => { const s = __d.state.active.sel; return s.size === 2 && s.has(ids.a) && s.has(ids.b); }, ids));
ok('group outline and panel title', !!(await page.$('[data-group-box]')) && (await page.textContent('#props h3')).includes('グループ'));
const gb = await node(ids.b), gc = await node(ids.c);
await page.waitForTimeout(500); // 直前のクリックと合わせてダブルクリックとみなされないようにする
await drag(await gmid(ids.a), await (async () => { const p = await gmid(ids.a); return { x: p.x + 60, y: p.y + 40 }; })());
const ma = await node(ids.a), mb = await node(ids.b);
ok('dragging one moves the group', ma.x - ga.x === mb.x - gb.x && ma.y - ga.y === mb.y - gb.y && ma.x !== ga.x && (await node(ids.c)).x === gc.x, JSON.stringify([ga, ma, gb, mb]));
// 複製は別のグループになる
await page.keyboard.press(`${MOD}+d`);
gd = await doc();
const copies = gd.nodes.filter((n) => n.group && n.group !== gid);
ok('duplicate gets its own group', copies.length === 2 && copies[0].group === copies[1].group && gd.nodes.filter((n) => n.group === gid).length === 2);
await page.keyboard.press(`${MOD}+z`);
// 保存と読み込み
await page.keyboard.press(`${MOD}+s`);
await page.waitForFunction(() => !document.querySelector('.tab.on').classList.contains('dirty'));
const gsaved = JSON.parse(await readFile('grp.diagram.json'));
ok('group saved in file', gsaved.nodes.filter((n) => n.group === gid).length === 2);
ok('group survives parse, invalid group dropped', await T(() => {
  const d = __d.parseDiagram(JSON.stringify({ nodes: [{ id: 'a', type: 'rect', x: 0, y: 0, w: 10, h: 10, group: 'g1' }, { id: 'b', type: 'rect', x: 0, y: 0, w: 10, h: 10, group: 'g1' }, { id: 'c', type: 'rect', x: 0, y: 0, w: 10, h: 10, group: '<x>' }, { id: 'd', type: 'rect', x: 0, y: 0, w: 10, h: 10, group: 'solo' }], edges: [] }));
  return d.nodes[0].group === 'g1' && d.nodes[1].group === 'g1' && !('group' in d.nodes[2]) && !('group' in d.nodes[3]);
}));
// グループ解除
await page.mouse.click(...Object.values(await gmid(ids.a)));
await page.keyboard.press(`${MOD}+Shift+g`);
ok('ctrl+shift+g ungroups', (await doc()).nodes.every((n) => !n.group));
await page.keyboard.press('Escape');
await page.mouse.click(...Object.values(await gmid(ids.a)));
ok('after ungroup click selects one', await T(() => __d.state.active.sel.size === 1));
// 右クリックメニューからグループ化し、1つだけ残ったらグループを解く
await page.keyboard.down('Shift'); await page.mouse.click(...Object.values(await gmid(ids.b))); await page.keyboard.up('Shift');
await page.mouse.click(...Object.values(await gmid(ids.b)), { button: 'right' });
await page.click('#ctx button:has-text("グループ化")');
ok('context menu groups', (await doc()).nodes.filter((n) => n.group).length === 2);
await T((id) => { __d.state.active.sel = new Set([id]); __d.commands.remove.run(); }, ids.b);
ok('group with one shape left is dissolved', (await doc()).nodes.every((n) => !n.group));
await page.click('.tab:has-text("flow")');

// ---- 通信 ----
ok('no network at all', reqs.length === 0 && hits.length === 0, reqs.join() + hits.join());
ok('fetch blocked by CSP', await T(async (o) => { try { await fetch(`${o}/x`, { mode: 'no-cors' }); return false; } catch { return true; } }, O));
ok('no page errors', errs.length === 0, errs.join(' / '));

await T(() => { for (const t of __d.state.tabs) t.dirty = false; });
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close().catch(() => {});
process.exit(fail ? 1 : 0);
