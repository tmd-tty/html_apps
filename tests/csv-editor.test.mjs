// CSV Editor: 値の中の改行や "" を含む CSV の読み書き、文字コード、列の並べ替え、編集、元に戻す、検索、大きなファイル
import { chromium } from 'playwright-core';
import http from 'node:http';
import { appHtml, outDir, MOD } from './helpers.mjs';

setTimeout(() => { console.log('WATCHDOG'); process.exit(3); }, 180000);
process.on('unhandledRejection', (e) => { console.log('REJECT', String(e).slice(0, 500)); process.exit(2); });
const OUT = outDir('csv-editor');
const HOOK = 'window.__c = { S, csvReader, csvLine, encodeText, unmappable, moveColumn, vMetrics, cellP };';
const html = appHtml('csv-editor', HOOK);
const hits = [];
const srv = http.createServer((q, r) => { if (q.url !== '/') hits.push(q.url); r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const O = `http://127.0.0.1:${srv.address().port}`;
const b = await chromium.launch({ channel: 'chrome', headless: true });
const page = await (await b.newContext({ viewport: { width: 1200, height: 760 } })).newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
// ファイルの選択ダイアログは自動操作できないので、ブラウザ内のファイルシステム(OPFS)のファイルを返す
await page.addInitScript(() => {
  window.__pick = 'in.csv'; window.__savePick = 'out.csv';
  window.showOpenFilePicker = async (o) => { const d = await navigator.storage.getDirectory(); return o && o.multiple && window.__picks ? Promise.all(window.__picks.map((n) => d.getFileHandle(n))) : [await d.getFileHandle(window.__pick)]; };
  window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle(window.__savePick, { create: true });
});
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('ok  ', n); } else { fail++; console.log('FAIL', n, x); } };
const T = (f, a) => page.evaluate(f, a);
const writeFile = (name, data) => T(async ([n, d]) => { const r = await navigator.storage.getDirectory(); const h = await r.getFileHandle(n, { create: true }); const w = await h.createWritable(); await w.write(typeof d === 'string' ? d : new Uint8Array(d)); await w.close(); }, [name, data]);
const readFile = (name) => T(async (n) => Array.from(new Uint8Array(await (await (await (await navigator.storage.getDirectory()).getFileHandle(n)).getFile()).arrayBuffer())), name);
const readText = async (name) => Buffer.from(await readFile(name)).toString('utf8');
const open = async (name) => { await T((n) => { window.__pick = n; }, name); await page.click('#openBtn'); await page.waitForFunction((n) => __c.S.name === n && document.querySelector('#progress').hidden, name); };
// ファイル名の列(いちばん左)は、専用のテストで確かめる。ほかのテストでは除いて比べる
const rowsOf = () => T(() => __c.S.rows.map((_, r) => __c.S.view.filter((p) => !__c.S.cols[p].file).map((p) => __c.cellP(r, p))));
const names = () => T(() => __c.S.view.filter((p) => !__c.S.cols[p].file).map((p) => __c.S.cols[p].name));
// c はファイル名の列を除いた位置。表の位置(ファイル名の列も含む)に直す
const viewC = (c) => T((c) => __c.S.view.findIndex((p, i) => !__c.S.cols[p].file && __c.S.view.slice(0, i + 1).filter((x) => !__c.S.cols[x].file).length === c + 1), c);
const cellAt = async (r, c) => `.c[data-r="${r}"][data-c="${await viewC(c)}"]`;
const hd = async (c) => `.h[data-h="${await viewC(c)}"]`;
const key = (k) => page.keyboard.press(k.replace('Mod', MOD));
/** 保存して、保存しましたの通知を待つ */
const saveBy = async (fn) => { await T(() => document.querySelector('#toast').replaceChildren()); await fn(); await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('保存しました'), null, { timeout: 60000 }); };

await page.goto(O);
await page.waitForSelector('#empty h1');

// ---- 読み取り(関数): 塊の境目がどこでも同じ結果になる ----
const TRICKY = 'id,name,memo\r\n1,"Smith, John","line1\r\nline2"\r\n2,"say ""hi""",plain\r\n3,,"a\nb\rc"\r\n4,"",x\r\n';
const split = await T((s) => {
  const whole = []; let rd = __c.csvReader(',', (r) => whole.push(r)); rd.push(s); const info = rd.end();
  const bad = [];
  const run = (parts) => { const out = []; const x = __c.csvReader(',', (r) => out.push(r)); parts.forEach((p) => x.push(p)); x.end(); return JSON.stringify(out); };
  for (let k = 1; k < s.length; k++) if (run([s.slice(0, k), s.slice(k)]) !== JSON.stringify(whole)) bad.push(k);
  if (run([...s]) !== JSON.stringify(whole)) bad.push('1 char each');
  return { whole, info, bad };
}, TRICKY);
ok('quoted comma, quotes and newlines are parsed', JSON.stringify(split.whole) === JSON.stringify([['id', 'name', 'memo'], ['1', 'Smith, John', 'line1\r\nline2'], ['2', 'say "hi"', 'plain'], ['3', '', 'a\nb\rc'], ['4', '', 'x']]), JSON.stringify(split.whole));
ok('CRLF line ending detected', split.info.eol === '\r\n');
ok('same result wherever the chunks are split', split.bad.length === 0, split.bad.slice(0, 5).join(' '));
const misc = await T(() => {
  const p = (s, d = ',') => { const o = []; const r = __c.csvReader(d, (x) => o.push(x)); r.push(s); return [o, r.end()]; };
  return { lf: p('a,b\nc,d')[1].eol, cr: p('a,b\rc,d')[0], noEnd: p('a,"b')[1].unclosed, tab: p('a\t"x\ty"\n', '\t')[0], empty: p('')[0], trailing: p('a,\n')[0] };
});
ok('LF files, lone CR, tabs, unclosed quote, empty and trailing empty field', misc.lf === '\n' && JSON.stringify(misc.cr) === '[["a","b"],["c","d"]]' && misc.noEnd && JSON.stringify(misc.tab) === '[["a","x\\ty"]]' && misc.empty.length === 0 && JSON.stringify(misc.trailing) === '[["a",""]]', JSON.stringify(misc));
ok('csvLine quotes only when needed', await T(() => __c.csvLine(['a', 'b,c', 'say "x"', 'l1\nl2', 'r\r', ''], ',') === 'a,"b,c","say ""x""","l1\nl2","r\r",'));

// ---- 開く ----
await writeFile('in.csv', TRICKY);
await open('in.csv');
ok('opens and shows header names', JSON.stringify(await names()) === '["id","name","memo"]');
ok('data rows exclude the header', (await rowsOf()).length === 4 && (await T(() => __c.S.eol)) === '\r\n' && (await T(() => __c.S.enc)) === 'utf-8');
ok('newline in a cell shown as ↵', (await page.textContent(await cellAt(0, 2))) === 'line1↵line2');
ok('status shows size', (await page.textContent('#dims')).includes('4 行 × 4 列'));
ok('file name column is the leftmost', (await page.textContent('.h[data-h="0"]')) === 'ファイル名' && (await page.textContent('.c[data-r="2"][data-c="0"]')) === 'in.csv');
await page.dblclick('.c[data-r="0"][data-c="0"]');
ok('file name column cannot be edited', (await page.$eval('#editor', (e) => e.hidden)) && (await page.textContent('#toast')).includes('ファイル名の列は編集できません'));
await page.keyboard.press('Escape');
await page.screenshot({ path: `${OUT}/open.png` });

// ---- 列の並べ替え ----
const hBox = async (c) => (await page.$(await hd(c))).boundingBox();
let a = await hBox(0), z = await hBox(2);
await page.mouse.move(a.x + 20, a.y + 10); await page.mouse.down();
await page.mouse.move(a.x + 60, a.y + 10, { steps: 3 });
await page.mouse.move(z.x + z.width - 5, z.y + 10, { steps: 5 });
ok('drop marker while dragging', !!(await page.$('.drop-mark')));
await page.mouse.up();
ok('drag header to the end', JSON.stringify(await names()) === '["name","memo","id"]', JSON.stringify(await names()));
ok('data follows the columns', JSON.stringify((await rowsOf())[0]) === '["Smith, John","line1\\r\\nline2","1"]');
await page.click(await hd(2), { button: 'right' });
await page.click('#ctx button:has-text("先頭へ移動")');
ok('context menu: move to first', JSON.stringify(await names()) === '["id","name","memo"]');
await page.click(await hd(1));
await key('Mod+Shift+ArrowRight');
ok('keyboard: move column right', JSON.stringify(await names()) === '["id","memo","name"]');
await key('Mod+z');
ok('undo column move', JSON.stringify(await names()) === '["id","name","memo"]');
await key('Mod+Shift+z');
ok('redo column move', JSON.stringify(await names()) === '["id","memo","name"]');

// ---- 編集 ----
await page.dblclick(await cellAt(1, 2));
await page.waitForSelector('#editor:not([hidden])');
await key('Mod+a');
await page.keyboard.type('first');
await page.keyboard.press('Alt+Enter');
await page.keyboard.type('second "q"');
await page.keyboard.press('Enter');
ok('edit with a newline (Alt+Enter)', (await rowsOf())[1][2] === 'first\nsecond "q"', JSON.stringify((await rowsOf())[1]));
ok('Enter moves down', JSON.stringify(await T(() => __c.S.sel)) === '{"r":2,"c":3}');
await page.keyboard.type('typed');
await page.keyboard.press('Tab');
ok('typing replaces the cell, Tab moves right', (await rowsOf())[2][2] === 'typed');
await page.click(await cellAt(3, 0));
await page.keyboard.press('Escape');
await page.keyboard.press('Delete');
ok('Delete clears', (await rowsOf())[3][0] === '');
await page.keyboard.press('Enter'); await page.keyboard.type('zzz'); await page.keyboard.press('Escape');
ok('Esc cancels', (await rowsOf())[3][0] === '');
await key('Mod+z');
ok('undo edit', (await rowsOf())[3][0] === '4');
ok('dirty marker', !(await page.$eval('#dirty', (e) => e.hidden)) && (await page.title()).startsWith('●'));
await page.evaluate(() => { const e = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true }); e.clipboardData.setData('text/plain', 'pasted\r\n'); document.querySelector('#grid').dispatchEvent(e); });
ok('paste into a cell', (await rowsOf())[3][0] === 'pasted');

// ---- 行と列 ----
await page.click('.rn[data-rn="0"]', { button: 'right' });
await page.click('#ctx button:has-text("下に行を挿入")');
ok('insert row below', (await rowsOf()).length === 5 && (await rowsOf())[1].every((v) => v === ''));
await page.click('.rn[data-rn="1"]', { button: 'right' });
await page.click('#ctx button:has-text("行を削除")');
ok('delete row', (await rowsOf()).length === 4 && (await rowsOf())[1][0] === '2');
await page.click(await hd(0), { button: 'right' });
await page.click('#ctx button:has-text("右に列を挿入")');
ok('insert column', JSON.stringify(await names()) === '["id","列4","memo","name"]');
await page.dblclick(await hd(1));
await page.waitForSelector('#dlg[open] input');
await page.fill('#dlg input', 'note'); await page.keyboard.press('Enter');
ok('rename column by double-click', JSON.stringify(await names()) === '["id","note","memo","name"]');
await page.click(await hd(1), { button: 'right' });
await page.click('#ctx button:has-text("列を削除")');
ok('delete column', JSON.stringify(await names()) === '["id","memo","name"]');
await key('Mod+z');
ok('undo delete column', JSON.stringify(await names()) === '["id","note","memo","name"]');
await key('Mod+z'); await key('Mod+z');
ok('undo rename and insert', JSON.stringify(await names()) === '["id","memo","name"]');

// ---- 見出しの切り替え ----
await page.click('#headerChk');
ok('header off: names become a row', JSON.stringify((await rowsOf())[0]) === '["id","memo","name"]' && (await rowsOf()).length === 5);
await key('Mod+z');
ok('undo header toggle', (await rowsOf()).length === 4 && (await page.isChecked('#headerChk')));

// ---- 検索 ----
await key('Mod+f');
await page.keyboard.type('smith');
await page.keyboard.press('Enter');
ok('find (case-insensitive)', JSON.stringify(await T(() => __c.S.sel)) === '{"r":0,"c":3}' && !!(await page.$('.c.sel')));
await page.keyboard.type('zzzz'); await page.keyboard.press('Enter');
ok('not found message', (await page.textContent('#toast')).includes('見つかりません'));
await page.keyboard.press('Escape');

// ---- 保存 ----
await saveBy(() => key('Mod+s'));
const saved = await readText('in.csv');
const expect = 'id,memo,name\r\n1,"line1\r\nline2","Smith, John"\r\n2,plain,"first\nsecond ""q"""\r\n3,"a\nb\rc",typed\r\npasted,x,\r\n';
ok('overwrite save: columns in new order, quoted, CRLF', saved === expect, JSON.stringify(saved));
ok('saved file reads back the same', await T((s) => { const o = []; const r = __c.csvReader(',', (x) => o.push(x)); r.push(s); r.end(); return o.length === 5 && o[2][2] === 'first\nsecond "q"' && o[3][1] === 'a\nb\rc'; }, saved));
await page.selectOption('#eolSel', '\n');
await saveBy(() => page.click('#saveAsBtn'));
ok('save as with LF (newlines inside values kept)', (await readText('out.csv')) === 'id,memo,name\n1,"line1\r\nline2","Smith, John"\n2,plain,"first\nsecond ""q"""\n3,"a\nb\rc",typed\npasted,x,\n', JSON.stringify(await readText('out.csv')));

// ---- 文字コード ----
const SJ = 'コード,名前\r\n1,"日本語①\r\n半角ｶﾅ"\r\n2,髙橋\r\n';
const sjBytes = await T((s) => Array.from(__c.encodeText(s, 'shift_jis')), SJ);
ok('Shift_JIS encoder: known bytes', sjBytes.slice(0, 2).join() === [0x83, 0x52].join() && sjBytes.includes(0xB6));
await writeFile('sj.csv', sjBytes);
await open('sj.csv');
ok('Shift_JIS detected and decoded', (await T(() => __c.S.enc)) === 'shift_jis' && JSON.stringify(await names()) === '["コード","名前"]' && (await rowsOf())[0][1] === '日本語①\r\n半角ｶﾅ' && (await rowsOf())[1][1] === '髙橋', JSON.stringify(await rowsOf()));
await page.dblclick(await cellAt(1, 0)); await key('Mod+a'); await page.keyboard.type('2'); await page.keyboard.press('Enter'); // 変えない編集
await saveBy(() => key('Mod+s'));
const rt = await readFile('sj.csv');
ok('Shift_JIS round trip keeps bytes', rt.join() === sjBytes.join(), `${rt.length}/${sjBytes.length} ${rt.findIndex((x, i) => x !== sjBytes[i])} ${rt.slice(0, 40)} | ${sjBytes.slice(0, 40)}`);
await page.dblclick(await cellAt(1, 1)); await page.keyboard.type('🍣'); await page.keyboard.press('Enter');
await key('Mod+s');
await page.waitForSelector('#dlg[open]');
ok('warns about characters Shift_JIS cannot hold', (await page.textContent('#dlg')).includes('🍣'));
await saveBy(() => page.click('#dlg button:has-text("UTF-8 で保存")'));
const u8 = await readFile('sj.csv');
ok('saved as UTF-8 with BOM instead', u8.slice(0, 3).join() === '239,187,191' && Buffer.from(u8.slice(3)).toString('utf8').includes('髙橋🍣'));
await writeFile('bom.csv', [0xEF, 0xBB, 0xBF, ...Buffer.from('a;b\nあ;"x;y"\n')]);
await open('bom.csv');
ok('BOM UTF-8, semicolon and LF detected', (await T(() => [__c.S.enc, __c.S.delim, __c.S.eol].join('|'))) === 'utf-8-bom|;|\n' && (await rowsOf())[0][1] === 'x;y');
ok('format selects follow the file', (await page.$eval('#delimSel', (e) => e.value)) === ';' && (await page.$eval('#encSel', (e) => e.value)) === 'utf-8-bom');

// ---- 列の一覧 ----
await writeFile('cols.csv', 'a,b,c,d,e,f\r\n1,2,3,4,5,6\r\n');
await open('cols.csv');
const order = async () => (await names()).join('');
const items = () => page.$$eval('#cpList .cl', (e) => e.map((x) => x.textContent).filter((t) => !t.endsWith('ファイル'))); // ファイル名の列は1番
const item = (n) => `#cpList .cl:has(.nm:text-is("${n}"))`;
await page.click('#colsBtn');
await page.waitForSelector('#colPanel:not([hidden])');
ok('column list shows number and name', JSON.stringify(await items()) === '["2a","3b","4c","5d","6e","7f"]', JSON.stringify(await items()));
ok('grid narrows beside the panel', (await page.$eval('#grid', (e) => e.getBoundingClientRect().right)) <= 1200 - 320 + 1);
await page.click(item('c'));
ok('clicking a column selects it in the grid too', (await T(() => __c.S.sel.c)) === 3 && !!(await page.$(`${item('c')}.picked`)));
await page.click('[data-mv="up"]');
ok('move up button', (await order()) === 'acbdef');
ok('list shows the original number', JSON.stringify((await items())[1]) === '"3c元 3"', JSON.stringify(await items()));
ok('grid data follows', JSON.stringify((await rowsOf())[0]) === '["1","3","2","4","5","6"]');
await page.click(item('d'));
await page.click(item('f'), { modifiers: ['Shift'] });
ok('Shift+click picks a range', (await page.$$('#cpList .cl.picked')).length === 3);
await page.click('[data-mv="top"]');
ok('move several to the top at once', (await order()) === 'defacb');
await page.click(item('a'));
await page.click(item('b'), { modifiers: [MOD] });
await page.click('[data-mv="bottom"]');
ok(`${MOD}+click adds, move to the bottom keeps their order`, (await order()) === 'defcab', await order());
await page.click(item('c'));
await page.fill('#cpTo', '1');
await page.press('#cpTo', 'Enter');
ok('move to a numbered position', (await order()) === 'cdefab');
await page.click(item('f'));
await page.keyboard.press('Alt+ArrowUp'); await page.keyboard.press('Alt+ArrowUp');
ok('Alt+↑ in the list', (await order()) === 'cfdeab');
await page.keyboard.press('Alt+End');
ok('Alt+End in the list', (await order()) === 'cdeabf');
await page.keyboard.press('ArrowUp'); await page.keyboard.press('Shift+ArrowUp');
await page.keyboard.press('Alt+Home');
ok('arrow keys pick, Shift extends', (await order()) === 'abcdef', await order());
// ドラッグ: e を c の前へ
let ib = await (await page.$(item('e'))).boundingBox(), tb = await (await page.$(item('c'))).boundingBox();
await page.mouse.move(ib.x + 40, ib.y + 14); await page.mouse.down();
await page.mouse.move(ib.x + 40, ib.y + 4, { steps: 3 });
await page.mouse.move(tb.x + 40, tb.y + 6, { steps: 6 });
ok('drop marker in the list', !!(await page.$('#cpList .cl-mark')));
await page.mouse.up();
ok('drag in the list', (await order()) === 'abecdf', await order());
// 複数をドラッグ: a と b を末尾へ
await page.click(item('a')); await page.click(item('b'), { modifiers: ['Shift'] });
ib = await (await page.$(item('a'))).boundingBox(); tb = await (await page.$(item('f'))).boundingBox();
await page.mouse.move(ib.x + 40, ib.y + 14); await page.mouse.down();
await page.mouse.move(ib.x + 40, ib.y + 24, { steps: 3 });
await page.mouse.move(tb.x + 40, tb.y + tb.height - 3, { steps: 8 });
await page.mouse.up();
ok('drag several at once', (await order()) === 'ecdfab', await order());
await key('Mod+z');
ok('one undo per move', (await order()) === 'abecdf');
await page.fill('#cpFilter', 'D');
ok('filter by name keeps the real numbers', JSON.stringify(await items()) === '["5d元 4"]', JSON.stringify(await items()));
await page.fill('#cpFilter', '');
await page.click('#cpReset');
ok('back to the original order', (await order()) === 'abcdef');
await page.dblclick(item('b'));
await page.waitForSelector('#dlg[open] input');
await page.fill('#dlg input', 'bee'); await page.keyboard.press('Enter');
ok('double-click renames', (await order()) === 'abeecdef' && !!(await page.$(item('bee'))));
await page.click(await hd(3), { button: 'right' });
await page.click('#ctx button:has-text("右に列を挿入")');
ok('list follows inserted columns', (await items()).length === 7 && (await items())[4].startsWith('6列7'));
await page.click(await hd(4), { button: 'right' });
await page.click('#ctx button:has-text("列を削除")');
ok('list follows deleted columns', (await items()).length === 6);
await page.screenshot({ path: `${OUT}/columns.png` });
await page.click('#cpList'); await page.keyboard.press('Escape');
ok('Esc closes the list', await page.$eval('#colPanel', (e) => e.hidden));
await page.click(await hd(5), { button: 'right' });
await page.click('#ctx button:has-text("列の一覧(表示と並べ替え)")');
ok('header menu opens the list with that column picked', !(await page.$eval('#colPanel', (e) => e.hidden)) && JSON.stringify(await page.$$eval('#cpList .cl.picked .nm', (e) => e.map((x) => x.textContent))) === '["f"]');
await saveBy(() => key('Mod+s'));
ok('saved in the listed order', (await readText('cols.csv')) === 'a,bee,c,d,e,f\r\n1,2,3,4,5,6\r\n', JSON.stringify(await readText('cols.csv')));
await page.click('#cpClose');

// ---- 行のマージ ----
await writeFile('base.csv', 'ID,氏名,部署\r\n1,田中,営業\r\n2,鈴木,開発\r\n');
await writeFile('add1.csv', '部署,ＩＤ,氏名,メール\r\n総務,3,佐藤,"s@x.jp"\r\n開発,2,鈴木,\r\n');
await writeFile('add2.csv', '氏名,ID,備考\r\n"山田\r\n太郎",4,"a,b"\r\n');
await open('base.csv');
await T(() => { window.__picks = ['add1.csv', 'add2.csv']; });
await page.click('#mergeBtn');
await page.waitForSelector('#dlg[open] .mg-map');
const mapRows = () => page.$$eval('#dlg .mg-map tbody tr', (rs) => rs.map((r) => [r.querySelector('.src').textContent, r.querySelector('select').selectedOptions[0].textContent, r.querySelector('.tag').textContent].join('|')));
ok('columns matched by name, not position', JSON.stringify(await mapRows()) === JSON.stringify(['部署|3: 部署|名前が一致', 'ＩＤ / ID|1: ID|名前が一致', '氏名|2: 氏名|名前が一致', 'メール|＋ 新しい列として追加|新しい列', '備考|＋ 新しい列として追加|新しい列']), JSON.stringify(await mapRows()));
ok('note when every column has a source', (await page.textContent('#dlg .jx-note')).includes('すべて'));
await page.selectOption('#dlg .mg-map tbody tr:nth-child(5) select', 'skip');
ok('a column can be skipped', (await mapRows())[4] === '備考|取り込まない|取り込まない');
await page.selectOption('#dlg .mg-map tbody tr:nth-child(4) select', { label: '3: 部署' });
ok('one target per column: the old one becomes new', (await mapRows())[0] === '部署|＋ 新しい列として追加|新しい列', JSON.stringify(await mapRows()));
await page.selectOption('#dlg .mg-map tbody tr:nth-child(1) select', { label: '3: 部署' });
ok('choose the target back', JSON.stringify((await mapRows()).slice(0, 4)) === JSON.stringify(['部署|3: 部署|指定', 'ＩＤ / ID|1: ID|名前が一致', '氏名|2: 氏名|名前が一致', 'メール|＋ 新しい列として追加|新しい列']), JSON.stringify(await mapRows()));
ok('no option for the file name: always filled', !(await page.$('#dlg label:has-text("ファイル名")')));
await page.click('#dlg button:has-text("行を追加")');
await page.waitForFunction(() => __c.S.rows.length > 2);
ok('merged columns: existing + new ones at the end', (await names()).join() === 'ID,氏名,部署,メール', (await names()).join());
const fileVals = () => T(() => { const f = __c.S.view.find((p) => __c.S.cols[p].file); return __c.S.rows.map((_, r) => __c.cellP(r, f)); });
ok('merged rows show their own file name in the file name column', JSON.stringify(await fileVals()) === JSON.stringify(['base.csv', 'base.csv', 'add1.csv', 'add1.csv', 'add2.csv']), JSON.stringify(await fileVals()));
let mr = await rowsOf();
ok('rows mapped by name, duplicate kept (dedupe off), newline kept', JSON.stringify(mr) === JSON.stringify([['1', '田中', '営業', ''], ['2', '鈴木', '開発', ''], ['3', '佐藤', '総務', 's@x.jp'], ['2', '鈴木', '開発', ''], ['4', '山田\r\n太郎', '', '']]), JSON.stringify(mr));
await key('Mod+z');
ok('one undo removes merged rows and columns', (await rowsOf()).length === 2 && (await names()).join() === 'ID,氏名,部署');
await key('Mod+Shift+z');
ok('redo merge', (await rowsOf()).length === 5);
await key('Mod+z');
await page.click('#mergeBtn');
await page.waitForSelector('#dlg[open] .mg-map');
await page.click('#dlg label:has-text("同じ内容の行") input');
await page.click('#dlg button:has-text("行を追加")');
await page.waitForFunction(() => __c.S.rows.length > 2);
mr = await rowsOf();
ok('dedupe compares the merged values', mr.length === 4 && mr[2].join() === '3,佐藤,総務,s@x.jp,' && (await page.textContent('#toast')).includes('同じ内容の 1 行'), JSON.stringify(mr));
await saveBy(() => key('Mod+s'));
ok('merged file saved', (await readText('base.csv')) === 'ID,氏名,部署,メール,備考\r\n1,田中,営業,,\r\n2,鈴木,開発,,\r\n3,佐藤,総務,s@x.jp,\r\n4,"山田\r\n太郎",,,"a,b"\r\n', JSON.stringify(await readText('base.csv')));
// ---- 列の表示と非表示、JSON の中の項目 ----
await writeFile('json.csv', 'id,data\r\n1,"{""name"":""A"",""n"":12345678901234567890,""tags"":[1,2],""addr"":{""city"":""Tokyo"",""zip"":""100""}}"\r\n2," {""name"":""B"",""extra"":true,""addr"":null}"\r\n3,not json\r\n4,\r\n');
await open('json.csv');
await page.click('#colsBtn');
await page.waitForSelector('#colPanel:not([hidden])');
const colItem = (n) => `#cpList .cl:has(.nm:text-is("${n}"))`;
const keyItem = (n) => `#cpList .kl:has(.nm:text-is("${n}"))`;
const keyNames = () => page.$$eval('#cpList .kl', (e) => e.map((x) => x.querySelector('.nm').textContent + ':' + x.querySelector('.org').textContent));
ok('JSON column has an expander, others do not', !!(await page.$(`${colItem('data')} .tw:not(.none)`)) && !!(await page.$(`${colItem('id')} .tw.none`)));
await page.click(`${colItem('data')} .tw`);
await page.waitForSelector('#cpList .kl input');
ok('JSON keys listed with counts', JSON.stringify(await keyNames()) === JSON.stringify(['name:2 件', 'n:1 件', 'tags:1 件', 'addr:2 件', 'extra:1 件']), JSON.stringify(await keyNames()));
await page.click(`${keyItem('name')} input`);
ok('checked key shown as a column right after the source', (await names()).join() === 'id,data,data.name', (await names()).join());
ok('values taken from the JSON', JSON.stringify((await rowsOf()).map((r) => r[2])) === '["A","B","",""]');
ok('JSON column header is marked', !!(await page.$(`${await hd(2)}.hj`)));
await page.click(`${keyItem('n')} input`);
ok('big number kept as written', (await rowsOf())[0][3] === '12345678901234567890' && (await names()).join() === 'id,data,data.name,data.n');
await page.click(`${keyItem('addr')} .tw`);
ok('nested keys shown under their parent', JSON.stringify(await keyNames()) === JSON.stringify(['name:2 件', 'n:1 件', 'tags:1 件', 'addr:2 件', 'city:1 件', 'zip:1 件', 'extra:1 件']), JSON.stringify(await keyNames()));
await page.click(`${keyItem('city')} input`);
await page.click(`${keyItem('tags')} input`);
ok('nested value and array as JSON text', (await names()).join() === 'id,data,data.name,data.n,data.addr.city,data.tags' && JSON.stringify((await rowsOf())[0].slice(4)) === '["Tokyo","[1,2]"]', JSON.stringify(await rowsOf()));
const addrBox = () => page.$eval(`${keyItem('addr')} input`, (x) => [x.checked, x.indeterminate]);
ok('parent shows partial when some children are shown', JSON.stringify(await addrBox()) === '[false,true]');
await page.click(`${keyItem('addr')} input`);
ok('checking a parent shows all its children', (await names()).join() === 'id,data,data.name,data.n,data.addr.city,data.tags,data.addr.zip' && JSON.stringify(await addrBox()) === '[true,false]' && (await page.isChecked(`${keyItem('zip')} input`)), (await names()).join());
await page.click(`${keyItem('addr')} input`);
ok('unchecking a parent removes all its children', (await names()).join() === 'id,data,data.name,data.n,data.tags' && JSON.stringify(await addrBox()) === '[false,false]');
await key('Mod+z');
ok('undo restores the children', (await names()).join() === 'id,data,data.name,data.n,data.addr.city,data.tags,data.addr.zip');
await key('Mod+z');
ok('one undo per parent click', (await names()).join() === 'id,data,data.name,data.n,data.addr.city,data.tags');
await page.dblclick(await cellAt(0, 2));
ok('JSON columns cannot be edited', (await page.$eval('#editor', (e) => e.hidden)) && (await page.textContent('#toast')).includes('編集できません'));
await page.click(`${colItem('data')} input.vis`);
ok('hide a column with its checkbox', (await names()).join() === 'id,data.name,data.n,data.addr.city,data.tags' && (await page.textContent('#dims')).includes('非表示 1 列'));
ok('JSON columns still work when the source is hidden', (await rowsOf())[1][1] === 'B');
ok('hidden column stays in the list, struck out', !!(await page.$(`${colItem('data')}.off`)) && !(await page.isChecked(`${colItem('data')} input.vis`)));
await page.click(`${keyItem('n')} input`);
ok('uncheck a key removes its column', (await names()).join() === 'id,data.name,data.addr.city,data.tags');
await key('Mod+z');
ok('undo brings it back', (await names()).join() === 'id,data.name,data.n,data.addr.city,data.tags' && (await page.isChecked(`${keyItem('n')} input`)));
await saveBy(() => key('Mod+s'));
ok('normal save keeps hidden columns and leaves JSON columns out', (await readText('json.csv')).startsWith('id,data\r\n1,"{""name"":""A""'), JSON.stringify((await readText('json.csv')).slice(0, 40)));
await page.check('#cpSaveView');
await T(() => { window.__savePick = 'json-view.csv'; });
await saveBy(() => page.click('#saveAsBtn'));
ok('save as shown: visible columns with JSON values and the file name', (await readText('json-view.csv')) === 'ファイル名,id,data.name,data.n,data.addr.city,data.tags\r\njson.csv,1,A,12345678901234567890,Tokyo,"[1,2]"\r\njson.csv,2,B,,,\r\njson.csv,3,,,,\r\njson.csv,4,,,,\r\n', JSON.stringify(await readText('json-view.csv')));
await page.uncheck('#cpSaveView');
await page.click(await hd(0), { button: 'right' });
await page.click('#ctx button:has-text("列を隠す")');
ok('hide from the header menu', (await names()).join() === 'data.name,data.n,data.addr.city,data.tags');
await page.click('#cpShowAll');
ok('show all', (await names()).join() === 'id,data,data.name,data.n,data.addr.city,data.tags');
await page.click(colItem('id'));
await page.click(colItem('data.n'), { modifiers: [MOD] });
await page.click('#cpOnly');
ok('show only the picked columns', (await names()).join() === 'id,data.n');
await key('Mod+z');
ok('undo show only', (await names()).join() === 'id,data,data.name,data.n,data.addr.city,data.tags');
await page.click(colItem('data'));
await page.keyboard.press(' ');
ok('Space toggles the picked columns', (await names()).join() === 'id,data.name,data.n,data.addr.city,data.tags');
await page.keyboard.press(' ');
ok('Space again shows them', (await names()).join() === 'id,data,data.name,data.n,data.addr.city,data.tags');
await page.click(`${colItem('data.name')} input.vis`);
ok('unchecking a JSON column removes it', (await names()).join() === 'id,data,data.n,data.addr.city,data.tags' && !(await page.isChecked(`${keyItem('name')} input`)));
await page.click(colItem('ファイル名'));
await page.click(colItem('data.tags'), { modifiers: ['Shift'] });
await page.click(`${colItem('ファイル名')} input.vis`);
ok('hiding every column is refused', (await names()).length === 5 && (await page.textContent('#toast')).includes('1列は表示'));
await page.screenshot({ path: `${OUT}/json.png` });
await page.click('#cpReset');
await page.click('#cpClose');
await saveBy(() => key('Mod+s'));

// ---- 大きなファイル ----
const N = 400000; // 高さがブラウザの上限を超え、スクロールを縮めて使う大きさ
await T(async (n) => {
  const parts = ['no,name,memo,amount,date\r\n'];
  for (let i = 1; i <= n; i++) parts.push(`${i},名前${i},${i % 1000 === 0 ? `"multi\r\nline ${i}"` : `メモ ${i}`},${i * 3},2026${String(i % 12 + 1).padStart(2, '0')}01\r\n`);
  const r = await navigator.storage.getDirectory(); const h = await r.getFileHandle('big.csv', { create: true }); const w = await h.createWritable(); await w.write(new Blob(parts)); await w.close();
}, N);
const t0 = Date.now();
await open('big.csv');
const secs = (Date.now() - t0) / 1000;
ok(`large file loads (${N} rows, ${secs.toFixed(1)}s)`, (await rowsOf().then((r) => r.length)) === N && secs < 30);
ok('only visible rows are in the DOM', (await page.$$('.r')).length < 60);
ok('quoted newline in a large file', (await T(() => __c.S.rows[999][2])) === 'multi\r\nline 1000');
await page.click(await cellAt(0, 0));
await key('Mod+ArrowDown');
await page.waitForTimeout(100);
ok('jump to the last row', (await page.textContent(`.rn[data-rn="${N - 1}"]`)) === String(N) && !!(await page.$(`${await cellAt(N - 1, 0)}.sel`)));
const m = await T(() => __c.vMetrics());
ok('scroll height stays within browser limits', m.sizerH <= 8000000 && m.maxVirtual > m.maxScroll);
await page.click(await hd(4), { button: 'right' });
await page.click('#ctx button:has-text("先頭へ移動")');
ok('moving a column of a large file is instant', JSON.stringify((await names()).slice(0, 2)) === '["date","no"]');
await page.screenshot({ path: `${OUT}/big.png` });
await T(() => { window.__savePick = 'big-out.csv'; });
await saveBy(() => page.click('#saveAsBtn'));
const head = await T(async () => { const f = await (await (await navigator.storage.getDirectory()).getFileHandle('big-out.csv')).getFile(); return [f.size, await f.slice(0, 120).text(), await f.slice(f.size - 60).text()]; });
ok('large file saved in the new column order', head[1].startsWith('date,no,name,memo,amount\r\n20260201,1,名前1,メモ 1,3\r\n') && head[2].endsWith(`,${N},名前${N},"multi\r\nline ${N}",${N * 3}\r\n`), JSON.stringify(head));

// ---- 空のファイル ----
await writeFile('empty.csv', '');
await open('empty.csv');
ok('empty file opens', (await page.textContent('#dims')).includes('0 行'));

ok('no network', hits.length === 0, hits.join());
ok('no page errors', errs.length === 0, errs.join(' / '));
console.log(`\n${pass} passed, ${fail} failed`);
await b.close().catch(() => {});
process.exit(fail ? 1 : 0);
