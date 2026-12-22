// Tests of the Web UI's HTML building functions (web/app.js), run by
// scripts/check.sh: node scripts/web_test.js
// Takes the functions out of app.js by name, so what runs is the shipped code.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
function fn(name) {
  const a = src.indexOf(`\nfunction ${name}(`);
  if (a < 0) throw new Error(`web/app.js has no function ${name}`);
  return src.slice(a, src.indexOf('\n}\n', a) + 3);
}
const box = { state: { fileLinks: true }, fileGlyph: () => '', splitFileRef: (r) => ({ path: r }), looksLikeFileRef: (r) => /^[\w./-]+\.(md|xo|js)$/.test(r), isImagePath: (u) => /\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(u) };
vm.createContext(box);
vm.runInContext(['esc', 'jsArg', 'fileLinkHtml', 'renderInline', 'pickMachine', 'defaultWorkspace'].map(fn).join('\n'), box);

let failed = 0;
function check(name, got, want) {
  if (got === want) return;
  failed++;
  console.error(`FAIL ${name}\n  got:  ${got}\n  want: ${want}`);
}

// The attribute names of every tag in html, read as a browser reads them: a
// quoted value runs to its closing quote, and what follows is a new attribute.
function attrs(html) {
  const out = [];
  let i = 0;
  while ((i = html.indexOf('<', i)) >= 0) {
    i++;
    if (!/[a-z]/i.test(html[i] || '')) continue;
    while (i < html.length && !/[\s>/]/.test(html[i])) i++;
    while (i < html.length && html[i] !== '>') {
      if (/[\s/]/.test(html[i])) { i++; continue; }
      let n = i++;
      while (i < html.length && !/[\s>/=]/.test(html[i])) i++;
      out.push(html.slice(n, i).toLowerCase());
      if (html[i] !== '=') continue;
      i++;
      if (html[i] === '"' || html[i] === "'") { const q = html.indexOf(html[i], i + 1); i = q < 0 ? html.length : q + 1; } else while (i < html.length && !/[\s>]/.test(html[i])) i++;
    }
  }
  return out;
}
const SAFE = new Set(['href', 'class', 'target', 'rel', 'data-imgurl', 'data-fileref', 'data-label', 'role', 'tabindex']);
const payload = "onmouseover=document.title='X'//";
const hostile = [
  `[diagram](https://a.com/(https://b.com/${payload}x.png)`,
  `[d](https://a.com/(https://b.com/${payload}x.png?q=(https://c.com/y.png)`,
  `![d](https://a.com/(/tmp/${payload}x.png)`,
  `[d](https://a.com/@@CODE_0@@) \` ${payload} \``,
  `[d](https://a.com/\uE0000\uE001) \` ${payload} \``,
  '[d](https://a.com/`' + payload + '`/x.png)',
  '[`a.md`](https://a.com/(https://b.com/x.png)',
  '**[d](https://a.com/**(https://b.com/x.png)**',
];
for (const h of hostile) {
  const html = box.renderInline(h);
  const bad = attrs(html).filter((a) => !SAFE.has(a));
  check(`no new attribute from ${h}`, bad.join(','), '');
  check(`no tag inside an attribute from ${h}`, /="[^"]*<[^"]*"/.test(html), false);
  check(`no marker left from ${h}`, /[\uE000\uE001]/.test(html), false);
}

// What it rendered before stays the same.
const same = [
  ['a **b** *c* ~~d~~', 'a <strong>b</strong> <em>c</em> <del>d</del>'],
  ['`x < y`', '<code>x &lt; y</code>'],
  ['**`x`**', '<strong><code>x</code></strong>'],
  ['[t](https://e.com/a_b?x=1&y=2)', '<a href="https://e.com/a_b?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">t</a>'],
  ['[**t**](https://e.com/)', '<a href="https://e.com/" target="_blank" rel="noopener noreferrer"><strong>t</strong></a>'],
  ['[`t`](https://e.com/)', '<a href="https://e.com/" target="_blank" rel="noopener noreferrer"><code>t</code></a>'],
  ['see https://e.com/a.png now', 'see <a href="https://e.com/a.png" class="img-link" data-imgurl="https://e.com/a.png">https://e.com/a.png</a> now'],
  ['at /tmp/a.png.', 'at <span class="file-ref" data-fileref="/tmp/a.png">/tmp/a.png</span>.'],
  ['[t](no scheme)', '[t](no scheme)'],
  ['<img src=x onerror=alert(1)>', '&lt;img src=x onerror=alert(1)&gt;'],
];
for (const [md, want] of same) check(`render ${md}`, box.renderInline(md), want);

// A name inside an inline handler reaches the function unchanged and runs
// nothing: decode the attribute as a browser does, then run it.
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
for (const name of ["it's.md", "'-alert(1)-'.md", "');alert(1);('", '");alert(1);("', '&quot;);alert(1);(&quot;', 'a\\', 'é "x" <y>', '']) {
  const got = [];
  const attr = `f(${box.jsArg(name)})`;
  check(`quote in attribute for ${name}`, attr.includes('"'), false);
  try { vm.runInNewContext(decode(attr), { f: (x) => got.push(x), alert: () => got.push('ALERT') }); } catch (e) { got.push(String(e)); }
  check(`handler argument ${name}`, JSON.stringify(got), JSON.stringify([name]));
}

// The chosen computer changes only when there is no choice to keep.
const on = [{ id: 'd1', name: 'laptop' }, { id: 'd2', name: 'server' }];
for (const [cur, online, offline, want] of [
  ['', on, [], 'd1'], ['d2', on, [], 'd2'], ['d2', [on[0]], [on[1]], 'd2'], ['d2', [], [on[1]], 'd2'],
  ['gone', on, [], 'd1'], ['t2', on, [], 'd1'], ['server', on, [], 'd2'], ['d1', [], [], ''],
]) check(`pickMachine(${cur}, ${online.length} online)`, box.pickMachine(cur, online, offline), want);

check('a hub sends no folder of its own', box.defaultWorkspace(true, '/data/ws'), '.');
check('a daemon starts in its folder', box.defaultWorkspace(false, '/w'), '/w');

// No inline handler puts a value between its own quotes: that is jsArg's job.
src.split('\n').forEach((ln, i) => {
  if (/on[a-z]+="[^"]*'\$\{/.test(ln) || /onclick: `[^`]*'\$\{/.test(ln)) check(`web/app.js:${i + 1} quotes a value in a handler`, ln.trim().slice(0, 120), '(use jsArg)');
});

if (failed) { console.error(`web_test: ${failed} failed`); process.exit(1); }
console.log('ok: web_test');
