// Markdown Studio の絵文字入力: 開き方、検索(ひらがな・カタカナ・英語)、挿入と元に戻す、選択範囲の置き換え、最近使ったもの、キーボード操作、プレビュー
import { chromium } from 'playwright-core';
import http from 'node:http';
import { appHtml, outDir, MD_HOOK, MOD } from './helpers.mjs';

setTimeout(() => { console.log('WATCHDOG'); process.exit(3); }, 90000);
process.on('unhandledRejection', (e) => { console.log('REJECT', String(e).slice(0, 500)); process.exit(2); });
const OUT = outDir('markdown-emoji');
const html = appHtml('markdown-studio', MD_HOOK);
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const O = `http://127.0.0.1:${srv.address().port}`;
const b = await chromium.launch({ channel: 'chrome', headless: true });
const page = await (await b.newContext({ viewport: { width: 1300, height: 800 } })).newPage();
const errs = [], reqs = [];
page.on('pageerror', (e) => errs.push(e.message));
page.on('request', (r) => { if (/^https?:/.test(r.url()) && !r.url().startsWith(O)) reqs.push(r.url()); });
await page.addInitScript(() => { window.showDirectoryPicker = async () => navigator.storage.getDirectory(); });
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('ok  ', n); } else { fail++; console.log('FAIL', n, x); } };
const T = (f, a) => page.evaluate(f, a);
const ta = 'textarea.ed:not([hidden])';
const value = () => page.$eval(ta, (e) => e.value);

await page.goto(O);
await page.waitForSelector('.placeholder');
await T(() => localStorage.removeItem('mds.emojiRecent'));
await T(async () => { const r = await navigator.storage.getDirectory(); for await (const [n] of r.entries()) await r.removeEntry(n, { recursive: true }); const h = await r.getFileHandle('a.md', { create: true }); const w = await h.createWritable(); await w.write('# 予定\n\n作業: 完了\n'); await w.close(); });
await page.click('[data-cmd=openFolder]');
await page.waitForSelector('.row[data-path="a.md"]');
await page.click('.row[data-path="a.md"]');
await page.waitForSelector(ta);
await page.$eval(ta, (e) => { e.focus(); const i = e.value.indexOf('完了'); e.setSelectionRange(i, i); });

// ---- 開く ----
ok('toolbar button with shortcut', (await page.getAttribute('[data-cmd="emoji"]', 'title')).startsWith('絵文字(') && !!(await page.$('[data-cmd="emoji"] svg')));
await page.keyboard.press(`${MOD}+.`);
await page.waitForSelector('#emoji');
ok('shortcut opens picker with search focused', await T(() => document.activeElement.id === 'emojiQ'));
ok('starts on faces when nothing used yet', await page.$eval('.etab.on', (e) => e.dataset.tab) === 'face' && (await page.$$('#emojiGrid .em')).length > 50);
const box = await page.$eval('#emoji', (e) => { const r = e.getBoundingClientRect(), bt = document.querySelector('[data-cmd="emoji"]').getBoundingClientRect(); return { below: r.top >= bt.bottom, inView: r.right <= innerWidth && r.left >= 0 }; });
ok('picker placed under the button inside the window', box.below && box.inView, JSON.stringify(box));

// ---- 検索と挿入 ----
await page.fill('#emojiQ', 'ちぇっく');
ok('hiragana matches katakana keywords', (await page.$eval('#emojiGrid .em', (e) => e.textContent)) === '✅', await page.$eval('#emojiGrid', (e) => e.textContent));
await page.fill('#emojiQ', 'FIRE');
ok('english search, case-insensitive', (await page.$$eval('#emojiGrid .em', (e) => e.map((x) => x.textContent))).includes('🔥'));
await page.fill('#emojiQ', '該当なしの言葉');
ok('no result message', (await page.textContent('#emojiGrid')).includes('見つかりません'));
await page.fill('#emojiQ', 'ちぇっく');
await page.keyboard.press('Enter');
ok('enter inserts first result at the caret and closes', !(await page.$('#emoji')) && (await value()) === '# 予定\n\n作業: ✅完了\n', JSON.stringify(await value()));
ok('focus back in editor after insert', await T(() => document.activeElement.classList.contains('ed')));
ok('caret after the emoji', await page.$eval(ta, (e) => e.value.slice(0, e.selectionStart).endsWith('✅')));
await page.keyboard.press(`${MOD}+z`);
ok('undo removes the emoji', (await value()) === '# 予定\n\n作業: 完了\n', JSON.stringify(await value()));
await page.keyboard.press(`${MOD}+Shift+z`);
ok('redo puts it back', (await value()).includes('✅完了'));

// ---- 選択範囲の置き換えとタブ ----
await page.$eval(ta, (e) => { const i = e.value.indexOf('完了'); e.setSelectionRange(i, i + 2); });
await page.click('[data-cmd="emoji"]');
await page.waitForSelector('#emoji');
ok('recently used tab shown first', await page.$eval('.etab.on', (e) => e.dataset.tab) === 'recent' && (await page.$$eval('#emojiGrid .em', (e) => e.map((x) => x.textContent))).join() === '✅');
await page.click('.etab[data-tab="nature"]');
await page.click('#emojiGrid .em:text-is("🌸")');
ok('click replaces the selection', (await value()) === '# 予定\n\n作業: ✅🌸\n', JSON.stringify(await value()));
ok('recent keeps newest first', await T(() => JSON.parse(localStorage.getItem('mds.emojiRecent')).join() === '🌸,✅'));

// ---- キーボード操作と閉じ方 ----
await page.click('[data-cmd="emoji"]');
await page.waitForSelector('#emoji');
await page.click('.etab[data-tab="hand"]');
await page.keyboard.press('ArrowDown');
ok('arrow down moves into the grid', await T(() => document.activeElement.textContent === '👍'));
await page.keyboard.press('ArrowRight');
ok('arrow right moves to next', await T(() => document.activeElement.textContent === '👎'));
ok('footer shows the name', (await page.textContent('#emojiFoot')).includes('よくない'));
await page.keyboard.press('Escape');
ok('escape closes and returns to the editor', !(await page.$('#emoji')) && await T(() => document.activeElement.classList.contains('ed')));
await page.click('[data-cmd="emoji"]');
await page.waitForSelector('#emoji');
await page.click('[data-cmd="emoji"]');
ok('button toggles the picker', !(await page.$('#emoji')));
await page.click('[data-cmd="emoji"]');
await page.mouse.click(700, 600);
ok('outside click closes', !(await page.$('#emoji')));

// ---- プレビューと通信 ----
await page.waitForTimeout(400);
ok('preview shows the emoji', (await page.textContent('#preview')).includes('✅🌸'));
await page.click('[data-cmd="emoji"]');
await page.screenshot({ path: `${OUT}/emoji.png` });
ok('emoji list is built in, no extra requests', reqs.every((u) => u.startsWith('https://cdn.jsdelivr.net/npm/')), reqs.join());
ok('no page errors', errs.length === 0, errs.join(' / '));

await T(() => { for (const t of __mds.state.tabs) t.dirty = false; });
console.log(`\n${pass} passed, ${fail} failed`);
await b.close().catch(() => {});
process.exit(fail ? 1 : 0);
