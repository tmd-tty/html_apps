// Markdown Studio: Excel などのセルを貼り付けると Markdown の表にする(見出し、右寄せ、| と改行の扱い、前後の空行、そのまま貼る場合)
import { chromium } from 'playwright-core';
import http from 'node:http';
import { appHtml, MD_HOOK, MOD } from './helpers.mjs';

setTimeout(() => { console.log('WATCHDOG'); process.exit(3); }, 90000);
process.on('unhandledRejection', (e) => { console.log('REJECT', String(e).slice(0, 500)); process.exit(2); });
const html = appHtml('markdown-studio', MD_HOOK);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0, '127.0.0.1');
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
const setText = (text, caret) => page.$eval(ta, (e, [text, caret]) => { e.focus(); e.select(); document.execCommand('insertText', false, text); const i = caret == null ? text.length : caret; e.setSelectionRange(i, i); }, [text, caret]);
/** 表計算ソフトからの貼り付けと同じ内容(文字と HTML の表)で paste を起こす。表にしたら true */
const paste = (plain, withHtml = true) => page.$eval(ta, (e, [plain, withHtml]) => {
  const dt = new DataTransfer();
  dt.setData('text/plain', plain);
  if (withHtml) dt.setData('text/html', '<html><body><table><tr><td>x</td></tr></table></body></html>');
  const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
  e.dispatchEvent(ev);
  return ev.defaultPrevented;
}, [plain, withHtml]);
const EXCEL = '品目\t数量\t単価\t備考\r\nりんご\t3\t1,200\t青森産\r\nみかん\t12\t¥300\t\r\n';

await page.goto(O);
await page.waitForSelector('.placeholder');
await T(async () => { const r = await navigator.storage.getDirectory(); for await (const [n] of r.entries()) await r.removeEntry(n, { recursive: true }); const h = await r.getFileHandle('a.md', { create: true }); const w = await h.createWritable(); await w.write(''); await w.close(); });
await page.click('[data-cmd=openFolder]');
await page.waitForSelector('.row[data-path="a.md"]');
await page.click('.row[data-path="a.md"]');
await page.waitForSelector(ta);

// ---- 基本 ----
await setText('# 一覧\n\n');
ok('excel cells are converted', await paste(EXCEL));
const v1 = await value();
ok('header, separator, aligned columns, numeric columns right-aligned', v1 === '# 一覧\n\n| 品目   | 数量 |  単価 | 備考   |\n| ------ | ---: | ----: | ------ |\n| りんご |    3 | 1,200 | 青森産 |\n| みかん |   12 |  ¥300 |        |\n', JSON.stringify(v1));
ok('caret after the table', await page.$eval(ta, (e) => e.value.slice(0, e.selectionStart).endsWith('|        |')));
await page.waitForTimeout(400);
ok('preview renders a table', await page.$$eval('#preview table tr', (e) => e.length) === 3 && await page.$eval('#preview table td:nth-child(3)', (e) => getComputedStyle(e).textAlign) === 'right');
ok('toast explains how to paste as is', (await page.textContent('#toast')).includes('Shift+V') || (await page.textContent('#toast')).includes('⌘⇧V'));
await page.keyboard.press(`${MOD}+z`);
ok('one undo restores the text before pasting', (await value()) === '# 一覧\n\n', JSON.stringify(await value()));

// ---- 特別な文字 ----
await setText('');
await paste('名前\tメモ\r\nA|B\t"1行目\r\n2行目"\r\n"引用"\t"そのまま ""付き"""\r\n');
const v2 = (await value()).split('\n');
ok('pipes escaped, line breaks in cells become <br>, quoted cells read', /^\| A\\\|B +\| 1行目<br>2行目 +\|$/.test(v2[2]) && /^\| 引用 +\| そのまま "付き" +\|$/.test(v2[3]), JSON.stringify(v2));
await setText('');
await paste('a\tb\tc\r\n1\r\n');
ok('short rows padded to the widest row', (await value()).split('\n')[2].split('|').length === 5, JSON.stringify(await value()));

// ---- 前後の空行 ----
await setText('前の文章後の文章', 4);
await paste('x\ty\r\n1\t2\r\n');
ok('pasted in the middle of a line: blank lines around the table', (await value()).startsWith('前の文章\n\n|') && (await value()).endsWith('|\n\n後の文章'), JSON.stringify(await value()));
await setText('段落\n', 3);
await paste('x\ty\r\n1\t2\r\n');
ok('right after a paragraph line: a blank line before the table', (await value()).startsWith('段落\n\n|'), JSON.stringify(await value()));

// ---- 表にしない場合 ----
await setText('```\n\n```\n', 4);
ok('inside a code block: paste as is', !(await paste(EXCEL)));
await setText('');
ok('tab-separated text without a table (e.g. code): paste as is', !(await paste('\tindent\tcode\n', false)));
ok('a single cell: paste as is', !(await paste('ひとつ\r\n')));
ok('a single column: paste as is', !(await paste('a\r\nb\r\n')));
await page.focus(ta);
await page.keyboard.down('Shift'); await page.keyboard.down(process.platform === 'darwin' ? 'Meta' : 'Control');
await page.$eval(ta, (e) => e.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV', key: 'V', shiftKey: true, ctrlKey: !navigator.platform.includes('Mac'), metaKey: navigator.platform.includes('Mac'), bubbles: true })));
await page.keyboard.up('Shift'); await page.keyboard.up(process.platform === 'darwin' ? 'Meta' : 'Control');
ok('Ctrl+Shift+V pastes as is', !(await paste(EXCEL)));
ok('next normal paste converts again', await paste(EXCEL));

ok('no page errors', errs.length === 0, errs.join(' / '));
await T(() => { for (const t of __mds.state.tabs) t.dirty = false; });
console.log(`\n${pass} passed, ${fail} failed`);
await b.close().catch(() => {});
process.exit(fail ? 1 : 0);
