// HTML Studio の JSON: 読み取り(大きな整数、エスケープ、エラーの位置)、整形、ツリー表示、エディタの位置への移動
import { chromium } from 'playwright-core';
import http from 'node:http';
import { appHtml, outDir, HTS_HOOK } from './helpers.mjs';

setTimeout(() => { console.log('WATCHDOG'); process.exit(3); }, 90000);
process.on('unhandledRejection', (e) => { console.log('REJECT', String(e).slice(0, 500)); process.exit(2); });
const OUT = outDir('html-studio-json');
const html = appHtml('html-studio', HTS_HOOK);
const hits = [];
const srv = http.createServer((q, r) => { if (q.url !== '/') hits.push(q.url); r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const O = `http://127.0.0.1:${srv.address().port}`;
const b = await chromium.launch({ channel: 'chrome', headless: true });
const page = await (await b.newContext({ viewport: { width: 1300, height: 800 } })).newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
await page.addInitScript(() => { window.showDirectoryPicker = async () => navigator.storage.getDirectory(); });
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('ok  ', n); } else { fail++; console.log('FAIL', n, x); } };
const T = (f, a) => page.evaluate(f, a);
const ta = 'textarea.ed:not([hidden])';
const value = () => page.$eval(ta, (e) => e.value);
const setv = async (v) => { await page.$eval(ta, (e, v) => { e.focus(); e.select(); document.execCommand('insertText', false, v); }, v); await page.waitForTimeout(250); };

const DATA = '{"id":12345678901234567890,"name":"テスト\\u3042\\n","price":1.50,"tags":["a","b"],"nested":{"ok":true,"none":null,"list":[1,2,{"x":-0.5e10}]},"empty":{},"arr":[]}';
await page.goto(O);
await page.waitForSelector('.placeholder');
await T(async (d) => { const r = await navigator.storage.getDirectory(); for await (const [n] of r.entries()) await r.removeEntry(n, { recursive: true }); const h = await r.getFileHandle('data.json', { create: true }); const w = await h.createWritable(); await w.write(d); await w.close(); }, DATA);
await page.click('[data-cmd=openFolder]');
await page.waitForSelector('.row[data-path="data.json"]');
ok('json file has its own icon', !!(await page.$('.row[data-path="data.json"] .ic-json')));

// ---- 読み取りと整形(関数) ----
const fmt = await T((d) => __h.formatJson(d), DATA);
ok('format keeps big integers, decimals and escapes exactly', fmt.includes('"id": 12345678901234567890,') && fmt.includes('"price": 1.50,') && fmt.includes('"name": "テスト\\u3042\\n"') && fmt.includes('"x": -0.5e10'), fmt);
ok('format indents with 4 spaces, empty containers stay short', fmt.startsWith('{\n    "id"') && fmt.includes('\n        "ok": true,') && fmt.includes('"empty": {},') && fmt.endsWith('"arr": []\n}\n'), fmt);
ok('formatting twice gives the same text', await T((f) => __h.formatJson(f) === f, fmt));
ok('format with no indent packs into one line', await T((d) => __h.formatJson(d, '') === d, DATA));
const bad = await T(() => [['{"a":1,}', '最後の項目'], ['{"a" 1}', ':'], ["{'a':1}", 'キー'], ['[1,2', ']'], ['{"a":"x\ny"}', '制御文字'], ['{"a":tru}', '値'], ['{"a":1} x', '余分'], ['', '値がありません']].map(([s, w]) => { try { __h.parseJson(s); return `${s} => no error`; } catch (e) { return e.message.includes(w) && typeof e.pos === 'number' ? '' : `${s} => ${e.message}`; } }).filter(Boolean));
ok('clear errors for common mistakes', bad.length === 0, bad.join(' / '));
ok('BOM is accepted', await T(() => __h.parseJson('﻿{"a":1}').t === 'object'));

// ---- プレビューのツリー ----
await page.click('.row[data-path="data.json"]');
await page.waitForSelector('#preview.json .jv-row');
ok('preview shows a tree with a summary', (await page.textContent('#preview .jv-info')).startsWith('オブジェクト(7 項目)'));
const rows = () => page.$$eval('#preview .jv-row', (e) => e.map((x) => x.textContent));
let r = await rows();
ok('top level open, nested closed with counts', r.includes('id: 12345678901234567890') && r.includes('▶nested: { 3 項目 }') && r.includes('▶tags: [ 2 件 ]'), r.join(' | '));
ok('empty containers shown as {} and [] without a toggle', r.includes('empty: {}') && r.includes('arr: []'), r.join(' | '));
ok('strings shown decoded, big numbers exact', r.includes('name: "テストあ\\n"') && r.includes('price: 1.50'), r.join(' | '));
await page.click('#preview .jv-row:has-text("nested") .jv-tw');
r = await rows();
ok('open a nested object', r.includes('ok: true') && r.includes('none: null') && r.includes('▶list: [ 3 件 ]'), r.join(' | '));
await page.click('#preview button:has-text("すべて開く")');
r = await rows();
ok('open all', r.includes('x: -0.5e10') && r.includes('0: "a"'), r.join(' | '));
await page.click('#preview button:has-text("すべて閉じる")');
ok('close all', (await rows()).some((x) => x === '▶nested: { 3 項目 }'));
await page.click('#preview .jv-row:has-text("price")');
ok('clicking a value selects it in the editor', await page.$eval(ta, (e) => e.value.slice(e.selectionStart, e.selectionEnd)) === '1.50');
await page.screenshot({ path: `${OUT}/json.png` });

// ---- 整形ボタン ----
await page.click('[data-cmd="formatHtml"]');
await page.waitForTimeout(200);
ok('format button formats JSON files', (await value()) === fmt && (await page.textContent('#toast')).includes('JSON を整形しました'));
ok('format button label covers both', (await page.getAttribute('[data-cmd="formatHtml"]', 'title')).includes('JSON'));
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
ok('one undo restores the original', (await value()) === DATA);
await setv('{\n    "a": 1,\n    "b": [1, 2,]\n}');
await page.waitForSelector('#preview .json-err');
ok('invalid JSON: preview shows line and column', (await page.textContent('#preview .json-err')).includes('3 行目') && (await page.textContent('#preview .json-err')).includes('最後の要素'));
await page.click('#preview .json-err button');
ok('jump to the error position', await page.$eval(ta, (e) => e.value.slice(0, e.selectionStart).split('\n').length) === 3);
await page.click('[data-cmd="formatHtml"]');
await page.waitForTimeout(150);
ok('format refuses invalid JSON and keeps the text', (await value()).includes('[1, 2,]') && (await page.textContent('#toast')).includes('整形できません'));
await setv('{"many":[' + Array.from({ length: 450 }, (_, i) => i).join(',') + ']}');
await page.waitForSelector('#preview .jv-row:has-text("many")');
await page.click('#preview .jv-row:has-text("many") .jv-tw');
ok('large arrays are shown in pages', (await page.$$('#preview .jv-row')).length < 260 && (await page.textContent('#preview .jv-more')).includes('250'));
await page.click('#preview .jv-more');
ok('show more', (await page.textContent('#preview .jv-more')).includes('50'));

ok('no network', hits.length === 0, hits.join());
ok('no page errors', errs.length === 0, errs.join(' / '));
await T(() => { for (const t of __h.state.tabs) t.dirty = false; });
console.log(`\n${pass} passed, ${fail} failed`);
await b.close().catch(() => {});
process.exit(fail ? 1 : 0);
