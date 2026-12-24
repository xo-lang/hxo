// Client-side controller for the Ambient plugin-driven Hxo Web UI.
// Supports live Markdown rendering, instant optimistic message display,
// deferred session creation until options are chosen and submitted,
// URL bar sync (/s/<id>), draft persistence, live SSE streaming, and hot plugin swaps.

const state = {
  collapse: true,
  sid: null,
  after: 0,
  es: null,
  mode: 'edit',
  palette: (document.body && document.body.dataset.palette) || 'dark',
  manifest: null,
  pane: null,
  tabs: [],
  activeTab: null,
  panels: [],
  liveId: null,
  liveTurn: 0,
  liveRaw: '',
  pendingUser: null,
  pendingId: null,
  streamedTurns: {},
  creatingSession: null,
  serverModel: '',
  serverEffort: 'high',
  serverWorkspace: '.',
  availableModels: [],
  draftModel: '',
  draftEffort: 'high',
  draftMode: 'edit',
  draftWorkspace: '',
  draftTouched: false,
};

function el(id) {
  return document.getElementById(id);
}

function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// A value as an argument in an inline handler: a JavaScript string literal,
// escaped for the attribute. esc() alone is not enough there: the browser
// decodes the attribute first, so a ' in a name would end the string.
function jsArg(v) {
  return esc(JSON.stringify(String(v == null ? '' : v)));
}

// Copies text. The Clipboard API exists only on secure pages (https or
// localhost); a phone on the LAN opens plain http, so fall back to a hidden
// field and the copy command. Resolves true when the text was copied.
function clip(text) {
  const s = String(text == null ? '' : text);
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(s).then(() => true, () => clipFallback(s));
  return Promise.resolve(clipFallback(s));
}
function clipFallback(s) {
  const ta = document.createElement('textarea');
  ta.value = s;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px;';
  document.body.appendChild(ta);
  const prev = document.activeElement;
  ta.focus();
  ta.select();
  ta.setSelectionRange(0, s.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
  ta.remove();
  if (prev && prev.focus && prev !== document.body) prev.focus({ preventScroll: true });
  return ok;
}

function copyCode(btn) {
  const pre = btn.closest('.md-code').querySelector('pre');
  if (!pre) return;
  clip(pre.textContent || '').then((ok) => {
    const old = btn.textContent;
    btn.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { btn.textContent = old; }, 1200);
  });
}

// Inline Markdown as HTML. Every piece of finished HTML (code, a link, a file
// reference) is set aside behind a marker (U+E000 number U+E001, characters
// the text itself may not hold), so no later rule reads or rewrites markup:
// a link's URL matched again would close its attribute and add new ones.
function renderInline(txt) {
  const kept = [];
  const keep = (html) => `\uE000${kept.push(html) - 1}\uE001`;
  const marks = (t) => t
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    .replace(/(^|[^*\w])\*([^\s*][^*\n]*?[^\s*]|[^\s*])\*(?=[^*\w]|$)/g, '$1<em>$2</em>');
  let s = esc(String(txt || '').replace(/[\uE000\uE001]/g, '')).replace(/`([^`\n]+)`/g, (_, c) => {
    const raw = c.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    return keep(state.fileLinks !== false && looksLikeFileRef(raw) ? fileLinkHtml(raw, c) : `<code>${c}</code>`);
  });
  // ![alt](src) and [text](url): images and local files open in the pane.
  s = s.replace(/!?\[([^\]]*)\]\(([^\s)\uE000\uE001]+)\)/g, (m, label, url) => {
    const isImg = isImagePath(url);
    const shown = marks(label || url.split('/').pop());
    if (/^https?:\/\//.test(url)) {
      return keep(isImg
        ? `<a href="${url}" class="img-link" data-imgurl="${url}">${shown}</a>`
        : `<a href="${url}" target="_blank" rel="noopener noreferrer">${shown}</a>`);
    }
    const raw = url.replace(/&amp;/g, '&');
    if (looksLikeFileRef(raw) || isImg) return keep(fileLinkHtml(raw, shown));
    return m;
  });
  // A bare absolute path to an image (a screenshot a tool saved).
  s = s.replace(/(^|[\s(])((?:~|\/)[\w./@+-]+\.(?:png|jpe?g|gif|webp))(?=[\s).,;:]|$)/gi, (m, pre, p) => pre + keep(`<span class="file-ref" data-fileref="${p}">${p}</span>`));
  // A bare http(s) link to an image.
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)\uE000\uE001]+\.(?:png|jpe?g|gif|webp|svg)(?:\?[^\s<)\uE000\uE001]*)?)/gi, (m, pre, url) => pre + keep(`<a href="${url}" class="img-link" data-imgurl="${url}">${url}</a>`));
  s = marks(s);
  // A label can hold a marker of its own; each one names an earlier piece.
  const put = (t) => t.replace(/\uE000(\d+)\uE001/g, (_, i) => put(kept[Number(i)] || ''));
  return put(s);
}

function renderBlocks(chunk) {
  const lines = chunk.split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const ln = lines[i];
    const tr = ln.trim();
    if (!tr) {
      i++;
      continue;
    }
    const hm = tr.match(/^(#{1,4})\s+(.*)$/);
    if (hm) {
      const lvl = hm[1].length;
      out.push(`<h${lvl}>${renderInline(hm[2])}</h${lvl}>`);
      i++;
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(tr)) {
      out.push('<hr/>');
      i++;
      continue;
    }
    if (tr.startsWith('|') && i + 1 < lines.length && /^\|[\s:\-|]+\|?$/.test(lines[i + 1].trim())) {
      const hdr = tr.replace(/^\||\|$/g, '').split('|')
        .map((c) => `<th>${renderInline(c.trim())}</th>`)
        .join('');
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const cells = lines[i].trim().replace(/^\||\|$/g, '').split('|')
          .map((c) => `<td>${renderInline(c.trim())}</td>`)
          .join('');
        rows.push(`<tr>${cells}</tr>`);
        i++;
      }
      out.push(`<div class="md-table"><button class="btn btn-sm md-expand" onclick="openViewer(this)" title="Expand (zoom, pan, export)" aria-label="Expand"><svg width="13" height="13" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5h4.5V8M8 16.5H3.5V12M16.5 3.5L11 9M3.5 16.5L9 11"/></svg></button><table><thead><tr>${hdr}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`);
      continue;
    }
    if (tr.startsWith('> ') || tr === '>') {
      const q = [];
      while (i < lines.length && (lines[i].trim().startsWith('> ') || lines[i].trim() === '>')) {
        q.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${q.map(renderInline).join('<br/>')}</blockquote>`);
      continue;
    }
    if (/^[-*]\s+/.test(tr)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(`<li>${renderInline(lines[i].replace(/^\s*[-*]\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }
    if (/^\d+\.\s+/.test(tr)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${renderInline(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }
    const p = [];
    while (i < lines.length) {
      const l2 = lines[i].trim();
      if (
        !l2 ||
        /^(#{1,4})\s+/.test(l2) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(l2) ||
        l2.startsWith('> ') ||
        /^[-*]\s+/.test(l2) ||
        /^\d+\.\s+/.test(l2)
      ) {
        break;
      }
      p.push(renderInline(lines[i]));
      i++;
    }
    out.push(`<p>${p.join('<br/>')}</p>`);
  }
  return out.join('');
}

// ── Viewer: a table or diagram, full screen ─────────────────────────────
// Zoom (buttons, ⌘/Ctrl+wheel, + / - / 0 keys), drag or wheel to pan, Fit;
// exports: a diagram as SVG, PNG or its Mermaid source, a table as CSV or
// Markdown. Esc closes.
const vw = { zoom: 1, x: 0, y: 0, kind: '', src: '', svg: '', table: null };

function openViewer(btn) {
  const mm = btn.closest('.md-mermaid');
  const tb = btn.closest('.md-table');
  let content = '';
  if (mm) {
    const svgEl = mm.querySelector('.mermaid-svg svg');
    vw.kind = 'mermaid';
    vw.src = (mm.querySelector('.mermaid-src code') || {}).textContent || '';
    vw.svg = svgEl ? svgEl.outerHTML : '';
    content = vw.svg || `<pre class="vw-pre">${esc(vw.src)}</pre>`;
  } else if (tb) {
    vw.kind = 'table';
    vw.table = tb.querySelector('table');
    content = `<div class="msg-prose vw-table">${vw.table.outerHTML}</div>`;
  } else return;
  const exports = vw.kind === 'mermaid'
    ? `<button class="vw-btn" onclick="vwExport('svg', this)">SVG</button><button class="vw-btn" onclick="vwExport('png', this)">PNG</button><button class="vw-btn" onclick="vwExport('mmd', this)">.mmd</button><button class="vw-btn" onclick="vwExport('copy-src', this)">Copy source</button>`
    : `<button class="vw-btn" onclick="vwExport('csv', this)">CSV</button><button class="vw-btn" onclick="vwExport('copy-csv', this)">Copy CSV</button><button class="vw-btn" onclick="vwExport('copy-md', this)">Copy Markdown</button>`;
  const box = document.createElement('div');
  box.id = 'viewer';
  box.className = 'vw';
  box.innerHTML =
    `<div class="vw-top"><span class="vw-title">${vw.kind === 'mermaid' ? 'Diagram' : 'Table'}</span>` +
    `<div class="vw-tools"><button class="vw-btn" onclick="vwZoom(-1)" aria-label="Zoom out">−</button>` +
    `<button id="vw-pct" class="vw-btn vw-pct" onclick="vwZoom(0)" title="Actual size">100%</button>` +
    `<button class="vw-btn" onclick="vwZoom(1)" aria-label="Zoom in">+</button>` +
    `<button class="vw-btn" onclick="vwFit()">Fit</button><span class="vw-sep"></span>${exports}<span class="vw-sep"></span>` +
    `<button class="vw-btn" onclick="closeViewer()" aria-label="Close" title="Close (Esc)">✕</button></div></div>` +
    `<div class="vw-stage"><div class="vw-canvas">${content}</div></div>`;
  document.body.appendChild(box);
  const stage = box.querySelector('.vw-stage');
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const r = stage.getBoundingClientRect();
      vwZoomAt(vw.zoom * Math.exp(-e.deltaY * 0.0025), e.clientX - r.left, e.clientY - r.top);
    } else {
      vw.x -= e.deltaX;
      vw.y -= e.deltaY;
      vwApply();
    }
  }, { passive: false });
  let drag = null;
  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (vw.kind === 'table' && window.getSelection().toString())) return;
    drag = { x: e.clientX - vw.x, y: e.clientY - vw.y };
    stage.setPointerCapture(e.pointerId);
    stage.classList.add('dragging');
  });
  stage.addEventListener('pointermove', (e) => { if (drag) { vw.x = e.clientX - drag.x; vw.y = e.clientY - drag.y; vwApply(); } });
  const end = () => { drag = null; stage.classList.remove('dragging'); };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  stage.addEventListener('dblclick', () => vwFit());
  requestAnimationFrame(() => vwFit());
}

function closeViewer() {
  const b = el('viewer');
  if (b) b.remove();
}

function vwApply() {
  const c = document.querySelector('#viewer .vw-canvas');
  if (c) c.style.transform = `translate(${vw.x}px, ${vw.y}px) scale(${vw.zoom})`;
  const p = el('vw-pct');
  if (p) p.textContent = `${Math.round(vw.zoom * 100)}%`;
}

function vwZoomAt(z, cx, cy) {
  z = Math.min(8, Math.max(0.1, z));
  vw.x = cx - (cx - vw.x) * (z / vw.zoom);
  vw.y = cy - (cy - vw.y) * (z / vw.zoom);
  vw.zoom = z;
  vwApply();
}

function vwZoom(dir) {
  const stage = document.querySelector('#viewer .vw-stage');
  if (!stage) return;
  const cx = stage.clientWidth / 2;
  const cy = stage.clientHeight / 2;
  if (dir === 0) { vwZoomAt(1, cx, cy); return; }
  vwZoomAt(vw.zoom * (dir > 0 ? 1.25 : 0.8), cx, cy);
}

function vwFit() {
  const stage = document.querySelector('#viewer .vw-stage');
  const c = document.querySelector('#viewer .vw-canvas');
  if (!stage || !c) return;
  c.style.transform = 'none';
  const w = c.scrollWidth || 1;
  const h = c.scrollHeight || 1;
  const pad = 48;
  let z = Math.min((stage.clientWidth - pad) / w, (stage.clientHeight - pad) / h);
  if (vw.kind === 'table') z = Math.min(z, 1);
  vw.zoom = Math.min(4, Math.max(0.1, z));
  vw.x = (stage.clientWidth - w * vw.zoom) / 2;
  vw.y = vw.kind === 'table' ? pad / 2 : (stage.clientHeight - h * vw.zoom) / 2;
  vwApply();
}

function tableRows(t) {
  return Array.from(t.querySelectorAll('tr')).map((tr) => Array.from(tr.children).map((c) => c.textContent.trim()));
}

function csvOf(rows) {
  return rows.map((r) => r.map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',')).join('\n') + '\n';
}

function mdOf(rows) {
  if (!rows.length) return '';
  const line = (r) => `| ${r.map((v) => v.replace(/\|/g, '\\|')).join(' | ')} |`;
  return [line(rows[0]), `| ${rows[0].map(() => '---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n') + '\n';
}

function saveBlob(b, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(b);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// A Mermaid SVG standing alone: its own size, a background, labels drawn as
// SVG text where it can (an HTML label taints a canvas, so PNG needs those).
async function mermaidExportSvg() {
  let svgText = vw.svg;
  const m = await ensureMermaid();
  if (m && vw.src) {
    try {
      const res = await m.render(`mmdx_${++mermaidSeq}`, '%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false}}}%%\n' + vw.src);
      if (res && res.svg) svgText = res.svg;
    } catch (_) {}
  }
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const s = doc.documentElement;
  const vb = (s.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  const w = vb.length === 4 ? vb[2] : parseFloat(s.getAttribute('width')) || 800;
  const h = vb.length === 4 ? vb[3] : parseFloat(s.getAttribute('height')) || 600;
  s.setAttribute('width', String(w));
  s.setAttribute('height', String(h));
  s.removeAttribute('style');
  s.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  const bg = doc.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('width', '100%');
  bg.setAttribute('height', '100%');
  bg.setAttribute('fill', state.palette === 'dark' ? '#111114' : '#ffffff');
  s.insertBefore(bg, s.firstChild);
  return { text: new XMLSerializer().serializeToString(s), w, h };
}

async function vwExport(kind, btn) {
  const flash = (t) => { if (!btn) return; const o = btn.textContent; btn.textContent = t; setTimeout(() => { btn.textContent = o; }, 1200); };
  try {
    if (kind === 'mmd') saveBlob(new Blob([vw.src], { type: 'text/plain' }), 'diagram.mmd');
    else if (kind === 'copy-src') { await clip(vw.src); flash('Copied'); }
    else if (kind === 'svg') { const s = await mermaidExportSvg(); saveBlob(new Blob([s.text], { type: 'image/svg+xml' }), 'diagram.svg'); }
    else if (kind === 'png') {
      const s = await mermaidExportSvg();
      const img = new Image();
      await new Promise((ok, bad) => { img.onload = ok; img.onerror = bad; img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s.text); });
      const scale = 2;
      const c = document.createElement('canvas');
      c.width = Math.ceil(s.w * scale);
      c.height = Math.ceil(s.h * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const b = await new Promise((ok, bad) => c.toBlob((x) => (x ? ok(x) : bad(new Error('png'))), 'image/png'));
      saveBlob(b, 'diagram.png');
    }
    else if (kind === 'csv') saveBlob(new Blob([csvOf(tableRows(vw.table))], { type: 'text/csv' }), 'table.csv');
    else if (kind === 'copy-csv') { await clip(csvOf(tableRows(vw.table))); flash('Copied'); }
    else if (kind === 'copy-md') { await clip(mdOf(tableRows(vw.table))); flash('Copied'); }
  } catch (_) {
    flash('Failed');
  }
}

document.addEventListener('keydown', (e) => {
  if (!el('viewer')) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeViewer(); }
  else if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
  else if (e.key === '+' || e.key === '=') { e.preventDefault(); vwZoom(1); }
  else if (e.key === '-') { e.preventDefault(); vwZoom(-1); }
  else if (e.key === '0') { e.preventDefault(); vwZoom(0); }
  else if (e.key === 'f') { e.preventDefault(); vwFit(); }
}, true);

let mermaidLoadPromise = null;
let mermaidSeq = 0;

function ensureMermaid() {
  if (window.mermaid) return Promise.resolve(window.mermaid);
  if (mermaidLoadPromise) return mermaidLoadPromise;
  mermaidLoadPromise = new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js';
    s.async = true;
    s.onload = () => resolve(window.mermaid || null);
    s.onerror = () => resolve(null);
    document.head.appendChild(s);
  });
  return mermaidLoadPromise;
}

// The Diagram / Source toggle on a rendered Mermaid block.
function setMermaidView(btn, view) {
  const card = btn.closest('.md-mermaid');
  if (!card) return;
  const svgBox = card.querySelector('.mermaid-svg');
  const srcBox = card.querySelector('.mermaid-src');
  if (!svgBox || !srcBox) return;
  srcBox.hidden = view !== 'source';
  svgBox.hidden = view === 'source';
  segSelect(card.querySelector('.mermaid-toggle'), view === 'source' ? 1 : 0);
}

function copyMermaid(btn) {
  const card = btn.closest('.md-mermaid');
  const pre = card && card.querySelector('.mermaid-src code');
  if (!pre) return;
  clip(pre.textContent || '').then((ok) => {
    const old = btn.textContent;
    btn.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { btn.textContent = old; }, 1200);
  });
}

async function renderMermaidBlocks(root) {
  const scope = root || el('chat');
  if (!scope) return;
  const nodes = Array.from(scope.querySelectorAll('.md-mermaid'));
  if (nodes.length === 0) return;
  const m = await ensureMermaid();
  if (!m) return;
  const theme = state.palette === 'dark' ? 'dark' : 'default';
  try {
    m.initialize({ startOnLoad: false, theme, securityLevel: 'strict' });
  } catch (_) {}
  for (const card of nodes) {
    const srcEl = card.querySelector('.mermaid-src code');
    const svgBox = card.querySelector('.mermaid-svg');
    const srcBox = card.querySelector('.mermaid-src');
    if (!srcEl || !svgBox || !srcBox) continue;
    const src = srcEl.textContent || '';
    if (!src.trim()) continue;
    if (card.dataset.renderedTheme === theme && card.dataset.renderedSrc === src) continue;
    try {
      const uid = `mmd_${++mermaidSeq}`;
      const res = await m.render(uid, src);
      svgBox.innerHTML = res.svg || '';
      svgBox.hidden = false;
      srcBox.hidden = true;
      card.dataset.renderedTheme = theme;
      card.dataset.renderedSrc = src;
      const tog = card.querySelector('.mermaid-toggle');
      if (tog) { tog.hidden = false; segSelect(tog, 0); }
    } catch (_) {
      // Keep raw source visible if Mermaid syntax is invalid or incomplete.
      svgBox.hidden = true;
      srcBox.hidden = false;
    }
  }
}

function renderMarkdown(raw) {
  const text = String(raw || '').replace(/\r\n/g, '\n');
  const parts = text.split('```');
  let html = '';
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) {
      if (parts[i]) html += renderBlocks(parts[i]);
    } else {
      const block = parts[i];
      const nl = block.indexOf('\n');
      const lang = nl >= 0 ? block.slice(0, nl).trim() : '';
      const code = nl >= 0 ? block.slice(nl + 1) : block;
      const closed = i + 1 < parts.length;
      if (closed && lang.toLowerCase() === 'mermaid') {
        html +=
          `<div class="md-code md-mermaid">` +
          `<div class="md-code-head"><span>mermaid</span>` +
          `<div style="display:flex;gap:6px;">` +
          `<span class="mermaid-toggle" hidden>${uiSeg([{ label: 'Diagram', on: true, onclick: "setMermaidView(this,'diagram')" }, { label: 'Source', on: false, onclick: "setMermaidView(this,'source')" }])}</span>` +
          `<button class="btn btn-sm md-expand" onclick="openViewer(this)" title="Expand (zoom, pan, export)" aria-label="Expand"><svg width="13" height="13" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5h4.5V8M8 16.5H3.5V12M16.5 3.5L11 9M3.5 16.5L9 11"/></svg></button>` +
          `<button class="btn btn-sm" onclick="copyMermaid(this)">Copy</button>` +
          `</div></div>` +
          `<div class="mermaid-svg" hidden></div>` +
          `<pre class="mermaid-src"><code>${esc(code)}</code></pre></div>`;
      } else {
        html +=
          `<div class="md-code">` +
          `<div class="md-code-head"><span>${esc(lang || 'code')}</span>` +
          `<button class="btn btn-sm" onclick="copyCode(this)">Copy</button></div>` +
          `<pre><code>${esc(code)}</code></pre></div>`;
      }
    }
  }
  return html;
}

function toolSummary(msg, prefix) {
  const s = String(msg || '').trim();
  const sp = s.indexOf(' ');
  const name = sp > 0 ? s.slice(0, sp) : s;
  const rest = sp > 0 ? s.slice(sp + 1).trim() : '';
  let brief = '';
  if (rest.startsWith('{')) {
    try {
      const o = JSON.parse(rest);
      if (Array.isArray(o.steps)) {
        brief = o.steps.length ? `${o.steps.length} ${o.steps.length === 1 ? 'step' : 'steps'}` : 'clear';
      } else {
        brief = o.file_path || o.path || o.pattern || o.command || o.task_id || o.to || '';
      }
    } catch (_) {}
  } else if (rest.startsWith('->')) {
    brief = rest.slice(2).trim().split('\n')[0];
  }
  if (brief.length > 56) brief = `${brief.slice(0, 56)}…`;
  const isPath = brief && looksLikeFileRef(brief) && /^(Read|Edit|Write|MultiEdit|NotebookEdit)$/.test(name);
  return `${prefix} ${esc(name)}${brief ? ` · <span style="font-weight:400;opacity:0.85;"${isPath ? ` class="file-ref" data-fileref="${esc(brief)}"` : ''}>${esc(brief)}</span>` : ''}`;
}

function renderEditDiff(msg) {
  const s = String(msg || '').trim();
  if (!s.startsWith('Edit ')) return null;
  const rest = s.slice(5).trim();
  if (!rest.startsWith('{')) return null;
  try {
    const o = JSON.parse(rest);
    if (typeof o.old_string !== 'string' || typeof o.new_string !== 'string') return null;
    const oldLines = o.old_string.split('\n');
    const newLines = o.new_string.split('\n');
    const html = [
      ...oldLines.map((l) => `<div class="diff-line diff-del">- ${esc(l)}</div>`),
      ...newLines.map((l) => `<div class="diff-line diff-add">+ ${esc(l)}</div>`),
    ].join('');
    return html;
  } catch (_) {
    return null;
  }
}

function fmtTokens(n) {
  const num = Number(n || 0);
  if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(num);
}

function updateTokenPill(s) {
  usageSig.value = { ...usageSig.value, input: s ? Number(s.input_tokens || 0) : 0, output: s ? Number(s.output_tokens || 0) : 0 };
}

const THINK_ICONS = ['⋆', '✴', '✺', '✻'];
const TODO_BRAILLE = ['⠾', '⠷', '⠯', '⠟', '⠻', '⠽'];
const THINK_WORDS = [
  'Accomplishing', 'Architecting', 'Brewing', 'Calculating', 'Cerebrating',
  'Cogitating', 'Combobulating', 'Composing', 'Concocting', 'Contemplating',
  'Crafting', 'Crystallizing', 'Deciphering', 'Deliberating', 'Elucidating',
  'Envisioning', 'Fermenting', 'Flambéing', 'Forging', 'Harmonizing',
  'Hyperspacing', 'Ideating', 'Incubating', 'Manifesting', 'Marinating',
  'Metamorphosing', 'Mulling', 'Noodling', 'Orchestrating', 'Percolating',
  'Pondering', 'Processing', 'Quantumizing', 'Reticulating', 'Ruminating',
  'Scheming', 'Simmering', 'Spelunking', 'Spinning', 'Synthesizing',
  'Thinking', 'Tinkering', 'Transmuting', 'Unfurling', 'Vibing',
  'Warping', 'Whirring', 'Wrangling', 'Zesting', 'Zigzagging',
];
let thinkWordCur = 'Working';
let thinkStartMs = 0;

function pastTenseWord(w) {
  if (w === 'Thinking') return 'Thought';
  if (w === 'Doing') return 'Did';
  if (w === 'Spinning') return 'Spun';
  if (w.endsWith("in'")) return `${w.slice(0, -3)}ed`;
  if (!w.endsWith('ing')) return `${w}ed`;
  const stem = w.slice(0, -3);
  if (stem.endsWith('é')) return `${stem}d`;
  if (stem.endsWith('y')) return `${stem.slice(0, -1)}ied`;
  return `${stem}ed`;
}

let thinkLiveTok = 0;

// Stop shows only while a turn of the open session runs.
function setTurnRunning(on) {
  document.body.classList.toggle('turn-running', !!on);
  // A finished turn: no "Worked for" line is live any more.
  try { if (!on && chatSig.value.some((i) => (i.type === 'work' || i.type === 'todo') && i.live)) chatSig.value = chatSig.value.map((i) => ((i.type === 'work' || i.type === 'todo') && i.live ? { ...i, live: false } : i)); } catch (_) {}
}

function showThinking() {
  setTurnRunning(true);
  hideThinking();
  thinkWordCur = THINK_WORDS[Math.floor(Math.random() * THINK_WORDS.length)];
  thinkStartMs = Date.now();
  thinkLiveTok = 0;
  chatAdd({ type: 'pending' });
}

function hideThinking() {
  if (chatSig.value.some((i) => i.type === 'pending')) chatRemove((i) => i.type === 'pending');
}

async function api(path, opts) {
  const r = await fetch(path, opts || {});
  const t = await r.text();
  try {
    return { ok: r.ok, status: r.status, data: JSON.parse(t) };
  } catch (_) {
    return { ok: r.ok, status: r.status, data: { raw: t } };
  }
}

function syncUrl(sid, push) {
  if (!window.history) return;
  const target = sid ? `/s/${encodeURIComponent(sid)}` : '/';
  if (window.location.pathname === target) return;
  if (push) {
    window.history.pushState({ sid }, '', target);
  } else {
    window.history.replaceState({ sid }, '', target);
  }
}

function readSidFromUrl() {
  const m = window.location.pathname.match(/^\/s\/([^/?#]+)/);
  if (m) return decodeURIComponent(m[1]);
  const ds = (document.body && document.body.dataset.initialSid) || '';
  return ds;
}

function draftKey(sid) {
  return `hxo_draft_${sid || 'new'}`;
}

function saveDraft() {
  const ta = el('prompt-input');
  if (!ta) return;
  try {
    sessionStorage.setItem(draftKey(state.sid), ta.value);
  } catch (_) {}
}

function restoreDraft(sid) {
  const ta = el('prompt-input');
  if (!ta) return;
  try {
    const saved = sessionStorage.getItem(draftKey(sid));
    if (saved !== null && ta.value === '') {
      ta.value = saved;
    }
  } catch (_) {}
}

function applyTheme(m) {
  state.manifest = m;
  const th = (m && m.theme) || {};
  const panelCss = ((m && m.panels) || []).map((p) => p.css || '').join('\n');
  el('theme-style').textContent = `${th.css || ''}\n${panelCss}`;
  const bi = el('brand-icon');
  if (bi) bi.textContent = th.brand_icon || '';
  const title = th.brand_title || 'Hxo';
  const bt = el('brand-title');
  if (bt) bt.textContent = title;
  // The drawn wordmark says Hxo; another brand_title shows as text.
  const wm = el('brand-wordmark');
  if (wm) wm.toggleAttribute('hidden', title !== 'Hxo');
  if (bt) bt.toggleAttribute('hidden', title === 'Hxo');
  document.documentElement.setAttribute('data-palette', state.palette);
  document.body.setAttribute('data-palette', state.palette);
  setModeBadge((m && m.mode) || 'edit');
  state.pagePanels = ((m && m.panels) || []).filter((p) => p.kind !== 'live');
  showPanels();
  loadLivePanels();
  updateDocTitle();
}

// The greeting on the home page, by the browser's own clock and time zone.
function greetingForHour() {
  const hr = new Date().getHours();
  if (hr >= 5 && hr < 12) return 'Good morning';
  if (hr >= 12 && hr < 17) return 'Good afternoon';
  return 'Good evening';
}

function workspaceDisplayLabel(ws) {
  const s = String(ws || '').trim().replace(/\/+$/, '');
  if (!s || s === '.') return 'Project';
  const parts = s.split('/');
  return parts[parts.length - 1] || s;
}

function updateNewChatView() {
  const isNew = !state.sid;
  const main = el('main-pane');
  if (main) main.classList.toggle('is-new-chat', isNew);
  const btn = el('new-chat-btn');
  if (btn) btn.classList.toggle('active', isNew);
  if (isNew) {
    const gr = el('landing-greeting');
    if (gr) gr.textContent = greetingForHour() + (userInfo && userInfo.first_name ? `, ${userInfo.first_name}` : '');
  }
}

// ---- The first setup: first name and time zone (GET/POST /user) ----

let userInfo = null;

// "18:30" as "6:30 PM".
function clock12(hhmm) {
  const [h, m] = String(hhmm || '0:0').split(':').map((x) => parseInt(x, 10) || 0);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

function timeZoneNames() {
  let zones = [];
  try { zones = Intl.supportedValuesOf('timeZone'); } catch (_) { zones = []; }
  if (!zones.includes('UTC')) zones.unshift('UTC');
  return zones;
}

function browserTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (_) { return 'UTC'; }
}

// Asks once (until both are saved): the user's first name and time zone,
// with this server's clock and zone shown for comparison. "Later" skips it
// for this tab.
function showFirstSetup(info) {
  return new Promise((resolve) => {
    const sys = info.system || {};
    const guess = info.time_zone || browserTimeZone();
    const zones = timeZoneNames();
    if (!zones.includes(guess)) zones.unshift(guess);
    const wrap = document.createElement('div');
    wrap.className = 'ui-dialog-wrap';
    wrap.innerHTML = '<form class="ui-dialog setup-dialog" role="dialog" aria-modal="true" aria-labelledby="setup-title">' +
      '<h3 id="setup-title" class="ui-dialog-title">Welcome to Hxo</h3>' +
      '<p class="ui-dialog-msg">A few items before we get the hub up and running.</p>' +
      '<label class="setup-label" for="setup-name">Your first name</label>' +
      '<input id="setup-name" class="ui-dialog-input" name="first_name" autocomplete="given-name" spellcheck="false" maxlength="40" required/>' +
      '<label class="setup-label" id="setup-zone-label">Your time zone</label>' +
      '<div id="setup-zone" class="ui-select-host"></div>' +
      '<div class="setup-clocks">' +
      `<div><span class="setup-k">System time</span><span class="setup-v">${esc(clock12(sys.time))} ${esc(sys.abbreviation || '')}</span><span class="setup-z">${esc(sys.zone || 'UTC')} (${esc(sys.offset || '')})</span></div>` +
      '<div><span class="setup-k">Your time</span><span class="setup-v" id="setup-user-time"></span><span class="setup-z" id="setup-user-zone"></span></div>' +
      '</div>' +
      '<p class="setup-err" id="setup-err" hidden></p>' +
      '<div class="ui-dialog-btns"><button type="button" class="btn ui-dialog-cancel">Later</button><button type="submit" class="btn btn-accent">Save</button></div></form>';
    document.body.appendChild(wrap);
    const form = wrap.querySelector('form');
    const nameIn = form.elements.first_name;
    nameIn.value = info.first_name || '';
    let zoneVal = guess;
    const showUser = () => {
      const z = zoneVal;
      let t = '';
      let abbr = '';
      try {
        t = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: z });
        abbr = (new Intl.DateTimeFormat([], { timeZone: z, timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName') || {}).value || '';
      } catch (_) {}
      el('setup-user-time').textContent = `${t} ${abbr}`.trim();
      el('setup-user-zone').textContent = z;
    };
    uiSelect(el('setup-zone'), {
      options: zones.map((z) => ({ value: z, label: z.replace(/_/g, ' ') })),
      value: guess,
      search: true,
      label: 'Your time zone',
      onChange: (v) => { zoneVal = v; showUser(); },
    });
    showUser();
    const done = (v) => { wrap.remove(); resolve(v); };
    form.querySelector('.ui-dialog-cancel').addEventListener('click', () => {
      try { sessionStorage.setItem('hxo_setup_later', '1'); } catch (_) {}
      done(null);
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const r = await api('/user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ first_name: nameIn.value.trim(), time_zone: zoneVal }),
      });
      if (!r.ok) {
        const err = el('setup-err');
        err.textContent = (r.data && r.data.error) || 'Saving failed.';
        err.hidden = false;
        return;
      }
      done(r.data);
    });
    setTimeout(() => nameIn.focus(), 0);
  });
}

async function checkFirstSetup() {
  const r = await api('/user');
  if (!r.ok || !r.data) return;
  userInfo = r.data;
  updateNewChatView();
  let later = false;
  try { later = sessionStorage.getItem('hxo_setup_later') === '1'; } catch (_) {}
  if (!userInfo.needs_setup || later) return;
  const saved = await showFirstSetup(userInfo);
  if (saved) {
    userInfo = saved;
    updateNewChatView();
  }
}

function populateNewSessionOptions(health, resetDrafts) {
  if (health) {
    if (health.model) state.serverModel = health.model;
    if (health.effort) state.serverEffort = health.effort;
    if (health.workspace) state.serverWorkspace = health.workspace;
    if (Array.isArray(health.models) && health.models.length) {
      state.availableModels = health.models.slice();
    } else if (health.model && !state.availableModels.includes(health.model)) {
      state.availableModels = [health.model];
    }
    if (health.provider) state.serverProvider = health.provider;
    isHubSig.value = !!health.is_hub;
    const ms = Array.isArray(health.machines) ? health.machines : [];
    const offMs = Array.isArray(health.offline_machines) ? health.offline_machines : [];
    labelMachines(ms.concat(offMs));
    machinesSig.value = ms;
    offlineMachinesSig.value = offMs;
    if (health.computer_name) localMachineNameSig.value = health.computer_name;
    if (isHubSig.value) {
      const next = pickMachine(selectedMachineSig.value, ms, offlineMachinesSig.value);
      if (next !== selectedMachineSig.value) setSelectedMachine(next, false);
      else syncLivePanels();
      if (ms.some((m) => m.id === selectedMachineSig.value) && (!modelsLoadedForMachine || modelsLoadedForMachine !== selectedMachineSig.value)) {
        loadMachineModels(selectedMachineSig.value);
      }
    } else {
      setServerModel(health.model, health.effort);
      modelsSig.value = state.availableModels.slice();
      choicesSig.value = Array.isArray(health.model_choices) && health.model_choices.length
        ? health.model_choices
        : state.availableModels.map((m) => ({ provider: health.provider || '', model: m }));
      if (!modelsLoadedForMachine) {
        loadMachineModels('');
      }
    }
  }
  if (resetDrafts || !state.draftTouched) {
    state.draftModel = state.serverModel || state.draftModel || '';
    state.draftEffort = state.serverEffort || 'high';
    state.draftMode = state.serverMode || 'edit';
    state.draftWorkspace = defaultWorkspace(isHubSig.value, state.serverWorkspace);
    if (resetDrafts) {
      state.draftTouched = false;
      draftProjectSig.value = projectFilterSig.value;
    }
  }
  serverWsSig.value = state.serverWorkspace || '';
  syncComposerOpts();
}

function setModeBadge(mode) {
  state.mode = mode;
  const b = el('mode-btn');
  b.textContent = mode;
  const cls = mode === 'plan' ? 'mode-plan' : mode === 'ask' ? 'mode-ask' : 'mode-edit';
  b.className = `composer-chip ${cls}`;
}

async function toggleMode() {
  const next = state.mode === 'ask' ? 'edit' : state.mode === 'edit' ? 'plan' : 'ask';
  await setSessionMode(next);
}

// Mode belongs to one session: a new chat keeps it as a draft until the
// session exists, an open session changes only itself.
async function setSessionMode(mode) {
  if (!state.sid) {
    state.draftMode = mode;
    state.draftTouched = true;
    syncComposerOpts();
    return;
  }
  const r = await api('/mode', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode, session_id: state.sid }),
  });
  if (r.ok) {
    state.sessMeta = { ...(state.sessMeta || {}), mode: r.data.mode };
    syncComposerOpts();
    refreshHealth();
  }
}

function togglePalette() {
  state.palette = state.palette === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-palette', state.palette);
  document.body.setAttribute('data-palette', state.palette);
  renderMermaidBlocks(el('chat'));
}

async function refreshHealth() {
  const r = await api('/health');
  if (r.ok) {
    usageSig.value = { ...usageSig.value, tools: Number(r.data.active_tools || 0), plugins: Number(r.data.plugins || 0) };
    state.serverMode = r.data.mode;
    if (r.data.computer_name) localMachineNameSig.value = r.data.computer_name;
    loadTerminals();
    state.activeCliSid = r.data.active_sid || null;
    populateNewSessionOptions(r.data, false);
    return r.data;
  }
  return null;
}

async function refreshManifest() {
  const r = await api('/ui/manifest');
  if (r.ok) applyTheme(r.data);
}

// ── Live panels: a plugin's screen, drawn from plain data ───────────────
// (knowledgebase/designs/live-panels.md). Everything in it is text from a
// plugin, on a hub from another computer: none of it is HTML.

function showPanels() {
  renderOverview([...(state.pagePanels || []), ...(state.livePanels || [])]);
}

// After each look at the hub: the page may have asked before it knew which
// computer is chosen, or that one may have been away.
function syncLivePanels() {
  if (state.panelsFrom !== machineQuery()) return loadLivePanels();
}

async function loadLivePanels() {
  const asked = machineQuery();
  const r = await api(`/ui/panels${asked}`);
  if (asked !== machineQuery()) return;
  state.panelsFrom = r.ok ? asked : null;
  state.livePanels = (r.ok && Array.isArray(r.data.panels) && r.data.panels) || [];
  showPanels();
  // An open one belongs to the computer chosen before.
  for (const t of state.tabs) if (t.kind === 'live' && t.from !== asked) { t.screen = null; t.form = null; t.view = ''; if (t === activeTab()) loadLive(t); }
}

// Fetches t's view; with `press`, a button's {run, values} goes along first.
async function loadLive(t, press) {
  const asked = machineQuery();
  const view = t.view || '';
  const n = t.asked = (t.asked || 0) + 1;
  const path = `/ui/panels/${encodeURIComponent(t.pid)}`;
  const r = await (press
    ? api(path + asked, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ view, ...press }) })
    : api(`${path}?view=${encodeURIComponent(view)}${machineQuery('&')}`)).catch(() => ({ ok: false, data: { error: 'No answer: check the connection' } }));
  // A later request, or another computer, took its place.
  if (n !== t.asked || asked !== machineQuery()) return false;
  t.from = asked;
  t.busy = false;
  t.said = r.ok ? String(r.data.said || '') : '';
  t.error = r.ok ? String(r.data.error || '') : String((r.data && (r.data.error || r.data.raw)) || 'No answer');
  if (r.ok) { t.screen = r.data; t.view = String(r.data.view || view); }
  // A refused form stays, with what was typed.
  if (press && !t.error) t.form = null;
  if (activeTab() === t) drawLive(t);
  return true;
}

function liveCards(t) { return (t.screen && Array.isArray(t.screen.cards) && t.screen.cards) || []; }

function liveHtml(t) {
  const s = t.screen || {};
  const here = String(t.view || '');
  const top = here.split('/')[0];
  const tabs = (Array.isArray(s.tabs) ? s.tabs : []).map((x) =>
    `<button class="live-tab${x.view === top ? ' on' : ''}" aria-pressed="${x.view === top}" onclick="liveOpen(${jsArg(String(x.view))})">${esc(x.title)}${Number(x.count) > 0 ? `<span class="live-count">${Number(x.count)}</span>` : ''}</button>`).join('');
  const back = here.includes('/') ? `<button class="btn btn-sm" onclick="liveOpen(${jsArg(top)})">Back</button>` : '';
  const note = t.error ? `<div class="live-said bad" role="alert">${esc(t.error)}</div>` : t.said ? `<div class="live-said" role="status">${esc(t.said)}</div>` : '';
  const cards = liveCards(t).map((c, i) => {
    if (c.kind === 'heading') return `<h3 class="live-head">${esc(c.title)}</h3>`;
    const acts = Array.isArray(c.acts) ? c.acts : [];
    const open = t.form && t.form.card === i ? acts[t.form.act] : null;
    const tone = ['good', 'warn', 'bad'].includes(c.tone) ? ` ${c.tone}` : '';
    const title = c.view ? `<button class="live-link" onclick="liveOpen(${jsArg(String(c.view))})">${esc(c.title)}</button>` : esc(c.title);
    return `<div class="live-card"><div class="live-row"><span class="live-title">${title}</span>${c.tag ? `<span class="live-tag${tone}">${esc(c.tag)}</span>` : ''}</div>` +
      (c.note ? `<div class="live-note">${esc(c.note)}</div>` : '') +
      (c.text ? `<div class="live-text">${esc(c.text)}</div>` : '') +
      (open ? liveFormHtml(t, open) : acts.length ? `<div class="live-acts">${acts.map((a, j) => `<button class="btn btn-sm${a.main ? ' btn-accent' : ''}" onclick="livePress(${i}, ${j})"${t.busy ? ' disabled' : ''}>${esc(a.label)}</button>`).join('')}</div>` : '') +
      `</div>`;
  }).join('');
  return `<div class="live-tabs">${tabs}<button class="icon-btn" onclick="liveRefresh()" title="Refresh" aria-label="Refresh">${ICONS.refresh}</button></div>${back}${note}${cards || (t.error || t.screen ? '' : `<div class="fv-empty">${ICONS.run}</div>`)}`;
}

function liveFormHtml(t, act) {
  const fields = (Array.isArray(act.fields) ? act.fields : []).map((f, k) => {
    const v = t.form.values[f.name] || '';
    const input = f.kind === 'text' ? `<textarea id="live-f${k}" class="ui-dialog-input" rows="3" oninput="liveType(${k}, this.value)">${esc(v)}</textarea>`
      : f.kind === 'choice' || f.kind === 'agent' ? `<div id="live-f${k}" class="ui-select-host ui-select-sm"></div>`
      : `<input id="live-f${k}" class="ui-dialog-input" value="${esc(v)}" autocomplete="off" oninput="liveType(${k}, this.value)"/>`;
    return `<label class="ui-dialog-label" for="live-f${k}">${esc(f.label || f.name)}</label>${input}`;
  }).join('');
  return `<form class="live-form" onsubmit="event.preventDefault(); liveSend()">${fields}<div class="live-acts"><button type="submit" class="btn btn-sm btn-accent"${t.busy ? ' disabled' : ''}>${esc(act.label)}</button><button type="button" class="btn btn-sm" onclick="liveCancel()">Cancel</button></div></form>`;
}

function liveAct(t) {
  const c = t && t.form ? liveCards(t)[t.form.card] : null;
  return c ? c.acts[t.form.act] : null;
}

function drawLive(t) {
  const host = el('live');
  if (!host) return;
  host.innerHTML = liveHtml(t);
  const act = liveAct(t);
  (act ? act.fields || [] : []).forEach((f, k) => {
    if (f.kind !== 'choice' && f.kind !== 'agent') return;
    const options = (f.options || []).map((o) => ({ value: String(o), label: String(o) }));
    uiSelect(el(`live-f${k}`), { options, value: t.form.values[f.name] || '', label: f.label || f.name, placeholder: 'Choose', search: options.length > 8, onChange: (v) => liveType(k, v) });
  });
}

function liveTab() { const t = activeTab(); return t && t.kind === 'live' ? t : null; }

function liveOpen(view) {
  const t = liveTab();
  if (!t) return;
  t.view = view;
  t.form = null;
  el('pane-body').scrollTop = 0;
  loadLive(t);
}

function liveRefresh() { const t = liveTab(); if (t) loadLive(t); }

function liveType(k, v) {
  const t = liveTab();
  const act = liveAct(t);
  if (act) t.form.values[act.fields[k].name] = v;
}

function liveCancel() { const t = liveTab(); if (t) { t.form = null; t.error = ''; drawLive(t); } }

// A button: its form if it has one, else what it does.
function livePress(i, j) {
  const t = liveTab();
  const act = t && ((liveCards(t)[i] || {}).acts || [])[j];
  if (!act || t.busy) return;
  const values = {};
  for (const f of act.fields || []) values[f.name] = String(f.value || '');
  t.form = { card: i, act: j, values };
  if (!(act.fields || []).length) { liveSend(); return; }
  t.said = '';
  t.error = '';
  drawLive(t);
  const first = el('live-f0');
  if (first && first.focus) first.focus();
}

async function liveSend() {
  const t = liveTab();
  const act = liveAct(t);
  if (!act || t.busy) return;
  const { values } = t.form;
  const hasFields = (act.fields || []).length > 0;
  const empty = (act.fields || []).find((f) => !String(values[f.name] || '').trim());
  if (empty) { t.error = `Fill in: ${empty.label || empty.name}`; drawLive(t); return; }
  if (!hasFields) t.form = null;
  t.busy = true;
  if (act.confirm && !(await uiConfirm(act.label, act.confirm, { okLabel: act.label, danger: true }))) { t.busy = false; return; }
  if (!(await loadLive(t, { run: act.run, values }))) t.busy = false;
}

// Keeps an open panel current, but not under someone's typing.
function livePoll() {
  const t = liveTab();
  if (t && state.pane && !t.form && !t.busy && document.visibilityState === 'visible') loadLive(t);
}

async function loadTeamPanel() {
  const rb = el('right-body');
  if (!rb) return;
  const [sr, mr] = await Promise.all([api('/sessions'), api(`/team/messages${machineQuery()}`)]);
  const sessions = (sr.ok && Array.isArray(sr.data)) ? sr.data : [];
  const msgs = (mr.ok && Array.isArray(mr.data)) ? mr.data : [];
  const teamOpts = [
    { value: '*', label: '* (Broadcast all)' },
    ...sessions.map((s) => ({ value: s.name || s.id, label: s.name ? `${s.name} (${s.id})` : s.id })),
  ];
  let html =
    `<div class="files-head"><span style="color:var(--muted)">${sessions.length} peer sessions</span>` +
    `<button class="btn btn-sm" onclick="loadTeamPanel()">Refresh</button></div>`;
  html += `<div style="display:flex;flex-direction:column;gap:4px;margin-bottom:10px;">` +
    sessions.map((s) => {
      const label = s.name ? `<strong>${esc(s.name)}</strong> <span style="color:var(--muted);font-size:11px;">${esc(s.id)}</span>` : `<span>${esc(s.id)}</span>`;
      const active = s.id === state.sid ? ' style="border-color:var(--accent);"' : '';
      return `<div class="file-row"${active} onclick="selectSession(${jsArg(s.id)}, true)">` +
        `<div style="display:flex;justify-content:space-between;gap:6px;"><span>${label}</span>` +
        `<span style="color:var(--muted);font-size:11px;">${esc(s.status)} · ${esc(s.mode)}</span></div></div>`;
    }).join('') +
    `</div>`;
  html +=
    `<div style="border-top:1px solid var(--border);padding-top:8px;margin-bottom:10px;">` +
    `<div style="font-size:11.5px;color:var(--muted);margin-bottom:4px;">Send message from current session:</div>` +
    `<div id="team-to" class="ui-select-host ui-select-sm" style="margin-bottom:4px;"></div>` +
    `<div style="display:flex;gap:4px;">` +
    `<input id="team-msg" placeholder="Message peer agent..." style="flex:1;padding:4px 6px;background:var(--surface-2);color:var(--text);border:1px solid var(--border);border-radius:6px;font-size:12px;"/>` +
    `<button class="btn btn-sm btn-accent" onclick="sendTeamPanelMsg()">Send</button>` +
    `</div></div>`;
  html += `<div style="font-size:11.5px;color:var(--muted);margin-bottom:4px;">Recent peer traffic (${msgs.length}):</div>`;
  if (!msgs.length) {
    html += `<div style="color:var(--muted);font-size:12px;">No peer messages yet. Use /msg or SendMessage.</div>`;
  } else {
    html += msgs.slice().reverse().map((m) => {
      const fr = m.from_name || m.from_id;
      const to = m.to_name || m.to_id;
      return `<div class="card" style="margin-bottom:6px;padding:6px 8px;font-size:12px;">` +
        `<div style="color:var(--accent);font-weight:600;">⇄ ${esc(fr)} → ${esc(to)}</div>` +
        `<div style="white-space:pre-wrap;margin-top:2px;">${esc(m.body)}</div></div>`;
    }).join('');
  }
  rb.innerHTML = html;
  const tt = el('team-to');
  if (tt) uiSelect(tt, { options: teamOpts, value: teamOpts.length ? teamOpts[0].value : '', label: 'Send to', placeholder: 'No other sessions' });
}

async function sendTeamPanelMsg() {
  const sid = await ensureSession(false);
  const toEl = el('team-to');
  const msgEl = el('team-msg');
  if (!sid || !toEl || !msgEl) return;
  const to = (toEl.dataset.value || '').trim();
  const message = msgEl.value.trim();
  if (!to || !message) return;
  msgEl.value = '';
  const r = await api(`/sessions/${encodeURIComponent(sid)}/message_agent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ to, message, wake: true }),
  });
  if (r.ok) {
    await loadTeamPanel();
  }
}

// ── Overview panel and the slide-out pane ───────────────────────────────
// The overview card (top right of the chat) lists what the pane can show.
// The pane holds tabs: files, background task output, team, plugin panels,
// and a new tab that searches all of them.

const OV_KEY = 'hxo.overview';
const svg = (w, body, extra = '') => `<svg width="${w}" height="${w}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${body}</svg>`;
const ICONS = {
  check: '<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg>',
  rowEdit: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>',
  rowArchive: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>',
  rowUnarchive: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M12 16v-5m-2.5 2.5L12 11l2.5 2.5"/></svg>',
  rowMore: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>',
  rowDel: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  rowCheck: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  file: svg(16, '<path d="M5 2.75h6.5L15.25 6.5v10.75H5z"/><path d="M11.5 2.75V6.5h3.75"/>'),
  folder: svg(16, '<path d="M2.75 5.25a1.5 1.5 0 0 1 1.5-1.5h3.5l1.75 2h6.25a1.5 1.5 0 0 1 1.5 1.5v7.5a1.5 1.5 0 0 1-1.5 1.5H4.25a1.5 1.5 0 0 1-1.5-1.5z"/>'),
  team: svg(16, '<circle cx="7.5" cy="7" r="2.75"/><path d="M2.75 16c.5-2.75 2.4-4.25 4.75-4.25S11.75 13.25 12.25 16"/><circle cx="13.75" cy="7.75" r="2.25"/><path d="M13 11.9c2.1-.2 3.7 1.1 4.25 3.6"/>'),
  panel: svg(16, '<rect x="2.75" y="3.75" width="14.5" height="12.5" rx="2"/><path d="M12.25 3.75v12.5"/>'),
  term: svg(16, '<rect x="2.75" y="3.75" width="14.5" height="12.5" rx="2"/><path d="M6 8l2.5 2L6 12M10.5 12.5h3.5"/>'),
  ok: svg(16, '<circle cx="10" cy="10" r="7.25"/><path d="M7 10.25l2 2 4-4.5"/>'),
  fail: svg(16, '<circle cx="10" cy="10" r="7.25"/><path d="M7.5 7.5l5 5M12.5 7.5l-5 5"/>'),
  run: svg(16, '<circle cx="10" cy="10" r="7.25" stroke-dasharray="3 3"/>', 'class="spin"'),
  agent: svg(16, '<circle cx="10" cy="10" r="7.25"/><path d="M7 10.25l2 2 4-4.5"/>'),
  search: svg(16, '<circle cx="8.75" cy="8.75" r="5.25"/><path d="M12.75 12.75l4 4"/>'),
  copy: svg(15, '<rect x="6.75" y="6.75" width="10.5" height="10.5" rx="2"/><path d="M13.25 6.75V4.75a2 2 0 0 0-2-2h-6.5a2 2 0 0 0-2 2v6.5a2 2 0 0 0 2 2h2"/>'),
  download: svg(15, '<path d="M10 3v9.5M6 9l4 4 4-4M4 16.5h12"/>'),
  more: '<svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="10" cy="4.5" r="1.4"/><circle cx="10" cy="10" r="1.4"/><circle cx="10" cy="15.5" r="1.4"/></svg>',
  plus: svg(16, '<path d="M10 4v12M4 10h12"/>'),
  refresh: svg(15, '<path d="M16 10a6 6 0 1 1-1.76-4.24"/><path d="M16.25 3.5v3.25H13"/>'),
  close: svg(14, '<path d="M5 5l10 10M15 5L5 15"/>'),
  up: svg(14, '<path d="M5 12.5l5-5 5 5"/>'),
  down: svg(14, '<path d="M5 7.5l5 5 5-5"/>'),
  chev: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 2.5L8 6l-3.5 3.5"/></svg>',
};

// File-type badges (a few common ones; others get the plain file icon).
const FILE_BADGES = { json: ['{ }', '#f6c177'], md: ['M↓', '#82aaff'], go: ['GO', '#7fd4f0'], mod: ['GO', '#e57ab8'], c: ['C', '#82aaff'], h: ['H', '#c792ea'], js: ['JS', '#f2d36b'], mjs: ['JS', '#f2d36b'], ts: ['TS', '#5aa9e6'], tsx: ['TS', '#5aa9e6'], py: ['PY', '#7fc8a9'], xo: ['XO', '#e0876a'], rs: ['RS', '#e0a36a'], sh: ['$', '#a5d6a7'], css: ['#', '#82aaff'], html: ['<>', '#e0876a'], yml: ['Y', '#f28b82'], yaml: ['Y', '#f28b82'], toml: ['T', '#c792ea'] };

function fileGlyph(name) {
  const n = String(name || '');
  const ext = n.includes('.') ? n.split('.').pop().toLowerCase() : '';
  const b = FILE_BADGES[ext];
  return b ? `<span class="fbadge" style="color:${b[1]}">${b[0]}</span>` : ICONS.file;
}

// Phones and tablets (the layout's narrow breakpoint): the overview card sits
// over the chat, so it starts closed and its state is not saved for desktop.
const narrowMQ = window.matchMedia('(max-width: 860px)');
let narrowOvOpen = false;
function isNarrow() { return narrowMQ.matches; }

function overviewShown() {
  if (isNarrow()) return narrowOvOpen;
  try { return localStorage.getItem(OV_KEY) !== '0'; } catch (_) { return true; }
}

// Closes the sidebar drawer and the overview card on a narrow screen.
function closeNarrowOverlays() {
  if (!isNarrow()) return;
  el('app-root').classList.remove('show-left');
  if (narrowOvOpen) { narrowOvOpen = false; syncOverview(); }
}

const paneData = { tasks: [], subagents: [] };

function taskTitle(t) {
  return t.description || singleLine(t.command, 80);
}

function singleLine(s, n) {
  const f = String(s || '').replace(/\s+/g, ' ').trim();
  return f.length > n ? `${f.slice(0, n - 1)}…` : f;
}

function taskIcon(t) {
  if (t.status === 'running') return ICONS.run;
  if (t.status !== 'done' || t.exit_code) return ICONS.fail;
  return ICONS.term;
}

function panelIcon(p) {
  if (p.kind === 'workspace_files') return ICONS.file;
  if (p.kind === 'team_bus') return ICONS.team;
  return ICONS.panel;
}

function renderOverview(panels) {
  if (panels) state.panels = panels;
  const card = el('overview-card');
  if (!card) return;
  const items = (state.panels || []).map((p) =>
    `<button class="ov-item" onclick="openPanel(${jsArg(p.id)})"><span class="ov-ic">${panelIcon(p)}</span><span>${esc(p.title || p.id)}</span></button>`).join('');
  const sec = (label, what, list, row) => {
    if (!list.length) return '';
    const open = ovOpen(what);
    const all = ovAll[what];
    const shown = all ? list : list.slice(0, OV_ROWS);
    const more = list.length - shown.length;
    return `<div class="ov-sep"></div><button class="ov-item ov-sec" onclick="ovToggle(${jsArg(what)})" aria-expanded="${open}"><span>${label}</span><span class="ov-count">${list.length}</span><span class="ov-caret${open ? ' open' : ''}">${svg(14, '<path d="M6 8l4 4 4-4"/>')}</span></button>` +
      (open ? shown.map(row).join('') + (more > 0 ? `<button class="ov-more" onclick="ovShowAll(${jsArg(what)})">Show ${more} more ${label.toLowerCase()}</button>` : '') : '');
  };
  card.innerHTML =
    `<div class="ov-head">Overview</div>` +
    (items || `<div class="ov-empty">No panels. Turn on Files or Team in Settings, Plugins.</div>`) +
    sec('Subagents', 'subagents', paneData.subagents, (a) =>
      `<button class="ov-item ov-run" onclick="openSubagent(${jsArg(a.id)})" data-tip="${esc(singleLine(a.task, 300))}"><span class="ov-ic ${runClass(a.status)}">${runIcon(a.status)}</span><span class="ov-label">${esc(a.title || 'Subagent')}${a.tool_calls ? `<span class="ov-dim"> (${a.tool_calls} tool calls)</span>` : ''}</span></button>`) +
    sec('Background Tasks', 'tasks', paneData.tasks, (k) =>
      `<button class="ov-item ov-run" onclick="showTask(${jsArg(k.key || k.id)})" data-tip="${esc(singleLine(k.command, 300))}"><span class="ov-ic ${runClass(k.status, k.exit_code)}">${runIcon(k.status, k.exit_code)}</span><span class="ov-label">${esc(taskTitle(k))}</span></button>`);
  syncOverview();
}

// Overview sections: open or folded (kept), and whether every row shows.
const OV_ROWS = 8;
const ovAll = {};

function ovOpen(what) {
  try { const v = localStorage.getItem(`hxo.ov.${what}`); return v === null ? what === 'subagents' : v === '1'; } catch (_) { return true; }
}

function ovToggle(what) {
  try { localStorage.setItem(`hxo.ov.${what}`, ovOpen(what) ? '0' : '1'); } catch (_) {}
  renderOverview();
}

function ovShowAll(what) {
  ovAll[what] = true;
  renderOverview();
}

function runClass(status, code) {
  if (status === 'running') return 'run';
  if (status === 'error' || status === 'ended' || status === 'stopped' || code) return 'bad';
  return 'ok';
}

function runIcon(status, code) {
  if (status === 'running') return ICONS.run;
  if (status === 'error' || code) return ICONS.fail;
  if (status === 'ended' || status === 'stopped') return ICONS.fail;
  return ICONS.ok;
}

function syncOverview() {
  const app = el('app-root');
  app.classList.toggle('overview-open', overviewShown() && !state.pane);
  app.classList.toggle('narrow-ov', isNarrow());
  const b = el('overview-btn');
  if (b) b.classList.toggle('on', overviewShown() || !!state.pane);
}

function toggleOverview() {
  if (isNarrow()) {
    el('app-root').classList.remove('show-left');
    // A phone has no room for the card: the button opens the bottom sheet, at the
    // last tab or at the launcher (files, panels, subagents, tasks).
    narrowOvOpen = false;
    if (state.pane) { closePane(); return; }
    if (state.tabs.length) { showPane(); renderPane(); } else { openNewTab(); }
    syncOverview();
    return;
  }
  if (state.pane) {
    closePane();
    try { localStorage.setItem(OV_KEY, '1'); } catch (_) {}
  } else {
    try { localStorage.setItem(OV_KEY, overviewShown() ? '0' : '1'); } catch (_) {}
  }
  syncOverview();
}

// ── Tabs ────────────────────────────────────────────────────────────────

let tabSeq = 0;

function activeTab() {
  return state.tabs.find((t) => t.id === state.activeTab) || null;
}

function showPane() {
  state.pane = true;
  el('app-root').classList.add('pane-open');
  syncOverview();
}

// Maximize: the pane takes the whole window; a small box below still sends
// to the chat.
const MAX_ICON = svg(17, '<path d="M3.5 7.5v-4h4M12.5 3.5h4v4M16.5 12.5v4h-4M7.5 16.5h-4v-4"/>');
const RESTORE_ICON = svg(17, '<path d="M7.5 3.5v4h-4M16.5 7.5h-4v-4M12.5 16.5v-4h4M3.5 12.5h4v4"/>');

function syncMaxBtn() {
  const b = el('pane-max-btn');
  if (!b) return;
  const on = el('app-root').classList.contains('pane-max');
  b.innerHTML = on ? RESTORE_ICON : MAX_ICON;
  b.setAttribute('data-tip', on ? 'Restore Pane' : 'Maximize Pane');
}

function toggleMaxPane(force) {
  const app = el('app-root');
  const on = force != null ? force : !app.classList.contains('pane-max');
  app.classList.toggle('pane-max', on);
  syncMaxBtn();
}

function paneAsk() {
  const inp = el('pane-ask-in');
  const v = inp.value.trim();
  if (!v && !ctx.comments.length && !ctx.quotes.length) return;
  inp.value = '';
  el('prompt-input').value = v;
  sendPrompt();
}

function closePane() {
  state.pane = null;
  toggleMaxPane(false);
  el('app-root').classList.remove('pane-open');
  syncOverview();
}

function addTab(t, replaceId) {
  t.id = t.id || `t${++tabSeq}`;
  const i = replaceId ? state.tabs.findIndex((x) => x.id === replaceId) : -1;
  if (i >= 0) state.tabs[i] = t; else state.tabs.push(t);
  state.activeTab = t.id;
  showPane();
  renderPane();
  return t;
}

function selectTab(id) {
  state.activeTab = id;
  showPane();
  renderPane();
}

async function closeTab(id, ev) {
  if (ev) ev.stopPropagation();
  let i = state.tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const t = state.tabs[i];
  if (t.editing && !(await uiConfirm('Discard changes?', `Your edits to ${t.path} are not saved.`, { okLabel: 'Discard', danger: true }))) return;
  i = state.tabs.indexOf(t);
  if (i < 0) return;
  state.tabs.splice(i, 1);
  if (state.activeTab === id) {
    const n = state.tabs[Math.min(i, state.tabs.length - 1)];
    state.activeTab = n ? n.id : null;
  }
  if (!state.tabs.length) { closePane(); return; }
  renderPane();
}

function tabLabel(t) {
  if (t.kind === 'file') return t.path ? t.path.split('/').pop() : 'Open File';
  if (t.kind === 'task') { const k = findTask(t.tid); return k ? taskTitle(k) : 'Background Task'; }
  if (t.kind === 'new') return 'New Tab';
  if (t.kind === 'image') return t.title || 'Image';
  if (t.kind === 'subagent') { const a = findSubagent(t.said); return a ? a.title : 'Subagent'; }
  return t.title || 'Panel';
}

function tabIcon(t) {
  if (t.kind === 'file') return t.path ? fileGlyph(t.path.split('/').pop()) : ICONS.file;
  if (t.kind === 'task') return ICONS.term;
  if (t.kind === 'image') return svg(16, '<rect x="2.75" y="3.75" width="14.5" height="12.5" rx="2"/><circle cx="7.5" cy="8.25" r="1.5"/><path d="M17.25 13l-4-4-7.5 7.25"/>');
  if (t.kind === 'new') return ICONS.search;
  if (t.kind === 'team') return ICONS.team;
  if (t.kind === 'subagent') return ICONS.agent;
  return ICONS.panel;
}

function tabTip(t) {
  if (t.kind === 'file' && t.path) return t.abs || t.path;
  if (t.kind === 'image') return t.src;
  return tabLabel(t);
}

function renderTabs() {
  const host = el('pane-title');
  host.innerHTML =
    `<div class="ptabs">` +
    state.tabs.map((t) =>
      `<div class="ptab${t.id === state.activeTab ? ' active' : ''}" onclick="selectTab(${jsArg(t.id)})" data-tip="${esc(tabTip(t))}" data-tip-below="1">` +
      `<span class="ptab-ic">${tabIcon(t)}</span><span class="ptab-name">${esc(tabLabel(t))}</span>` +
      `<button class="ptab-x" onclick="closeTab(${jsArg(t.id)}, event)" aria-label="Close tab">${ICONS.close}</button></div>`).join('') +
    `<button class="ptab-new" onclick="openNewTab()" data-tip="New Tab" data-tip-below="1" aria-label="New tab">${ICONS.plus}</button></div>`;
}

function renderPane() {
  renderTabs();
  const t = activeTab();
  const body = el('pane-body');
  if (!t) { body.innerHTML = ''; return; }
  if (body.dataset.tab === t.id && body.dataset.kind === t.kind && t.kind !== 'team' && t.kind !== 'panel') {
    renderTabBody(t, false);
    return;
  }
  body.dataset.tab = t.id;
  body.dataset.kind = t.kind;
  renderTabBody(t, true);
}

function renderTabBody(t, fresh) {
  const body = el('pane-body');
  if (t.kind === 'file') {
    if (fresh || !el('fv-main')) {
      body.className = 'pane-body pane-split';
      body.innerHTML =
        `<div class="fv"><div id="fv-bar" class="fv-bar"></div><div id="fv-find" class="fv-find" hidden></div><div id="fv-main" class="fv-main"></div></div>` +
        `<div class="ft"><div class="resizer resizer-tree" data-resize="tree" title="Drag to resize, double-click to reset"></div>` +
        `<div class="ft-head"><span>Workspace</span><button class="icon-btn" onclick="refreshTree()" title="Refresh" aria-label="Refresh">${ICONS.refresh}</button></div>` +
        `<div id="ft-tree" class="ft-tree"></div></div>`;
      if (files.forSid !== state.sid || !files.dirs.has('')) { treeReset(); loadTreeRoot(); } else renderTree();
      // Phone: no file yet, so start with the tree open to pick one.
      body.classList.toggle('tree-open', isNarrow() && !t.path);
    }
    renderFileView(t);
  } else if (t.kind === 'task') {
    body.className = 'pane-body pane-split';
    body.innerHTML =
      `<div class="fv"><div class="fv-bar"><div class="fv-crumbs"><span class="fv-cur">Background Task Output</span></div></div><div id="task-main" class="fv-main"></div></div>` +
      `<div class="ft"><div class="resizer resizer-tree" data-resize="tree" title="Drag to resize, double-click to reset"></div>` +
      `<div class="ft-head"><span>Background Tasks</span><button class="icon-btn" onclick="loadTasks(true)" title="Refresh" aria-label="Refresh">${ICONS.refresh}</button></div>` +
      `<div id="task-list" class="ft-tree"></div></div>`;
    renderTaskList(t);
    loadTaskOutput(t);
  } else if (t.kind === 'new') {
    body.className = 'pane-body';
    if (fresh || !el('nt-input')) {
      body.innerHTML =
        `<div class="nt"><div class="nt-box">${ICONS.search}<input id="nt-input" class="nt-input" placeholder="Search tabs, files and more" autocomplete="off" spellcheck="false"/>` +
        `<button id="nt-clear" class="icon-btn" onclick="ntClear()" aria-label="Clear" hidden>${ICONS.close}</button></div><div id="nt-results" class="nt-results"></div></div>`;
      const inp = el('nt-input');
      inp.value = t.q || '';
      inp.addEventListener('input', () => { t.q = inp.value; t.sel = 0; ntSearch(t); });
      inp.addEventListener('keydown', (e) => ntKey(e, t));
      // (Not on a touch screen, where focus would raise the keyboard over the list.)
      if (!matchMedia('(pointer: coarse)').matches) setTimeout(() => inp.focus(), 30);
    }
    ntSearch(t);
  } else if (t.kind === 'image') {
    body.className = 'pane-body pane-image';
    body.innerHTML = `<div class="fv"><div class="fv-bar"><div class="fv-crumbs"><span class="fv-cur" title="${esc(t.src)}">${esc(t.title)}</span></div>` +
      `<div class="fv-actions">${imageZoomBar(t.zoom)}<button class="icon-btn" onclick="imageMenu(this)" data-tip="More" aria-label="More">${ICONS.more}</button></div></div>` +
      `<div class="fv-main">${imageViewHtml(t.src, t.zoom)}</div></div>`;
  } else if (t.kind === 'subagent') {
    const a = findSubagent(t.said) || {};
    body.className = 'pane-body pane-sa';
    body.innerHTML = `<div class="sa"><div class="sa-bar"><div id="sa-head" class="sa-head"><span class="ov-ic ${runClass(a.status)}">${runIcon(a.status)}</span><span class="sa-name">${esc(a.title || 'Subagent')}</span></div>` +
      `<button class="icon-btn" onclick="copyText(${esc(JSON.stringify(a.task || ''))}, this)" data-tip="Copy task" aria-label="Copy task">${ICONS.copy}</button></div>` +
      `<div id="sa-main" class="sa-main"><div class="fv-empty">${ICONS.run}</div></div></div>`;
    loadSubagentView(t);
  } else if (t.kind === 'live') {
    if (fresh || !el('live')) {
      body.className = 'pane-body';
      body.innerHTML = `<div id="live" class="live"></div>`;
    }
    drawLive(t);
    if (fresh) loadLive(t);
  } else {
    body.className = 'pane-body';
    body.innerHTML = `<div id="right-body" class="right-body"></div>`;
    if (t.kind === 'team') loadTeamPanel();
    else el('right-body').innerHTML = t.html || `<div style="color:var(--muted)">Plugin panel: ${esc(t.title || '')}</div>`;
  }
}

// The overview card's panels: Files opens (or shows) a file tab.
function openPanel(id) {
  const p = (state.panels || []).find((x) => x.id === id);
  if (!p) return;
  if (p.kind === 'workspace_files') { openFilesTab(); return; }
  const kind = p.kind === 'team_bus' ? 'team' : p.kind === 'live' ? 'live' : 'panel';
  const have = state.tabs.find((t) => t.kind === kind && t.pid === p.id);
  if (have) { selectTab(have.id); return; }
  addTab({ kind, pid: p.id, title: p.title || p.id, html: p.html || '' });
}

function openFilesTab(replaceId) {
  const cur = activeTab();
  if (!replaceId && cur && cur.kind === 'file') { showPane(); renderPane(); return; }
  const have = state.tabs.find((t) => t.kind === 'file');
  if (!replaceId && have) { selectTab(have.id); return; }
  addTab({ kind: 'file', path: '' }, replaceId);
}

function openNewTab(section) {
  addTab({ kind: 'new', q: '', sel: 0, expand: section || '' });
}

// A session switch: tabs belong to the session that was open.
function paneSessionChanged() {
  paneData.subagents = [];
  paneData.tasks = [];
  state.tabs = state.tabs.filter((t) => t.kind === 'team' || t.kind === 'panel' || t.kind === 'live' || t.kind === 'new');
  if (!state.tabs.some((t) => t.id === state.activeTab)) state.activeTab = state.tabs.length ? state.tabs[0].id : null;
  treeReset();
  if (state.pane) { if (state.tabs.length) renderPane(); else closePane(); }
  loadTasks(false);
  loadSubagents();
  renderOverview();
}

// ── Background tasks ────────────────────────────────────────────────────

let taskPoll = null;
let tasksSoon = null;

function loadTasksSoon() {
  clearTimeout(tasksSoon);
  tasksSoon = setTimeout(() => loadTasks(), 400);
}

async function loadTasks(rerender) {
  if (!state.sid) { paneData.tasks = []; renderOverview(); return; }
  const sid = state.sid;
  const r = await api(`/sessions/${encodeURIComponent(sid)}/bg`);
  if (sid !== state.sid) return;
  paneData.tasks = (r.ok && r.data && r.data.tasks) || [];
  renderOverview();
  const t = activeTab();
  if (state.pane && t && (t.kind === 'task' || (t.kind === 'new' && rerender !== false))) {
    if (t.kind === 'task') renderTaskList(t); else ntSearch(t);
  }
}

function renderTaskList(t) {
  const list = el('task-list');
  if (!list) return;
  list.innerHTML = paneData.tasks.length
    ? paneData.tasks.map((k) =>
      `<div class="ft-row tk-row${(k.key || k.id) === t.tid ? ' current' : ''}" onclick="showTask(${jsArg(k.key || k.id)})" data-tip="${esc(singleLine(k.command, 200))}">` +
      `<span class="ft-ic tk-ic ${k.status === 'running' ? 'run' : (k.exit_code || k.status !== 'done') ? 'bad' : ''}">${taskIcon(k)}</span><span class="ft-name">${esc(taskTitle(k))}</span></div>`).join('')
    : `<div class="ft-row ft-muted">No background tasks in this session.</div>`;
}

function findTask(key) {
  return paneData.tasks.find((x) => (x.key || x.id) === key) || null;
}

function showTask(tid) {
  const t = activeTab();
  if (t && t.kind === 'task') { t.tid = tid; renderTabs(); renderTaskList(t); loadTaskOutput(t); }
  else addTab({ kind: 'task', tid });
}

async function loadTaskOutput(t) {
  clearTimeout(taskPoll);
  const main = el('task-main');
  if (!main || !state.sid) return;
  if (!t.tid) { main.innerHTML = `<div class="fv-empty">Pick a task.</div>`; return; }
  const r = await api(`/sessions/${encodeURIComponent(state.sid)}/bg/${encodeURIComponent(t.tid)}`);
  if (activeTab() !== t || !el('task-main')) return;
  if (!r.ok) { main.innerHTML = `<div class="fv-empty">${esc((r.data && r.data.error) || 'This task is gone.')}</div>`; return; }
  const k = r.data;
  const keep = main.scrollTop + main.clientHeight >= main.scrollHeight - 8;
  const out = String(k.output || '');
  const lines = out.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const status = k.status === 'running' ? `<span class="tk-status run">running</span>` : `<span class="tk-status ${k.exit_code || k.status !== 'done' ? 'bad' : ''}">${k.status === 'done' ? `exit ${k.exit_code}` : k.status === 'ended' ? 'ended with an earlier run' : esc(k.status)}</span>`;
  main.innerHTML =
    `<div class="tk-cmd"><pre>${esc(k.command)}</pre><div class="tk-cmd-side">${status}<button class="icon-btn" onclick="copyText(${esc(JSON.stringify(k.command))}, this)" data-tip="Copy command" aria-label="Copy command">${ICONS.copy}</button></div></div>` +
    (out ? `<div class="fv-code"><pre class="fv-nums" aria-hidden="true">${lines.map((_, i) => i + 1).join('\n')}</pre><pre class="fv-text">${esc(lines.join('\n'))}</pre></div>` : `<div class="fv-empty" style="height:auto;padding:30px">No output yet.</div>`);
  if (keep && k.status === 'running') main.scrollTop = main.scrollHeight;
  if (k.status === 'running') taskPoll = setTimeout(() => { if (activeTab() === t) { loadTaskOutput(t); loadTasks(false); } }, 1500);
}

// Copies, then shows a check mark in the button for a moment.
function copyText(s, btn) {
  clip(s).then((ok) => {
    if (!btn || !ok || btn.dataset.copying) return;
    btn.dataset.copying = '1';
    const old = btn.getAttribute('data-tip');
    const icon = btn.innerHTML;
    btn.setAttribute('data-tip', 'Copied');
    if (btn.querySelector('svg')) btn.innerHTML = ICONS.check;
    setTimeout(() => { btn.setAttribute('data-tip', old || 'Copy'); btn.innerHTML = icon; delete btn.dataset.copying; }, 1200);
  });
}

// Subagents: the session keeps a record of each (and its transcript).
let saSoon = null;
let saPoll = null;

function noteSubagent() {
  clearTimeout(saSoon);
  saSoon = setTimeout(() => loadSubagents(), 300);
}

async function loadSubagents() {
  clearTimeout(saPoll);
  if (!state.sid) { paneData.subagents = []; renderOverview(); return; }
  const sid = state.sid;
  const r = await api(`/sessions/${encodeURIComponent(sid)}/subagents`);
  if (sid !== state.sid) return;
  paneData.subagents = (r.ok && r.data && r.data.subagents) || [];
  renderOverview();
  const t = activeTab();
  if (state.pane && t && t.kind === 'new') ntSearch(t);
  if (paneData.subagents.some((a) => a.status === 'running')) saPoll = setTimeout(loadSubagents, 4000);
}

function openSubagent(id) {
  const have = state.tabs.find((t) => t.kind === 'subagent' && t.said === id);
  if (have) { selectTab(have.id); return; }
  addTab({ kind: 'subagent', said: id });
}

function findSubagent(id) {
  return paneData.subagents.find((a) => a.id === id) || null;
}

let saViewPoll = null;

async function loadSubagentView(t) {
  clearTimeout(saViewPoll);
  const main = el('sa-main');
  if (!main || !state.sid) return;
  const r = await api(`/sessions/${encodeURIComponent(state.sid)}/subagents/${encodeURIComponent(t.said)}`);
  if (activeTab() !== t || !el('sa-main')) return;
  if (!r.ok) { main.innerHTML = `<div class="fv-empty">${esc((r.data && r.data.error) || 'This subagent is gone.')}</div>`; return; }
  const a = r.data.subagent;
  const keep = main.scrollTop + main.clientHeight >= main.scrollHeight - 8;
  const head = el('sa-head');
  if (head) head.innerHTML = `<span class="ov-ic ${runClass(a.status)}">${runIcon(a.status)}</span><span class="sa-name" title="${esc(a.title)}">${esc(a.title || 'Subagent')}</span>`;
  main.innerHTML = subagentBody(a, r.data.items || [], r.data.has_transcript, t);
  if (keep && a.status === 'running') main.scrollTop = main.scrollHeight;
  if (a.status === 'running') saViewPoll = setTimeout(() => { if (activeTab() === t) loadSubagentView(t); }, 2000);
}

function fmtSpan(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60 ? `${s % 60}s` : ''}`.trim();
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

// The transcript: its task, then text, with runs of tool calls folded into
// "Worked: N tool calls" (click to see them).
function subagentBody(a, items, hasTranscript, t) {
  t.open = t.open || {};
  let first = true;
  const blocks = [];
  let tools = [];
  const flush = () => {
    if (!tools.length) return;
    const k = blocks.length;
    const open = !!t.open[k];
    const errs = tools.filter((x) => x.err).length;
    blocks.push(`<div class="sa-work"><button class="sa-worked" onclick="saFold(${k})">${open ? 'Hide' : 'Worked:'} ${tools.length} tool ${tools.length === 1 ? 'call' : 'calls'}${errs ? `, ${errs} failed` : ''} <span class="ov-caret${open ? ' open' : ''}">${svg(13, '<path d="M8 6l4 4-4 4"/>')}</span></button>` +
      (open ? `<div class="sa-tools">${tools.map((x) => `<div class="sa-tool${x.err ? ' bad' : ''}">${toolSummary(`${x.name} ${JSON.stringify(x.input || {})}`, '')}</div>`).join('')}</div>` : '') + `</div>`);
    tools = [];
  };
  const errIds = new Set(items.filter((x) => x.type === 'tool_error').map((x) => x.id));
  for (const it of items) {
    if (it.type === 'tool') { tools.push({ name: it.name, input: it.input, err: errIds.has(it.id) }); continue; }
    if (it.type !== 'text') continue;
    flush();
    if (it.role === 'user') {
      if (first) { first = false; continue; }
      blocks.push(`<div class="sa-user">${esc(it.text)}</div>`);
    } else {
      blocks.push(`<div class="sa-text md">${renderMarkdown(it.text)}</div>`);
    }
  }
  flush();
  const meta = [a.role, a.turns ? `${a.turns} turns` : '', a.tool_calls ? `${a.tool_calls} tool calls` : '',
    a.finished_ms && a.started_ms ? `took ${fmtSpan(a.finished_ms - a.started_ms)}` : a.started_ms ? `started ${agoText(a.started_ms)}` : ''].filter(Boolean).join(' · ');
  const tail = a.status === 'running'
    ? `<div class="sa-live">${ICONS.run}<span>Working…</span></div>`
    : (!hasTranscript && a.output ? `<div class="sa-text md">${renderMarkdown(a.output)}</div>` : '');
  return `<details class="sa-task"><summary>Task</summary><pre>${esc(a.task)}</pre></details>` +
    (blocks.length ? blocks.join('') : (a.status === 'running' ? '' : `<div class="fv-empty" style="height:auto;padding:24px">${hasTranscript ? 'No messages.' : 'No transcript was kept for this subagent.'}</div>`)) +
    tail + `<div class="sa-meta">${esc(meta)}</div>`;
}

function saFold(k) {
  const t = activeTab();
  if (!t || t.kind !== 'subagent') return;
  t.open = t.open || {};
  t.open[k] = !t.open[k];
  loadSubagentView(t);
}

// ── New tab: search tabs, files and more ────────────────────────────────

let ntTimer = null;
let ntFiles = { q: '', list: [] };

function ntClear() {
  const t = activeTab();
  if (!t || t.kind !== 'new') return;
  t.q = '';
  el('nt-input').value = '';
  el('nt-input').focus();
  ntSearch(t);
}

function ntItems(t) {
  const q = (t.q || '').trim().toLowerCase();
  const groups = [];
  const has = (s) => String(s || '').toLowerCase().includes(q);
  if (!q) {
    const acts = [{ icon: ICONS.file, label: 'Open File', go: () => openFilesTab(t.id) }];
    for (const p of state.panels || []) {
      if (p.kind === 'workspace_files') continue;
      acts.push({ icon: panelIcon(p), label: p.title || p.id, go: () => { closeTab(t.id); openPanel(p.id); } });
    }
    groups.push({ items: acts });
  } else {
    const tabs = state.tabs.filter((x) => x.id !== t.id && x.kind !== 'new' && has(tabLabel(x) + ' ' + (x.path || '')));
    if (tabs.length) groups.push({ label: 'Tabs', items: tabs.map((x) => ({ icon: tabIcon(x), label: tabLabel(x), sub: x.path ? dirOf(x.path) : '', go: () => { closeTab(t.id); selectTab(x.id); } })) });
    if (ntFiles.q === q && ntFiles.list.length) groups.push({ label: 'Files', items: ntFiles.list.map((p) => ({ icon: fileGlyph(p.split('/').pop()), label: p.split('/').pop(), sub: dirOf(p), go: () => openFileTab(p, 0, 0, t.id) })) });
  }
  const sa = paneData.subagents.map((a, i) => ({ a, i })).filter(({ a }) => !q || has(`${a.title} ${a.task}`));
  if (sa.length) {
    const all = t.expand === 'subagents' || !!q;
    groups.push({ label: 'Subagents', count: q ? 0 : paneData.subagents.length, more: !all && sa.length > 4 ? 'subagents' : '', items: (all ? sa : sa.slice(0, 4)).map(({ a }) => ({ icon: runIcon(a.status), label: a.title, go: () => addTab({ kind: 'subagent', said: a.id }, t.id) })) });
  }
  const tk = paneData.tasks.filter((k) => !q || has(taskTitle(k) + ' ' + k.command));
  if (tk.length) {
    const all = t.expand === 'tasks' || !!q;
    groups.push({ label: 'Background Tasks', count: q ? 0 : paneData.tasks.length, more: !all && tk.length > 4 ? 'tasks' : '', items: (all ? tk : tk.slice(0, 4)).map((k) => ({ icon: taskIcon(k), label: taskTitle(k), tail: q ? singleLine(k.command, 300) : '', go: () => addTab({ kind: 'task', tid: k.key || k.id }, t.id) })) });
  }
  return groups;
}

function dirOf(p) {
  const i = p.lastIndexOf('/');
  return i > 0 ? p.slice(0, i) : '';
}

function ntSearch(t) {
  const q = (t.q || '').trim().toLowerCase();
  const clr = el('nt-clear');
  if (clr) clr.hidden = !q;
  ntRender(t);
  if (q && ntFiles.q !== q) {
    clearTimeout(ntTimer);
    ntTimer = setTimeout(async () => {
      const r = await api(`${filesBase()}/find?q=${encodeURIComponent(q)}`);
      ntFiles = { q, list: (r.ok && r.data && r.data.files) || [] };
      if (activeTab() === t && (t.q || '').trim().toLowerCase() === q) ntRender(t);
    }, 120);
  }
}

function ntRender(t) {
  const box = el('nt-results');
  if (!box) return;
  const groups = ntItems(t);
  t.flat = [];
  let html = '';
  for (const g of groups) {
    if (g.label) html += `<div class="nt-label">${esc(g.label)}${g.count ? ` <span class="ov-count">${g.count}</span>` : ''}</div>`;
    for (const it of g.items) {
      const i = t.flat.length;
      t.flat.push(it);
      html += `<div class="nt-item${i === (t.sel || 0) && (t.q || '').trim() ? ' sel' : ''}" data-i="${i}" onmousemove="ntHover(${i})" onclick="ntGo(${i})">` +
        `<span class="nt-ic">${it.icon}</span><span class="nt-name">${esc(it.label)}</span>` +
        (it.sub ? `<span class="nt-sub">${esc(it.sub)}</span>` : '') +
        (it.tail ? `<span class="nt-tail">${esc(it.tail)}</span>` : '') + `</div>`;
    }
    if (g.more) html += `<button class="nt-more" onclick="ntExpand(${jsArg(g.more)})">See all</button>`;
  }
  if (!t.flat.length) html = `<div class="nt-none">${(t.q || '').trim() ? (ntFiles.q === (t.q || '').trim().toLowerCase() ? 'Nothing found.' : 'Searching…') : ''}</div>`;
  box.innerHTML = html;
}

function ntHover(i) {
  const t = activeTab();
  if (!t || t.sel === i) return;
  t.sel = i;
  document.querySelectorAll('.nt-item').forEach((n) => n.classList.toggle('sel', +n.dataset.i === i));
}

function ntGo(i) {
  const t = activeTab();
  const it = t && t.flat && t.flat[i];
  if (it) it.go();
}

function ntExpand(what) {
  const t = activeTab();
  if (!t) return;
  t.expand = what;
  ntRender(t);
}

function ntKey(e, t) {
  const n = (t.flat || []).length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!n) return;
    t.sel = ((t.sel || 0) + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
    document.querySelectorAll('.nt-item').forEach((x) => x.classList.toggle('sel', +x.dataset.i === t.sel));
    const s = document.querySelector('.nt-item.sel');
    if (s) s.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') {
    e.preventDefault();
    ntGo(t.sel || 0);
  } else if (e.key === 'Escape' && t.q) {
    e.stopPropagation();
    ntClear();
  }
}

// ── Files ───────────────────────────────────────────────────────────────
// The tree loads one folder at a time; the session's own workspace when a
// session is open (those paths relay to the terminal that runs it).

const files = { root: '', open: new Set(['']), dirs: new Map(), loading: new Set(), forSid: undefined };

function filesBase() {
  return state.sid ? `/sessions/${encodeURIComponent(state.sid)}` : '/workspace';
}

function treeReset() {
  files.forSid = state.sid;
  files.dirs = new Map();
  files.loading = new Set();
  files.open = new Set(['']);
  files.root = '';
}

async function loadDir(rel) {
  files.loading.add(rel);
  const r = await api(`${filesBase()}/dir?path=${encodeURIComponent(rel)}`);
  files.loading.delete(rel);
  if (r.ok) {
    if (rel === '') files.root = r.data.root || 'workspace';
    files.dirs.set(rel, { entries: r.data.entries || [], more: !!r.data.more });
  } else {
    files.dirs.set(rel, { entries: [], err: (r.data && r.data.error) || 'Cannot list this folder' });
  }
}

async function loadTreeRoot() {
  await loadDir('');
  renderTree();
  const t = activeTab();
  if (t && t.kind === 'file' && t.path && !t.editing && el('fv-bar')) renderFileView(t);
}

async function refreshTree() {
  const open = [...files.open];
  files.dirs = new Map();
  await Promise.all(open.map((d) => loadDir(d)));
  renderTree();
  const t = activeTab();
  if (t && t.kind === 'file' && t.path && !t.editing) openFileTab(t.path, t.line, t.lineEnd, null, true);
}

async function revealInTree(p) {
  const parts = p.split('/');
  let cur = '';
  for (let i = 0; i < parts.length - 1; i++) {
    cur = cur ? `${cur}/${parts[i]}` : parts[i];
    files.open.add(cur);
    if (!files.dirs.has(cur)) await loadDir(cur);
  }
  renderTree();
  const row = document.querySelector('.ft-row.current');
  // Scroll only the tree's own list: scrollIntoView also moves every box
  // around it, and on a phone that slid the whole pane sideways toward the
  // hidden tree drawer.
  const list = row && row.closest('.ft-tree');
  if (list) {
    const r = row.getBoundingClientRect(), l = list.getBoundingClientRect();
    if (r.top < l.top) list.scrollTop += r.top - l.top;
    else if (r.bottom > l.bottom) list.scrollTop += r.bottom - l.bottom;
  }
}

async function toggleDir(enc) {
  const rel = decodeURIComponent(enc);
  if (files.open.has(rel)) {
    files.open.delete(rel);
  } else {
    files.open.add(rel);
    if (!files.dirs.has(rel)) { renderTree(); await loadDir(rel); }
  }
  renderTree();
}

function treeRows(rel, depth, curPath) {
  const d = files.dirs.get(rel);
  if (!d) return files.loading.has(rel) ? `<div class="ft-row ft-muted" style="--d:${depth}">Loading…</div>` : '';
  if (d.err) return `<div class="ft-row ft-err" style="--d:${depth}">${esc(d.err)}</div>`;
  let out = '';
  for (const e of d.entries) {
    const enc = encodeURIComponent(e.path);
    if (e.dir) {
      const open = files.open.has(e.path);
      out += `<div class="ft-row${open ? ' open' : ''}" style="--d:${depth}" onclick="toggleDir(${jsArg(enc)})">` +
        `<span class="ft-chev">${ICONS.chev}</span><span class="ft-ic">${ICONS.folder}</span><span class="ft-name">${esc(e.name)}</span></div>`;
      if (open) out += treeRows(e.path, depth + 1, curPath);
    } else {
      out += `<div class="ft-row${e.path === curPath ? ' current' : ''}" style="--d:${depth}" onclick="openFileTab(${jsArg(e.path)})">` +
        `<span class="ft-chev"></span><span class="ft-ic">${fileGlyph(e.name)}</span><span class="ft-name">${esc(e.name)}</span></div>`;
    }
  }
  if (d.more) out += `<div class="ft-row ft-muted" style="--d:${depth}">… more not shown</div>`;
  if (!d.entries.length) out += `<div class="ft-row ft-muted" style="--d:${depth}">Empty</div>`;
  return out;
}

function renderTree() {
  const tr = el('ft-tree');
  if (!tr) return;
  const t = activeTab();
  const curPath = t && t.kind === 'file' ? t.path : '';
  const open = files.open.has('');
  tr.innerHTML =
    `<div class="ft-row${open ? ' open' : ''}" style="--d:0" onclick="toggleDir('')">` +
    `<span class="ft-chev">${ICONS.chev}</span><span class="ft-ic">${ICONS.folder}</span><span class="ft-name">${esc(files.root || '…')}</span></div>` +
    (open ? treeRows('', 1, curPath) : '');
}

// Open `rel` in a file tab: the tab already showing it, else the active file
// tab (or `replaceId`), else a new one. `line`/`lineEnd` mark a range.
async function openFileTab(rel, line, lineEnd, replaceId, quiet) {
  setPaneTree(false);
  let t = state.tabs.find((x) => x.kind === 'file' && x.path === rel);
  if (!t) {
    const cur = replaceId ? state.tabs.find((x) => x.id === replaceId) : activeTab();
    if (cur && ((cur.kind === 'file' && !cur.editing) || cur.id === replaceId)) {
      t = { kind: 'file', id: cur.id };
      state.tabs[state.tabs.indexOf(cur)] = t;
    } else {
      t = { kind: 'file' };
      state.tabs.push(t);
      t.id = `t${++tabSeq}`;
    }
  }
  t.path = rel;
  t.line = line || 0;
  t.lineEnd = lineEnd || line || 0;
  state.activeTab = t.id;
  showPane();
  t.image = isImagePath(rel);
  if (t.image) {
    t.loading = false;
    t.err = '';
    t.zoom = t.zoom || 1;
    renderPane();
    if (!rel.startsWith('/')) revealInTree(rel);
    resolveRef(rel).then((v) => { if (v && t.path === rel) { t.abs = v.abs; renderTabs(); } });
    return;
  }
  if (!quiet) { t.loading = true; t.err = ''; }
  renderPane();
  if (!rel.startsWith('/')) revealInTree(rel);
  const r = await api(`${filesBase()}/file?path=${encodeURIComponent(rel)}`);
  if (t.path !== rel) return;
  t.loading = false;
  t.err = '';
  t.content = '';
  if (!r.ok) t.err = (r.data && r.data.error) || 'Cannot read this file';
  else if (r.data.too_big) t.err = `This file is ${Math.round((r.data.size || 0) / 1024)} KB, too big to show here.`;
  else if (r.data.binary) t.err = 'This is a binary file.';
  else t.content = r.data.content || '';
  if (r.ok) t.abs = r.data.abs || '';
  if (activeTab() === t) { renderTabs(); renderFileView(t); }
}

function crumbsHtml(t) {
  // A file outside the workspace (another worktree): its absolute path, with
  // the home folder as ~.
  const outside = t.path.startsWith('/');
  const parts = (outside ? t.path.replace(/^\/Users\/[^/]+/, '~') : t.path).split('/').filter(Boolean);
  const head = [outside ? '' : files.root, ...parts.slice(0, -1)].filter(Boolean).map((p) => `<span class="fv-crumb">${esc(p)}</span><span class="fv-sep">${ICONS.chev}</span>`).join('');
  const last = parts[parts.length - 1];
  return head + `<span class="fv-crumb fv-cur"><span class="ft-ic">${fileGlyph(last)}</span>${esc(last)}</span>`;
}

const LINE_PX = 20;

function renderFileView(t) {
  const bar = el('fv-bar');
  const main = el('fv-main');
  if (!bar || !main) return;
  renderTree();
  if (!t.path) {
    bar.innerHTML = '';
    main.innerHTML = `<div class="fv-empty"><button class="btn" onclick="openNewTab()">Open File</button><div class="fv-hint">or pick one in the workspace tree</div></div>`;
    return;
  }
  if (t.image) {
    bar.innerHTML = `<div class="fv-crumbs">${crumbsHtml(t)}</div><div class="fv-actions">${imageZoomBar(t.zoom)}` +
      `<button class="icon-btn" onclick="imageMenu(this)" data-tip="More" aria-label="More">${ICONS.more}</button></div>`;
    main.innerHTML = imageViewHtml(rawUrl(t.path), t.zoom);
    return;
  }
  const note = t.note ? `<span class="fv-note">${esc(t.note)}</span>` : '';
  const actions = t.editing
    ? `<button class="btn btn-sm btn-accent" onclick="saveFile()">Save</button><button class="btn btn-sm" onclick="cancelEdit()">Cancel</button>`
    : `${note}` + (isMarkdownPath(t.path) && t.content != null && !t.err
      ? uiSeg([{ label: 'Preview', on: mdPreview(t), onclick: "setMdView('preview')" }, { label: 'Raw', on: !mdPreview(t), onclick: "setMdView('raw')" }])
      : '') +
      `<button class="icon-btn" onclick="fileMenu(this)" data-tip="More" aria-label="More">${ICONS.more}</button>` +
      `<button class="icon-btn" onclick="reloadFile()" data-tip="Reload" aria-label="Reload">${ICONS.refresh}</button>`;
  bar.innerHTML = `<div class="fv-crumbs">${crumbsHtml(t)}</div><div class="fv-actions">${actions}</div>`;
  if (t.loading) {
    main.innerHTML = `<div class="fv-empty">Loading…</div>`;
  } else if (t.err) {
    main.innerHTML = `<div class="fv-empty">${esc(t.err)}</div>`;
  } else if (t.editing) {
    main.innerHTML = `<textarea id="fv-edit" class="fv-edit" spellcheck="false"></textarea>`;
    const ta = el('fv-edit');
    ta.value = t.draft != null ? t.draft : t.content;
    ta.addEventListener('input', () => { t.draft = ta.value; });
    ta.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveFile(); }
      if (e.key === 'Tab') { e.preventDefault(); ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end'); t.draft = ta.value; }
    });
    ta.focus();
  } else {
    main.innerHTML = fileBodyHtml(t);
    if (t.line && !mdPreview(t)) main.scrollTop = Math.max(0, (t.line - 1) * LINE_PX - main.clientHeight / 3);
    if (t.find && t.find.q) applyFind(t, false);
  }
}

// Markdown opens as a preview; Raw shows the source with line numbers (and
// is what a link to a line opens).
function isMarkdownPath(p) {
  return /\.(md|markdown|mdx)$/i.test(String(p || ''));
}

function mdPreview(t) {
  if (!isMarkdownPath(t.path)) return false;
  if (t.mdView) return t.mdView === 'preview';
  return !t.line;
}

function setMdView(v) {
  const t = activeTab();
  if (!t || t.kind !== 'file') return;
  t.mdView = v;
  renderFileView(t);
}

function fileBodyHtml(t) {
  if (mdPreview(t)) return `<div class="md-preview msg-prose">${renderMarkdown(t.content || '')}</div>`;
  return codeHtml(t.content, t.path, t.line, t.lineEnd);
}

function reloadFile() {
  const t = activeTab();
  if (t && t.kind === 'file' && t.path) openFileTab(t.path, t.line, t.lineEnd, null, true);
}

function editFile() {
  const t = activeTab();
  t.editing = true; t.note = ''; t.draft = null;
  closeFind();
  renderFileView(t);
}

function cancelEdit() {
  const t = activeTab();
  t.editing = false; t.draft = null;
  renderFileView(t);
}

async function saveFile() {
  const t = activeTab();
  const ta = el('fv-edit');
  if (!t || !ta || !t.path) return;
  const content = ta.value;
  const r = await api(`${filesBase()}/file`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: t.path, content }),
  });
  if (!r.ok) { await uiAlert('Not saved', (r.data && r.data.error) || 'Save failed'); return; }
  t.content = content;
  t.editing = false;
  t.draft = null;
  t.note = 'Saved';
  renderFileView(t);
}

// The ⋮ menu of a file.
function fileMenu(btn) {
  const t = activeTab();
  if (!t) return;
  popMenu(btn, [
    { icon: ICONS.copy, label: 'Copy Content', go: () => clip(t.content || '') },
    { icon: ICONS.download, label: 'Download File', go: () => downloadText(t.path.split('/').pop(), t.content || '') },
    { icon: ICONS.copy, label: 'Copy Path', go: () => clip(t.abs || t.path) },
    { icon: ICONS.search, label: 'Search', go: () => openFind() },
  ]);
}

function popMenu(anchor, items) {
  document.querySelectorAll('.act-menu').forEach((m) => m.remove());
  const m = document.createElement('div');
  m.className = 'act-menu';
  m.innerHTML = items.map((it, i) => `<button class="act-item" data-i="${i}"><span class="ov-ic">${it.icon}</span><span>${esc(it.label)}</span></button>`).join('');
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect();
  m.style.top = `${r.bottom + 6}px`;
  m.style.left = `${Math.max(8, Math.min(window.innerWidth - m.offsetWidth - 8, r.right - m.offsetWidth))}px`;
  m.addEventListener('click', (e) => {
    const b = e.target.closest('.act-item');
    if (!b) return;
    m.remove();
    items[+b.dataset.i].go();
  });
  setTimeout(() => {
    const off = (e) => { if (!m.contains(e.target)) { m.remove(); document.removeEventListener('mousedown', off); } };
    document.addEventListener('mousedown', off);
  }, 0);
}

function downloadText(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
  a.download = name || 'file';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// Find in the open file: every match is marked; Enter / Shift+Enter walk them.
function openFind() {
  const t = activeTab();
  const box = el('fv-find');
  if (!t || !box || t.editing) return;
  t.find = t.find || { q: '', idx: 0 };
  box.hidden = false;
  box.innerHTML = `${ICONS.search}<input id="fv-find-in" class="fv-find-in" placeholder="Find in file" spellcheck="false"/>` +
    `<span id="fv-find-n" class="fv-find-n"></span>` +
    `<button class="icon-btn" onclick="findStep(-1)" aria-label="Previous match">${ICONS.up}</button>` +
    `<button class="icon-btn" onclick="findStep(1)" aria-label="Next match">${ICONS.down}</button>` +
    `<button class="icon-btn" onclick="closeFind()" aria-label="Close find">${ICONS.close}</button>`;
  const inp = el('fv-find-in');
  inp.value = t.find.q;
  inp.addEventListener('input', () => { t.find.q = inp.value; t.find.idx = 0; applyFind(t, true); });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); findStep(e.shiftKey ? -1 : 1); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFind(); }
  });
  inp.focus();
  inp.select();
  applyFind(t, true);
}

function closeFind() {
  const t = activeTab();
  const box = el('fv-find');
  if (box) box.hidden = true;
  if (t && t.find) { t.find.q = ''; if (t.kind === 'file' && !t.editing && el('fv-main') && t.content != null && !t.err && t.path) { const m = el('fv-main'); const st = m.scrollTop; m.innerHTML = fileBodyHtml(t); m.scrollTop = st; } }
}

function applyFind(t, scroll) {
  const main = el('fv-main');
  const pre = main && main.querySelector('.fv-text');
  if (!pre) return;
  const st = main.scrollTop;
  main.innerHTML = fileBodyHtml(t);
  main.scrollTop = st;
  const q = (t.find.q || '').toLowerCase();
  const n = el('fv-find-n');
  if (!q) { if (n) n.textContent = ''; return; }
  const text = main.querySelector('.fv-text');
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const s = node.nodeValue;
    const lo = s.toLowerCase();
    let i = lo.indexOf(q);
    if (i < 0) continue;
    const frag = document.createDocumentFragment();
    let last = 0;
    while (i >= 0) {
      frag.appendChild(document.createTextNode(s.slice(last, i)));
      const mk = document.createElement('mark');
      mk.className = 'fv-mark';
      mk.textContent = s.slice(i, i + q.length);
      frag.appendChild(mk);
      last = i + q.length;
      i = lo.indexOf(q, last);
    }
    frag.appendChild(document.createTextNode(s.slice(last)));
    node.parentNode.replaceChild(frag, node);
  }
  const marks = text.querySelectorAll('.fv-mark');
  if (n) n.textContent = marks.length ? `${Math.min(t.find.idx, marks.length - 1) + 1} of ${marks.length}` : 'No results';
  if (marks.length) {
    t.find.idx = Math.min(t.find.idx, marks.length - 1);
    const cur = marks[t.find.idx];
    cur.classList.add('cur');
    if (scroll) cur.scrollIntoView({ block: 'center', inline: 'nearest' });
  }
}

function findStep(d) {
  const t = activeTab();
  if (!t || !t.find) return;
  const marks = document.querySelectorAll('#fv-main .fv-mark');
  if (!marks.length) return;
  t.find.idx = (t.find.idx + d + marks.length) % marks.length;
  marks.forEach((m, i) => m.classList.toggle('cur', i === t.find.idx));
  marks[t.find.idx].scrollIntoView({ block: 'center', inline: 'nearest' });
  const n = el('fv-find-n');
  if (n) n.textContent = `${t.find.idx + 1} of ${marks.length}`;
}

// ── Files named in the chat ─────────────────────────────────────────────
// Inline code and tool cards that look like a path (`src/main.xo:12-20`)
// open the file in the pane, the range marked. Hover shows the full path.

const FILE_REF_RE = /^(?:~?\/|\.{1,2}\/)?(?:[\w@+.-]+\/)*[\w@+-][\w@+.-]*\.[A-Za-z][\w]{0,7}(?::(\d+)(?:[-–](\d+))?)?$/;

function looksLikeFileRef(s) {
  const t = String(s || '').trim();
  if (t.length < 3 || t.length > 300 || !FILE_REF_RE.test(t)) return false;
  return !/^\d/.test(t) && !/^(e\.g|i\.e|etc)\./i.test(t);
}

function splitFileRef(s) {
  const m = /^(.*?)(?::(\d+)(?:[-–](\d+))?)?$/.exec(String(s).trim());
  return { path: m[1], line: m[2] ? +m[2] : 0, lineEnd: m[3] ? +m[3] : 0 };
}

const refCache = new Map();

// One lookup at a time, each asked once: hovering over many links must not
// take every connection the browser keeps to the daemon.
let refChain = Promise.resolve();

function resolveRef(p) {
  const key = `${state.sid || ''}|${p}`;
  if (refCache.has(key)) return Promise.resolve(refCache.get(key));
  const url = `${filesBase()}/resolve?path=${encodeURIComponent(p)}`;
  const job = refChain.then(async () => {
    const r = await api(url);
    const v = r.ok ? r.data : null;
    refCache.set(key, v);
    return v;
  }).catch(() => null);
  refCache.set(key, job);
  job.then((v) => refCache.set(key, v));
  refChain = job;
  return job;
}

async function openFileRef(ref, node) {
  const { path: p, line, lineEnd } = splitFileRef(ref);
  const v = await resolveRef(p);
  if (!v) {
    // Not a file here (often code that only looks like a name, such as
    // target.arch): say so where the tap was, and stop styling it as a link.
    noteAt(node, `No file named ${p} in this workspace`);
    if (node) unlinkFileRef(node);
    return;
  }
  openFileTab(v.path, line, lineEnd, null);
}

// Turns a file link that names no file back into the text it came from.
function unlinkFileRef(node) {
  const ic = node.querySelector('.fl-ic');
  if (ic) ic.remove();
  node.classList.remove('file-link');
  node.classList.add('file-ref-missing');
  node.removeAttribute('data-fileref');
  node.removeAttribute('role');
  node.removeAttribute('tabindex');
}

// A short note that floats by an element (or mid-screen) and fades.
function noteAt(node, text) {
  const n = document.createElement('div');
  n.className = 'tap-note';
  n.textContent = text;
  document.body.appendChild(n);
  const r = node && node.getBoundingClientRect ? node.getBoundingClientRect() : null;
  const w = n.offsetWidth, h = n.offsetHeight;
  const x = r ? Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8) : (innerWidth - w) / 2;
  const y = r ? (r.top - h - 8 > 8 ? r.top - h - 8 : r.bottom + 8) : innerHeight / 2;
  n.style.left = `${x}px`; n.style.top = `${y}px`;
  requestAnimationFrame(() => n.classList.add('on'));
  setTimeout(() => { n.classList.remove('on'); setTimeout(() => n.remove(), 250); }, 2200);
}

document.addEventListener('click', (e) => {
  const im = e.target.closest && e.target.closest('[data-imgurl]');
  if (im && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    e.stopPropagation();
    openImageUrl(im.dataset.imgurl);
    return;
  }
  const r = e.target.closest && e.target.closest('[data-fileref]');
  if (!r) return;
  e.preventDefault();
  e.stopPropagation();
  openFileRef(r.dataset.fileref, r);
}, true);

document.addEventListener('mouseover', async (e) => {
  const r = e.target.closest && e.target.closest('[data-fileref]');
  if (!r || r.dataset.tip || r.dataset.checking) return;
  r.dataset.checking = '1';
  const v = await resolveRef(splitFileRef(r.dataset.fileref).path);
  // Only the tooltip changes: the link keeps its look until a click on one
  // that names no file of the workspace, which says so and unlinks it.
  r.dataset.tip = v ? v.abs : 'Not found in this workspace';
});

// A file named in a reply: its type's icon, then the name, in link color
// (no code box). `inner` is already escaped.
function fileLinkHtml(raw, inner) {
  const name = splitFileRef(raw).path.split('/').pop();
  return `<span class="file-ref file-link" data-fileref="${esc(raw)}" data-label="${esc(raw)}" role="link" tabindex="0"><span class="fl-ic">${fileGlyph(name)}</span>${inner}</span>`;
}

// A small highlighter: strings, comments, numbers, keywords; one line at a
// time, carrying an open block comment to the next line.
const HL_KEYWORDS = new Set('fn func function def let var const pub use uses import from export return if else elif for while loop in match case switch break continue struct enum type interface impl trait class extends new try catch finally throw raise async await yield defer go package module mod self this true false null nil None True False and or not with as is static public private protected void int bool string Str Int Bool'.split(' '));

function hlLang(p) {
  const name = p.split('/').pop().toLowerCase();
  const ext = name.includes('.') ? name.split('.').pop() : name;
  if (['json'].includes(ext)) return { line: null, block: false, json: true };
  if (['py', 'sh', 'bash', 'zsh', 'yml', 'yaml', 'toml', 'rb', 'makefile', 'dockerfile', 'conf', 'ini', 'env', 'gitignore'].includes(ext)) return { line: '#', block: false };
  if (['css'].includes(ext)) return { line: null, block: true };
  if (['md', 'markdown', 'mdx'].includes(ext)) return { md: true };
  if (['txt'].includes(ext)) return { plain: true };
  return { line: '//', block: true };
}

// Markdown source: headings, fences, `code`, **bold**, list markers, links.
function hlMdLine(s, st) {
  if (/^\s*(```|~~~)/.test(s)) { st.fence = !st.fence; return `<span class="md-fence">${esc(s)}</span>`; }
  if (st.fence) return `<span class="md-code">${esc(s)}</span>`;
  if (/^#{1,6}\s/.test(s)) return `<span class="md-h">${esc(s)}</span>`;
  let h = esc(s);
  h = h.replace(/`[^`]+`/g, (m) => `<span class="md-code">${m}</span>`);
  h = h.replace(/\*\*[^*]+\*\*/g, (m) => `<span class="md-b">${m}</span>`);
  h = h.replace(/\[[^\]]+\]\([^)]+\)/g, (m) => `<span class="md-link">${m}</span>`);
  h = h.replace(/^(\s*)([-*+]|\d+\.)(\s)/, '$1<span class="md-li">$2</span>$3');
  h = h.replace(/^(\s*)(&gt;)/, '$1<span class="md-li">$2</span>');
  return h;
}

function hlLine(s, lang, st) {
  if (lang.plain) return esc(s);
  if (lang.md) return hlMdLine(s, st);
  let out = '';
  let i = 0;
  const n = s.length;
  const span = (cls, t) => `<span class="hl-${cls}">${esc(t)}</span>`;
  while (i < n) {
    if (st.block) {
      const e = s.indexOf('*/', i);
      if (e < 0) { out += span('com', s.slice(i)); return out; }
      out += span('com', s.slice(i, e + 2)); i = e + 2; st.block = false; continue;
    }
    const c = s[i];
    if (lang.block && c === '/' && s[i + 1] === '*') { st.block = true; continue; }
    if (lang.line && s.startsWith(lang.line, i) && (lang.line !== '#' || i === 0 || /\s/.test(s[i - 1]))) { out += span('com', s.slice(i)); return out; }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < n && s[j] !== c) j += s[j] === '\\' ? 2 : 1;
      const str = s.slice(i, Math.min(j + 1, n));
      const isKey = lang.json && /^\s*:/.test(s.slice(j + 1));
      out += span(isKey ? 'key' : 'str', str); i = j + 1; continue;
    }
    if (/[0-9]/.test(c) && (i === 0 || !/[\w$]/.test(s[i - 1]))) {
      const m = /^(0x[0-9a-fA-F_]+|[0-9][0-9_]*(\.[0-9_]+)?([eE][+-]?[0-9]+)?)/.exec(s.slice(i));
      out += span('num', m[0]); i += m[0].length; continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const m = /^[A-Za-z_$][\w$]*/.exec(s.slice(i));
      out += HL_KEYWORDS.has(m[0]) ? span('kw', m[0]) : esc(m[0]); i += m[0].length; continue;
    }
    out += esc(c); i++;
  }
  return out;
}

function codeHtml(text, p, line, lineEnd) {
  const lang = hlLang(p);
  const st = { block: false };
  const lines = String(text).split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const nums = lines.map((_, i) => i + 1).join('\n');
  const code = lines.map((l) => hlLine(l, lang, st)).join('\n');
  const range = line > 0 ? `<div class="fv-range" style="top:${10 + (line - 1) * LINE_PX}px;height:${(Math.max(lineEnd || line, line) - line + 1) * LINE_PX}px"></div>` : '';
  return `<div class="fv-code">${range}<pre class="fv-nums" aria-hidden="true">${nums}</pre><pre class="fv-text">${code}</pre></div>`;
}

// ── Comment and quote ───────────────────────────────────────────────────
// Select text in a file, a task's output or a reply: a small bar offers
// Comment (C) and Quote (⌘I). Both wait above the composer and go with the
// next message; comments can be edited or deleted, quotes deleted.

const ctx = { comments: [], quotes: [], seq: 0 };
let selInfo = null;

function selectionSource() {
  const s = window.getSelection();
  if (!s || s.isCollapsed || !s.rangeCount) return null;
  const text = s.toString();
  if (!text.trim()) return null;
  const r = s.getRangeAt(0);
  const node = r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement;
  const t = activeTab();
  const pre = node.closest && node.closest('#fv-main .fv-text, #task-main .fv-text');
  if (pre && t) {
    const before = document.createRange();
    before.setStart(pre, 0);
    before.setEnd(r.startContainer, r.startOffset);
    const line = before.toString().split('\n').length;
    const lineEnd = line + (text.replace(/\n$/, '').split('\n').length - 1);
    if (t.kind === 'file') return { kind: 'file', label: t.path.split('/').pop(), path: t.path, line, lineEnd, text, rect: r.getBoundingClientRect() };
    const k = findTask(t.tid);
    return { kind: 'task', label: k ? taskTitle(k) : 'Background task', path: '', tid: t.tid, line, lineEnd, text, rect: r.getBoundingClientRect() };
  }
  if (node.closest && node.closest('.msg-assistant')) return { kind: 'reply', label: 'Reply', path: '', line: 0, lineEnd: 0, text, rect: r.getBoundingClientRect() };
  return null;
}

function hideSelBar() {
  const b = el('sel-bar');
  if (b) b.remove();
}

function showSelBar(info) {
  hideSelBar();
  selInfo = info;
  const b = document.createElement('div');
  b.id = 'sel-bar';
  b.className = 'sel-bar';
  b.innerHTML = `<button class="sel-btn" onmousedown="event.preventDefault()" onclick="startComment()">Comment <kbd>C</kbd></button>` +
    `<button class="sel-btn" onmousedown="event.preventDefault()" onclick="addQuote()">Quote <kbd>⌘I</kbd></button>`;
  document.body.appendChild(b);
  const r = info.rect;
  b.style.top = `${Math.min(window.innerHeight - 50, r.bottom + 8)}px`;
  b.style.left = `${Math.max(8, Math.min(window.innerWidth - b.offsetWidth - 8, r.left + r.width / 2 - b.offsetWidth / 2))}px`;
}

document.addEventListener('mouseup', (e) => {
  if (e.target.closest && e.target.closest('#sel-bar, .cm-pop')) return;
  setTimeout(() => {
    const info = selectionSource();
    if (info) showSelBar(info); else hideSelBar();
  }, 0);
});

document.addEventListener('keydown', (e) => {
  if (!el('sel-bar') || !selInfo) return;
  const typing = document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
  if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'c') { e.preventDefault(); startComment(); }
  else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') { e.preventDefault(); addQuote(); }
  else if (e.key === 'Escape') hideSelBar();
});

function srcRef(x) {
  if (!x.line) return x.label;
  return `${x.path || x.label}:${x.line}${x.lineEnd > x.line ? `-${x.lineEnd}` : ''}`;
}

function lineTag(x) {
  return x.line ? `L${x.line}${x.lineEnd > x.line ? `-${x.lineEnd}` : ''}` : '';
}

function addQuote() {
  const info = selInfo;
  hideSelBar();
  if (!info) return;
  ctx.quotes.push({ ...info, id: ++ctx.seq, rect: null });
  window.getSelection().removeAllRanges();
  renderCtxBar();
  el('prompt-input').focus();
}

// The comment box: a new comment (from the selection) or an edit (by id).
function startComment(editId) {
  const ed = editId ? ctx.comments.find((c) => c.id === editId) : null;
  const info = ed || selInfo;
  hideSelBar();
  if (!info) return;
  document.querySelectorAll('.cm-pop').forEach((p) => p.remove());
  const pop = document.createElement('div');
  pop.className = 'cm-pop';
  pop.innerHTML = `<textarea class="cm-in" rows="2" placeholder="Add a comment"></textarea>` +
    `<div class="cm-foot">${ed ? '<button class="cm-link cm-del">Delete</button>' : ''}<span style="flex:1"></span>` +
    `<button class="cm-link cm-cancel">Cancel</button><button class="btn btn-accent cm-save">${ed ? 'Save Comment' : 'Add Comment'}</button></div>`;
  document.body.appendChild(pop);
  const r = ed ? el('ctx-bar').getBoundingClientRect() : info.rect;
  const top = ed ? r.top - pop.offsetHeight - 8 : Math.min(window.innerHeight - pop.offsetHeight - 8, r.bottom + 8);
  pop.style.top = `${Math.max(8, top)}px`;
  pop.style.left = `${Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.left))}px`;
  const ta = pop.querySelector('.cm-in');
  ta.value = ed ? ed.comment : '';
  ta.focus();
  const close = () => pop.remove();
  const save = () => {
    const v = ta.value.trim();
    if (!v) { ta.focus(); return; }
    if (ed) ed.comment = v;
    else ctx.comments.push({ ...info, id: ++ctx.seq, rect: null, comment: v });
    window.getSelection().removeAllRanges();
    close();
    renderCtxBar();
  };
  pop.querySelector('.cm-save').onclick = save;
  pop.querySelector('.cm-cancel').onclick = close;
  if (ed) pop.querySelector('.cm-del').onclick = () => { deleteComment(ed.id); close(); };
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  });
}

function deleteComment(id) {
  ctx.comments = ctx.comments.filter((c) => c.id !== id);
  renderCtxBar();
}

function deleteQuote(id, ev) {
  if (ev) ev.stopPropagation();
  ctx.quotes = ctx.quotes.filter((q) => q.id !== id);
  renderCtxBar();
}

function openCtxSource(x) {
  if (x.kind === 'file' && x.path) openFileTab(x.path, x.line, x.lineEnd);
  else if (x.kind === 'task' && x.tid) showTask(x.tid);
}

function renderCtxBar() {
  const bar = el('ctx-bar');
  if (!bar) return;
  const nc = ctx.comments.length;
  bar.hidden = !nc && !ctx.quotes.length;
  let h = '';
  if (nc) {
    const groups = new Map();
    for (const c of ctx.comments) {
      const k = c.path || c.label;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(c);
    }
    let card = '';
    for (const [, cs] of groups) {
      card += `<div class="cc-file"><span class="ft-ic">${cs[0].kind === 'file' ? fileGlyph(cs[0].label) : ICONS.term}</span><span class="cc-name">${esc(cs[0].label)}</span><span class="ov-count">${cs.length}</span></div>` +
        cs.map((c) => `<div class="cc-item" onclick="openCtxSource(ctx.comments.find((x) => x.id === ${c.id}))">` +
          `<div class="cc-top"><span class="cc-line">${esc(lineTag(c))}</span><span class="cc-acts">` +
          `<button class="ua-btn" data-tip="Edit comment" onclick="event.stopPropagation();startComment(${c.id})" aria-label="Edit comment">${svg(14, '<path d="M12.5 4.5l3 3L8 15H5v-3z"/>')}</button>` +
          `<button class="ua-btn" data-tip="Delete comment" onclick="event.stopPropagation();deleteComment(${c.id})" aria-label="Delete comment">${svg(14, '<path d="M4.5 6h11M8 6V4.5h4V6M6 6l.75 10h6.5L14 6"/>')}</button></span></div>` +
          `<div class="cc-text">${esc(c.comment)}</div></div>`).join('');
    }
    h += `<div class="ctx-comments"><span class="ctx-count">${svg(15, '<path d="M3.75 4.75h12.5v8.5h-7.5l-3.5 3v-3h-1.5z"/>')} ${nc} Comment${nc === 1 ? '' : 's'}</span><div class="cc-card">${card}</div></div>`;
  }
  if (ctx.quotes.length) {
    h += `<div class="ctx-quotes">` + ctx.quotes.map((q) =>
      `<span class="ctx-quote" onclick="openCtxSource(ctx.quotes.find((x) => x.id === ${q.id}))" data-tip="${esc(singleLine(q.text, 160))}">` +
      `<span class="ft-ic">${q.kind === 'file' ? fileGlyph(q.label) : q.kind === 'task' ? ICONS.term : svg(14, '<path d="M3.75 4.75h12.5v8.5h-7.5l-3.5 3v-3h-1.5z"/>')}</span>` +
      `<span class="cq-name">${esc(q.label)}</span><span class="cq-text">"${esc(singleLine(q.text, 28))}"</span>` +
      `<button class="ptab-x" style="opacity:1" onclick="deleteQuote(${q.id}, event)" aria-label="Remove quote">${ICONS.close}</button></span>`).join('') + `</div>`;
  }
  bar.innerHTML = h;
}

// What the comments and quotes add to the message (then cleared).
function takeCtxText() {
  const parts = [];
  if (ctx.quotes.length) {
    parts.push(ctx.quotes.map((q) => `Quoted from ${srcRef(q)}:\n${q.text.replace(/\n$/, '').split('\n').map((l) => `> ${l}`).join('\n')}`).join('\n\n'));
  }
  if (ctx.comments.length) {
    parts.push('Comments:\n' + ctx.comments.map((c) => `- ${srcRef(c)}, on \`${singleLine(c.text, 120)}\`: ${c.comment}`).join('\n'));
  }
  ctx.comments = [];
  ctx.quotes = [];
  renderCtxBar();
  return parts.join('\n\n');
}

// ── Images ──────────────────────────────────────────────────────────────
// Attached images show as thumbnails above the user's message; a click opens
// them full size (zoom, copy, download). Image files and image links the
// agent names open in the pane.

const IMG_RE = /\.(png|jpe?g|gif|webp|svg|bmp|ico)(\?.*)?$/i;

function isImagePath(p) {
  return IMG_RE.test(String(p || '').split('#')[0]);
}

function UserImages({ item }) {
  if (!item.imgs || !item.imgs.length) return null;
  return html`<div class="user-imgs">${item.imgs.map((src, i) => html`<button key=${i} class="user-img" onClick=${() => openLightbox(item.imgs, i)} aria-label=${`Image ${i + 1}`}><img src=${src} alt="" loading="lazy" /></button>`)}</div>`;
}

// After a session's history loads: the images of each user turn.
async function loadTurnImages(sid) {
  const r = await api(`/sessions/${encodeURIComponent(sid)}/images`);
  if (state.sid !== sid || !r.ok || !r.data || !r.data.turns) return;
  const turns = r.data.turns;
  chatSig.value = chatSig.value.map((i) => {
    if (i.type !== 'user' || !i.bar || !i.bar.turn || i.imgs) return i;
    const n = turns[String(i.bar.turn)] || 0;
    if (!n) return i;
    const imgs = [];
    for (let k = 0; k < n; k++) imgs.push(`/sessions/${encodeURIComponent(sid)}/images/${i.bar.turn}/${k}`);
    return { ...i, imgs, text: stripImageTags(i.text) };
  });
}

function stripImageTags(s) {
  return String(s || '').replace(/\[Image #\d+\]\s*/g, '').trim();
}

// The lightbox.
const lb = { srcs: [], i: 0, zoom: 1 };

function openLightbox(srcs, i) {
  lb.srcs = srcs;
  lb.i = i || 0;
  lb.zoom = 1;
  let box = el('lightbox');
  if (!box) {
    box = document.createElement('div');
    box.id = 'lightbox';
    box.className = 'lightbox';
    box.innerHTML =
      `<div class="lb-top"><button class="lb-btn" onclick="lbCopy(this)" data-tip="Copy image" aria-label="Copy image">${ICONS.copy}</button>` +
      `<button class="lb-btn" onclick="lbDownload()" data-tip="Download" aria-label="Download">${ICONS.download}</button>` +
      `<button class="lb-btn" onclick="closeLightbox()" data-tip="Close (Esc)" aria-label="Close">${svg(18, '<path d="M5 5l10 10M15 5L5 15"/>')}</button></div>` +
      `<button class="lb-nav lb-prev" onclick="lbStep(-1)" aria-label="Previous image">${svg(22, '<path d="M12.5 4.5L7 10l5.5 5.5"/>')}</button>` +
      `<div class="lb-stage" onclick="if(event.target===this)closeLightbox()"><img id="lb-img" alt=""/></div>` +
      `<button class="lb-nav lb-next" onclick="lbStep(1)" aria-label="Next image">${svg(22, '<path d="M7.5 4.5L13 10l-5.5 5.5"/>')}</button>` +
      `<div class="lb-zoom"><button class="lb-btn" onclick="lbZoom(-1)" aria-label="Zoom out">${svg(18, '<path d="M5 10h10"/>')}</button>` +
      `<button id="lb-pct" class="lb-pct" onclick="lbZoom(0)" data-tip="Reset zoom">100%</button>` +
      `<button class="lb-btn" onclick="lbZoom(1)" aria-label="Zoom in">${svg(18, '<path d="M10 5v10M5 10h10"/>')}</button></div>`;
    document.body.appendChild(box);
    box.querySelector('.lb-stage').addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      lbZoom(e.deltaY < 0 ? 1 : -1);
    }, { passive: false });
  }
  box.classList.add('open');
  lbShow();
}

function lbShow() {
  const img = el('lb-img');
  img.src = lb.srcs[lb.i];
  img.style.transform = `scale(${lb.zoom})`;
  el('lb-pct').textContent = `${Math.round(lb.zoom * 100)}%`;
  const multi = lb.srcs.length > 1;
  document.querySelectorAll('.lb-nav').forEach((b) => { b.hidden = !multi; });
}

const LB_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

function lbZoom(d) {
  if (d === 0) lb.zoom = 1;
  else {
    const i = LB_STEPS.findIndex((z) => z >= lb.zoom - 0.001);
    const j = Math.max(0, Math.min(LB_STEPS.length - 1, (i < 0 ? LB_STEPS.length - 1 : i) + d));
    lb.zoom = LB_STEPS[j];
  }
  lbShow();
}

function lbStep(d) {
  if (lb.srcs.length < 2) return;
  lb.i = (lb.i + d + lb.srcs.length) % lb.srcs.length;
  lb.zoom = 1;
  lbShow();
}

function closeLightbox() {
  const box = el('lightbox');
  if (box) box.classList.remove('open');
}

async function imageBlob(src) {
  const r = await fetch(src, { credentials: 'same-origin' });
  return r.blob();
}

async function lbCopy(btn) {
  try {
    let b = await imageBlob(lb.srcs[lb.i]);
    if (b.type !== 'image/png') b = await toPng(b);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': b })]);
    if (btn) { btn.setAttribute('data-tip', 'Copied'); setTimeout(() => btn.setAttribute('data-tip', 'Copy image'), 1200); }
  } catch (_) {
    if (btn) btn.setAttribute('data-tip', 'Copy failed');
  }
}

// Clipboards take PNG: other formats are drawn on a canvas first.
function toPng(blob) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('png'))), 'image/png');
      URL.revokeObjectURL(img.src);
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(blob);
  });
}

async function lbDownload() {
  downloadUrl(lb.srcs[lb.i]);
}

async function downloadUrl(src, name) {
  const b = await imageBlob(src);
  const ext = (b.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(b);
  a.download = name || `image.${ext}`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

document.addEventListener('keydown', (e) => {
  const box = el('lightbox');
  if (!box || !box.classList.contains('open')) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeLightbox(); }
  else if (e.key === 'ArrowLeft') lbStep(-1);
  else if (e.key === 'ArrowRight') lbStep(1);
  else if (e.key === '+' || e.key === '=') lbZoom(1);
  else if (e.key === '-') lbZoom(-1);
  else if (e.key === '0') lbZoom(0);
}, true);

// Image links in replies (http or a path): open in the pane.
function openImageUrl(url) {
  const name = decodeURIComponent(url.split('?')[0].split('/').pop() || 'image');
  const have = state.tabs.find((t) => t.kind === 'image' && t.src === url);
  if (have) { selectTab(have.id); return; }
  addTab({ kind: 'image', src: url, title: name, zoom: 1 });
}

function imageViewHtml(src, zoom) {
  return `<div class="iv" ondblclick="openLightbox([this.querySelector('img').src], 0)"><img src="${esc(src)}" alt="" style="transform:scale(${zoom || 1})" onerror="this.parentElement.innerHTML='<div class=&quot;fv-empty&quot;>This image could not be loaded.</div>'"/></div>`;
}

function imageZoomBar(z) {
  return `<button class="icon-btn" onclick="paneZoom(-1)" aria-label="Zoom out">${svg(16, '<path d="M5 10h10"/>')}</button>` +
    `<button class="btn btn-sm iv-pct" onclick="paneZoom(0)" data-tip="Reset zoom">${Math.round((z || 1) * 100)}%</button>` +
    `<button class="icon-btn" onclick="paneZoom(1)" aria-label="Zoom in">${svg(16, '<path d="M10 5v10M5 10h10"/>')}</button>`;
}

function paneZoom(d) {
  const t = activeTab();
  if (!t) return;
  if (d === 0) t.zoom = 1;
  else {
    const i = LB_STEPS.findIndex((z) => z >= (t.zoom || 1) - 0.001);
    t.zoom = LB_STEPS[Math.max(0, Math.min(LB_STEPS.length - 1, i + d))];
  }
  const img = document.querySelector('.iv img');
  if (img) img.style.transform = `scale(${t.zoom})`;
  const p = document.querySelector('.iv-pct');
  if (p) p.textContent = `${Math.round(t.zoom * 100)}%`;
}

function imageMenu(btn) {
  const t = activeTab();
  if (!t) return;
  const src = t.kind === 'image' ? t.src : rawUrl(t.path);
  popMenu(btn, [
    { icon: ICONS.copy, label: 'Copy Image', go: () => { lb.srcs = [src]; lb.i = 0; lbCopy(); } },
    { icon: ICONS.download, label: 'Download File', go: () => downloadUrl(src, (t.path || t.title || '').split('/').pop()) },
    { icon: ICONS.copy, label: t.kind === 'image' ? 'Copy URL' : 'Copy Path', go: () => clip(t.kind === 'image' ? new URL(src, location.href).href : (t.abs || t.path)) },
    { icon: svg(15, '<path d="M3.5 7.5v-4h4M12.5 3.5h4v4M16.5 12.5v4h-4M7.5 16.5h-4v-4"/>'), label: 'Open Full Size', go: () => openLightbox([src], 0) },
  ]);
}

function rawUrl(p) {
  return `${filesBase()}/raw?path=${encodeURIComponent(p)}`;
}

// The page title: project / session.
function updateDocTitle() {
  const brand = (state.manifest && state.manifest.theme && state.manifest.theme.brand_title) || 'Hxo';
  const cur = state.sid ? sessionsSig.value.find((s) => s.id === state.sid) : null;
  const sess = cur ? (cur.name || cur.id) : (state.sid || '');
  const proj = cur && cur.project_id ? projectById(cur.project_id) : null;
  const parts = [proj && proj.name, sess].filter(Boolean);
  // The home page: "Hxo | AI Harness"; a conversation: "project / session · Hxo".
  document.title = parts.length ? `${parts.join(' / ')} · ${brand}` : `${brand} | AI Harness`;
  // The top bar too: "project / session", the project dimmed.
  const pill = el('sess-pill');
  if (pill) {
    let pre = pill.querySelector('.sess-proj');
    const name = proj && pill.textContent.trim() ? proj.name : '';
    if (!name) { if (pre) pre.remove(); }
    else {
      if (!pre) { pre = document.createElement('span'); pre.className = 'sess-proj'; pill.prepend(pre); }
      pre.innerHTML = `${esc(name)}<span class="sess-sep">/</span>`;
    }
  }
}

function fmtAge(ms) {
  if (!ms) return '';
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`;
  return `${Math.floor(s / 604800)}w`;
}

// Sessions sidebar: a Preact component fed by signals (vendor.js bundles
// Preact, htm and signals; no build step).
const { html, render: renderUI, signal, useState, useEffect } = HxoUI;
const CHEV_DOWN = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>`;

// ---- Composer model picker (model, effort, usage) --------------------------
const modelSig = signal(document.body.dataset.model || '');
const effortSig = signal('');
const modelsSig = signal([]);
const providerSig = signal('');
// [{provider, model}] from /health, grouped by provider in the picker.
const choicesSig = signal([]);
const usageSig = signal({ input: 0, output: 0, tools: 0, plugins: 0 });

function setServerModel(model, effort) {
  if (model) state.serverModel = model;
  if (effort) state.serverEffort = effort;
  syncComposerOpts();
}

// The composer shows the open session's model, effort and mode, or the
// new chat's draft ones (server defaults until changed).
function syncComposerOpts() {
  let m, e, md, p;
  if (!state.sid) {
    p = state.draftModel ? state.draftProvider || '' : state.serverProvider || '';
    m = state.draftModel || state.serverModel;
    e = state.draftEffort || state.serverEffort;
    md = state.draftMode || state.serverMode || 'edit';
  } else {
    const sm = state.sessMeta || {};
    p = sm.model ? sm.provider || '' : state.serverProvider || '';
    m = sm.model || state.serverModel;
    e = sm.effort || state.serverEffort;
    md = sm.mode || 'edit';
  }
  modelSig.value = m || '';
  providerSig.value = p || '';
  effortSig.value = e || '';
  setModeBadge(md);
}

async function pickModel(model, effort, provider) {
  if (!state.sid) {
    if (model) { state.draftModel = model; state.draftProvider = provider || ''; }
    if (effort) state.draftEffort = effort;
    state.draftTouched = true;
    syncComposerOpts();
    return true;
  }
  // A long conversation asks first (model_switch.xo): switch, compact then switch, or cancel.
  if (model) {
    const to = provider ? `${provider} ${model}` : model;
    const chk = await api(`/sessions/${encodeURIComponent(state.sid)}/model-switch-check?to=${encodeURIComponent(to)}`);
    if (chk.ok && chk.data && chk.data.ask) {
      const pick = await uiDialog({
        title: chk.data.title,
        message: (chk.data.lines || []).join('\n'),
        okLabel: 'Switch',
        extraLabel: 'Compact, then switch',
      });
      if (!pick) return false;
      if (pick === 'extra') {
        chatNote('Compacting before the switch...');
        const cr = await api(`/sessions/${encodeURIComponent(state.sid)}/compact`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ instructions: '' }),
        });
        if (!cr.ok) { chatNote(`✕ Not switched: the compaction failed: ${(cr.data && cr.data.error) || ''}`); return false; }
        chatNote(`✓ Compacted context: ${cr.data.before_tokens}t → ${cr.data.after_tokens}t`);
      }
    }
  }
  const body = { session_id: state.sid };
  if (model) body.model = model;
  if (model && provider) body.provider = provider;
  if (effort) body.effort = effort;
  const r = await api('/model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (r.ok && r.data) {
    state.sessMeta = { ...(state.sessMeta || {}), model: r.data.model, effort: r.data.effort, provider: r.data.provider };
    syncComposerOpts();
    return true;
  }
  chatNote(`✕ ${(r.data && r.data.error) || 'Model switch failed'}`);
  return false;
}

function readModelKeyList(storageKey) {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey) || '[]');
    return Array.isArray(raw) ? raw.filter((x) => typeof x === 'string' && x) : [];
  } catch (_) {
    return [];
  }
}

function writeModelKeyList(storageKey, xs) {
  try { localStorage.setItem(storageKey, JSON.stringify(xs)); } catch (_) {}
}

function modelChoiceKey(prov, model) {
  return `${prov || ''}|${model || ''}`;
}

const EFFORT_SUFFIX_RE = /^(.+)-(low|medium|high|xhigh)$/i;
const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh'];

function parseEffortVariant(model) {
  const m = String(model || '').match(EFFORT_SUFFIX_RE);
  if (!m) return null;
  return { base: m[1], effort: m[2].toLowerCase() };
}

function formatEffortLabel(e) {
  const v = String(e || '').toLowerCase();
  if (!v) return '';
  if (v === 'xhigh') return 'XHigh';
  return v[0].toUpperCase() + v.slice(1);
}

// Collapse sibling effort-suffixed models within each provider (e.g.
// gemini-4-neon-{low,medium,high,xhigh} -> one "gemini-4-neon" family)
// whenever a provider exposes 2+ effort levels for the same base model.
function buildModelFamilies(allChoices) {
  const rawGroups = [];
  const byProv = {};
  for (const c of allChoices) {
    const k = c.provider || '';
    if (!byProv[k]) { byProv[k] = { provider: k, models: [] }; rawGroups.push(byProv[k]); }
    if (!byProv[k].models.includes(c.model)) byProv[k].models.push(c.model);
  }
  const groups = [];
  const entryByKey = {};
  const variantToEntry = {};
  for (const rg of rawGroups) {
    const prov = rg.provider;
    const baseCounts = {};
    for (const m of rg.models) {
      const p = parseEffortVariant(m);
      if (p) baseCounts[p.base] = (baseCounts[p.base] || 0) + 1;
    }
    const entries = [];
    const familyByBase = {};
    for (const m of rg.models) {
      const p = parseEffortVariant(m);
      if (p && baseCounts[p.base] >= 2) {
        let fam = familyByBase[p.base];
        if (!fam) {
          fam = { provider: prov, base: p.base, model: p.base, variants: {}, levels: [] };
          familyByBase[p.base] = fam;
          entries.push(fam);
        }
        fam.variants[p.effort] = m;
      } else {
        entries.push({ provider: prov, base: m, model: m, variants: null, levels: null });
      }
    }
    for (const ent of entries) {
      if (ent.variants) {
        ent.levels = EFFORT_ORDER.filter((lv) => !!ent.variants[lv]);
        for (const lv of ent.levels) {
          variantToEntry[modelChoiceKey(prov, ent.variants[lv])] = { entry: ent, effort: lv };
        }
      } else {
        variantToEntry[modelChoiceKey(prov, ent.model)] = { entry: ent, effort: '' };
      }
      entryByKey[modelChoiceKey(prov, ent.base)] = ent;
    }
    groups.push({ provider: prov, entries });
  }
  return { groups, entryByKey, variantToEntry };
}

function pickVariantForEffort(ent, wantEff) {
  if (!ent.variants) return { model: ent.model, effort: wantEff || '' };
  const pref = [wantEff, 'medium', 'high', 'low', 'xhigh'].filter(Boolean);
  for (const lv of pref) {
    if (ent.variants[lv]) return { model: ent.variants[lv], effort: lv };
  }
  const lv = ent.levels[0];
  return { model: ent.variants[lv], effort: lv };
}

function backendEffortFor(lv) {
  if (lv === 'xhigh') return 'high';
  if (lv === 'low' || lv === 'medium' || lv === 'high') return lv;
  return '';
}

function ModelPicker() {
  const [open, setOpen] = useState(false);
  const [usage, setUsage] = useState(false);
  const [query, setQuery] = useState('');
  const [provFilter, setProvFilter] = useState('all');
  const [hiIdx, setHiIdx] = useState(0);
  const [pinned, setPinned] = useState(() => readModelKeyList('hxo_pinned_models'));
  const [recent, setRecent] = useState(() => readModelKeyList('hxo_recent_models'));
  const ref = HxoUI.useRef(null);
  const searchRef = HxoUI.useRef(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setProvFilter('all');
    setHiIdx(0);
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) { setOpen(false); setUsage(false); } };
    const onKey = (e) => { if (e.key === 'Escape') { setOpen(false); setUsage(false); } };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    // Auto-focus search on desktop pointers; avoid popping the soft keyboard on touch devices.
    const isCoarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    if (!isCoarse) {
      setTimeout(() => { if (searchRef.current) searchRef.current.focus(); }, 0);
    }
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const cur = modelSig.value;
  const eff = effortSig.value;
  const curProv = providerSig.value;
  // Group choices by provider and collapse sibling effort-suffixed models.
  const choices = choicesSig.value.length ? choicesSig.value : modelsSig.value.map((m) => ({ provider: '', model: m }));
  const all = choices.some((c) => c.model === cur) || !cur ? choices : [{ provider: curProv, model: cur }, ...choices];
  const { groups, entryByKey, variantToEntry } = buildModelFamilies(all);
  const totalModels = groups.reduce((n, g) => n + g.entries.length, 0);

  // Resolve the currently active model to its collapsed family (if any).
  let activeHit = variantToEntry[modelChoiceKey(curProv, cur)];
  if (!activeHit) {
    for (const g of groups) {
      const h = variantToEntry[modelChoiceKey(g.provider, cur)];
      if (h) { activeHit = h; break; }
    }
  }
  const activeEntry = activeHit ? activeHit.entry : null;
  const curParsed = parseEffortVariant(cur);
  const displayCur = activeEntry ? activeEntry.base : (curParsed ? curParsed.base : cur);
  const activeEffort = (activeHit && activeHit.effort) || (curParsed ? curParsed.effort : '') || eff;
  const effOptions = (activeEntry && activeEntry.levels) ? activeEntry.levels : ['low', 'medium', 'high'];

  const resolveKeyToEntry = (k) => {
    if (entryByKey[k]) return entryByKey[k];
    if (variantToEntry[k]) return variantToEntry[k].entry;
    return null;
  };

  const isPinnedEntry = (ent) => {
    const baseKey = modelChoiceKey(ent.provider, ent.base);
    if (pinned.includes(baseKey)) return true;
    if (ent.variants) {
      return ent.levels.some((lv) => pinned.includes(modelChoiceKey(ent.provider, ent.variants[lv])));
    }
    return false;
  };

  const togglePin = (ent, e) => {
    if (e) { e.stopPropagation(); e.preventDefault(); }
    const baseKey = modelChoiceKey(ent.provider, ent.base);
    const variantKeys = ent.variants ? ent.levels.map((lv) => modelChoiceKey(ent.provider, ent.variants[lv])) : [];
    const wasPinned = isPinnedEntry(ent);
    const cleaned = pinned.filter((x) => x !== baseKey && !variantKeys.includes(x));
    const next = wasPinned ? cleaned : [baseKey, ...cleaned];
    setPinned(next);
    writeModelKeyList('hxo_pinned_models', next);
  };

  const selectEntry = (ent) => {
    const chosen = pickVariantForEffort(ent, activeEffort);
    const baseKey = modelChoiceKey(ent.provider, ent.base);
    const nextRecent = [baseKey, ...recent.filter((x) => x !== baseKey)].slice(0, 5);
    setRecent(nextRecent);
    writeModelKeyList('hxo_recent_models', nextRecent);
    pickModel(chosen.model, backendEffortFor(chosen.effort), ent.provider);
    setOpen(false);
    setUsage(false);
  };

  const selectEffort = (lv) => {
    if (activeEntry && activeEntry.variants && activeEntry.variants[lv]) {
      pickModel(activeEntry.variants[lv], backendEffortFor(lv), activeEntry.provider);
      return;
    }
    pickModel('', backendEffortFor(lv));
  };

  // Build visible sections: Pinned + Recent (when unfiltered), then filtered provider groups.
  const qTerms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matchesQuery = (ent) => {
    if (!qTerms.length) return true;
    const extra = ent.variants ? Object.values(ent.variants).join(' ') : '';
    const hay = `${ent.provider || ''} ${ent.base || ''} ${extra}`.toLowerCase();
    return qTerms.every((t) => hay.includes(t));
  };

  const sections = [];
  if (!qTerms.length && provFilter === 'all') {
    const pinnedSeen = new Set();
    const pinnedItems = [];
    for (const k of pinned) {
      const ent = resolveKeyToEntry(k);
      if (!ent) continue;
      const bk = modelChoiceKey(ent.provider, ent.base);
      if (pinnedSeen.has(bk)) continue;
      pinnedSeen.add(bk);
      pinnedItems.push(ent);
    }
    if (pinnedItems.length) {
      sections.push({ key: '__pinned__', label: 'Pinned', items: pinnedItems, showProvTag: groups.length > 1 });
    }
    const recentSeen = new Set(pinnedSeen);
    const recentItems = [];
    for (const k of recent) {
      const ent = resolveKeyToEntry(k);
      if (!ent) continue;
      const bk = modelChoiceKey(ent.provider, ent.base);
      if (recentSeen.has(bk)) continue;
      recentSeen.add(bk);
      recentItems.push(ent);
      if (recentItems.length >= 4) break;
    }
    if (recentItems.length) {
      sections.push({ key: '__recent__', label: 'Recent', items: recentItems, showProvTag: groups.length > 1 });
    }
  }
  for (const g of groups) {
    if (provFilter !== 'all' && g.provider !== provFilter) continue;
    const ms = g.entries.filter((ent) => matchesQuery(ent));
    if (!ms.length) continue;
    sections.push({
      key: `prov:${g.provider}`,
      label: groups.length > 1 ? `${g.provider || 'default'} (${ms.length})` : '',
      items: ms,
      showProvTag: false,
    });
  }

  const flatItems = [];
  for (const sec of sections) {
    for (const ent of sec.items) flatItems.push({ ent, secKey: sec.key });
  }
  const safeHi = flatItems.length ? Math.max(0, Math.min(hiIdx, flatItems.length - 1)) : -1;

  const onSearchKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (flatItems.length) setHiIdx((safeHi + 1) % flatItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (flatItems.length) setHiIdx((safeHi - 1 + flatItems.length) % flatItems.length);
    } else if (e.key === 'Enter') {
      if (safeHi >= 0 && flatItems[safeHi]) {
        e.preventDefault();
        selectEntry(flatItems[safeHi].ent);
      }
    }
  };

  const u = usageSig.value;
  const effLabel = formatEffortLabel(activeEffort);
  let flatCounter = 0;

  return html`<span class="model-picker" ref=${ref}>
    <button class="composer-chip" title="Model, effort and usage" onClick=${() => { setOpen(!open); setUsage(false); }}>
      <span>${displayCur || 'model'}</span>${effLabel ? html`<span class="chip-sub">${effLabel}</span>` : null}<span class="dd-chev">${CHEV_DOWN}</span>
    </button>
    ${open ? html`<div class="pop-menu">
      <div class="pop-head"><span>Model (${totalModels})</span><span>${state.sid ? 'this session' : 'new session'}</span></div>
      ${totalModels > 6 ? html`<div class="pop-search-wrap">
        <input
          ref=${searchRef}
          class="pop-search"
          type="text"
          value=${query}
          placeholder="Search models or providers..."
          aria-label="Search models"
          onInput=${(e) => { setQuery(e.target.value); setHiIdx(0); }}
          onKeyDown=${onSearchKeyDown}
        />
        ${query ? html`<button type="button" class="pop-search-clear" aria-label="Clear search" onClick=${() => { setQuery(''); setHiIdx(0); if (searchRef.current) searchRef.current.focus(); }}>×</button>` : null}
      </div>` : null}
      ${groups.length > 1 ? html`<div class="pop-pills">
        <button type="button" class=${'pop-pill' + (provFilter === 'all' ? ' active' : '')} onClick=${() => { setProvFilter('all'); setHiIdx(0); }}>All (${totalModels})</button>
        ${groups.map((g) => html`<button
          type="button"
          key=${g.provider}
          class=${'pop-pill' + (provFilter === g.provider ? ' active' : '')}
          onClick=${() => { setProvFilter(provFilter === g.provider ? 'all' : g.provider); setHiIdx(0); }}
        >${g.provider || 'default'} (${g.entries.length})</button>`)}
      </div>` : null}
      <div class="pop-list">${sections.length ? sections.map((sec) => html`<div key=${sec.key}>
        ${sec.label ? html`<div class="pop-group">${sec.label}</div>` : null}
        ${sec.items.map((ent) => {
          const idx = flatCounter++;
          const prov = ent.provider;
          const key = modelChoiceKey(prov, ent.base);
          const isPinned = isPinnedEntry(ent);
          const on = activeEntry
            ? (activeEntry.base === ent.base && activeEntry.provider === ent.provider)
            : (ent.base === cur && (!curProv || !prov || prov === curProv));
          const isHi = qTerms.length > 0 && idx === safeHi;
          return html`<div key=${`${sec.key}:${key}`} class=${'pop-item' + (isHi ? ' hi' : '')} role="button" tabindex="0" onClick=${() => selectEntry(ent)}>
            <span class="pop-item-main" title=${ent.base}>
              <span>${ent.base}${on && effLabel ? html` <span class="pop-sub-label">${effLabel}</span>` : null}</span>
            </span>
            <span class="pop-item-right">
              ${sec.showProvTag && prov ? html`<span class="pop-prov-tag">${prov}</span>` : null}
              ${on ? html`<span class="pop-check">✓</span>` : null}
              <button
                type="button"
                class=${'pop-pin' + (isPinned ? ' pinned' : '')}
                title=${isPinned ? 'Unpin model' : 'Pin model'}
                aria-label=${isPinned ? `Unpin ${ent.base}` : `Pin ${ent.base}`}
                onClick=${(e) => togglePin(ent, e)}
              >${isPinned ? '★' : '☆'}</button>
            </span>
          </div>`;
        })}
      </div>`) : html`<div class="pop-empty">No models match "${query}".</div>`}</div>
      <div class="pop-head"><span>Effort</span></div>
      <div class="pop-row">${effOptions.map((e) => html`<button key=${e} class=${'btn btn-sm' + (e === activeEffort ? ' btn-accent' : '')} onClick=${() => selectEffort(e)}>${e}</button>`)}</div>
      <div class="pop-sep"></div>
      <div style="position:relative;" onMouseEnter=${() => setUsage(true)} onMouseLeave=${() => setUsage(false)}>
        <button class=${'pop-item' + (usage ? ' open' : '')} onClick=${() => setUsage(!usage)}><span>◔ View usage</span><span class="pop-arrow">›</span></button>
        ${usage ? html`<div class="pop-menu pop-sub">
          <div class="pop-head"><span>Usage</span></div>
          <div class="usage-row"><span class="usage-k">Input tokens</span><span>${fmtTokens(u.input)}</span></div>
          <div class="usage-row"><span class="usage-k">Output tokens</span><span>${fmtTokens(u.output)}</span></div>
          <div class="pop-sep"></div>
          <div class="usage-row"><span class="usage-k">Active tools</span><span>${u.tools}</span></div>
          <div class="usage-row"><span class="usage-k">Plugins</span><span>${u.plugins}</span></div>
        </div>` : null}
      </div>
    </div>` : null}
  </span>`;
}

renderUI(html`<${ModelPicker} />`, el('model-picker'));

function toggleSidebar() {
  const app = el('app-root');
  if (isNarrow()) {
    if (narrowOvOpen) { narrowOvOpen = false; syncOverview(); }
    app.classList.toggle('show-left');
    return;
  }
  const hidden = app.classList.toggle('left-hidden');
  try { localStorage.setItem('hxo_left_hidden', hidden ? '1' : '0'); } catch (_) {}
}
try { if (localStorage.getItem('hxo_left_hidden') === '1') el('app-root').classList.add('left-hidden'); } catch (_) {}

// Resizable panes: drag a .resizer; the width is kept in localStorage.
// Double-click puts the default back.
const RESIZE = {
  left: { v: '--left-w', key: 'hxo.w.left', sign: 1, min: () => 180, max: () => Math.min(520, window.innerWidth * 0.45) },
  right: { v: '--right-w', key: 'hxo.w.right', sign: -1, min: () => 360, max: () => window.innerWidth - (el('app-root').classList.contains('left-hidden') ? 0 : sideWidth()) - 340 },
  tree: { v: '--tree-w', key: 'hxo.w.tree', sign: -1, min: () => 160, max: () => (el('pane-body') ? el('pane-body').clientWidth - 240 : 600) },
};

function sideWidth() {
  const l = document.querySelector('.left');
  return l ? l.getBoundingClientRect().width : 250;
}

function applySavedWidths() {
  const app = el('app-root');
  for (const r of Object.values(RESIZE)) {
    try {
      const w = parseInt(localStorage.getItem(r.key) || '', 10);
      if (w > 0) app.style.setProperty(r.v, `${w}px`);
    } catch (_) {}
  }
}
applySavedWidths();

document.addEventListener('pointerdown', (e) => {
  const h = e.target.closest && e.target.closest('.resizer');
  if (!h || e.button !== 0) return;
  const r = RESIZE[h.dataset.resize];
  if (!r) return;
  e.preventDefault();
  const app = el('app-root');
  const box = h.parentElement.getBoundingClientRect();
  const x0 = e.clientX;
  const w0 = box.width;
  let w = w0;
  app.classList.add('resizing');
  h.classList.add('dragging');
  const move = (ev) => {
    w = Math.round(Math.max(r.min(), Math.min(r.max(), w0 + r.sign * (ev.clientX - x0))));
    app.style.setProperty(r.v, `${w}px`);
  };
  const up = () => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    app.classList.remove('resizing');
    h.classList.remove('dragging');
    if (w !== w0) { try { localStorage.setItem(r.key, String(w)); } catch (_) {} }
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
});

document.addEventListener('dblclick', (e) => {
  const h = e.target.closest && e.target.closest('.resizer');
  const r = h && RESIZE[h.dataset.resize];
  if (!r) return;
  el('app-root').style.removeProperty(r.v);
  try { localStorage.removeItem(r.key); } catch (_) {}
});

function autoGrow() {
  const ta = el('prompt-input');
  if (!ta) return;
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(ta.scrollHeight, 240)}px`;
}
const sessionsSig = signal([]);

// A Remote Control terminal's name ("hxo (pid 123)") without the process id.
function rcShort(name) { return String(name || '').replace(/\s*\(pid \d+\)$/, ''); }

// The top pill: the session's name, and the terminal it runs in.
function setSessPill(name, rc) {
  const p = el('sess-pill');
  p.textContent = name || '';
  updateDocTitle();
  if (rc) {
    const b = document.createElement('span');
    b.className = 'sess-rc';
    b.textContent = ` ▣ ${rcShort(rc)}`;
    b.title = `Running in the terminal ${rc} (Remote Control)`;
    p.appendChild(b);
  }
}
const activeSidSig = signal(null);
const showArchivedSessionsSig = signal(false);

function SessionList() {
  const active = activeSidSig.value;
  const filter = projectFilterSig.value;
  const showArch = showArchivedSessionsSig.value;
  const visible = sessionsSig.value.filter((s) => {
    if (filter) return s.project_id === filter;
    const p = projectById(s.project_id);
    return !p || !p.archived;
  });
  const live = visible.filter((s) => !s.archived);
  const arch = visible.filter((s) => !!s.archived);
  if (!live.length && !arch.length) return html`<div class="sess-empty">No sessions${filter ? ' in this project' : ''} yet.</div>`;
  const renderRow = (s) => html`
    <div key=${s.id} class=${'sess-item' + (s.id === active ? ' active' : '') + (s.archived ? ' archived' : '')} onClick=${() => { sessHoverOut(); selectSession(s.id, true); }}
      onMouseEnter=${(e) => sessHoverIn(s.id, e.currentTarget)} onMouseLeave=${sessHoverOut}>
      <span class="sess-title-cell">${s.name || s.id}${s.worktree ? html` <span class="sess-wt">⑂ ${s.worktree}</span>` : null}${s.remote_control ? html` <span class="sess-rc">▣ ${rcShort(sessionPlace(s))}</span>` : null}</span>
      <span class="sess-meta">
        <span class="sess-age">${fmtAge(s.updated_ms)}</span>
        <span class="sess-actions">
          <button class="sess-del sess-act" title="Rename session" aria-label="Rename session" onClick=${(e) => renameSessionPrompt(s.id, s.name || '', e)} dangerouslySetInnerHTML=${{ __html: ICONS.rowEdit }}></button>
          <button class="sess-del sess-act" title=${s.archived ? 'Unarchive session' : 'Archive session'} aria-label=${s.archived ? 'Unarchive session' : 'Archive session'} onClick=${(e) => archiveSession(s.id, !s.archived, e)} dangerouslySetInnerHTML=${{ __html: s.archived ? ICONS.rowUnarchive : ICONS.rowArchive }}></button>
          <button class="sess-del" title="Delete session" aria-label="Delete session" onClick=${(e) => deleteSession(s.id, e)} dangerouslySetInnerHTML=${{ __html: ICONS.rowDel }}></button>
        </span>
      </span>
    </div>`;
  return html`
    ${live.length ? live.map(renderRow) : html`<div class="sess-empty">No active sessions${filter ? ' in this project' : ''}.</div>`}
    ${arch.length ? html`<button class="sess-arch-toggle" onClick=${() => { showArchivedSessionsSig.value = !showArch; }}>${showArch ? 'Hide' : 'Show'} archived (${arch.length})</button>` : null}
    ${showArch && arch.length ? arch.map(renderRow) : null}
  `;
}

// Hovering a session in the sidebar shows a card beside it with more about it.
const sessHoverSig = signal(null);
let sessHoverTimer = null;

function sessHoverIn(id, row) {
  clearTimeout(sessHoverTimer);
  const show = () => {
    const r = row.getBoundingClientRect();
    sessHoverSig.value = { id, top: r.top, left: r.right + 10 };
  };
  if (sessHoverSig.value) show(); else sessHoverTimer = setTimeout(show, 350);
}

function sessHoverOut() {
  clearTimeout(sessHoverTimer);
  sessHoverTimer = setTimeout(() => { sessHoverSig.value = null; }, 80);
}

function fmtWhen(ms) {
  const d = new Date(ms);
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

const HC_FOLDER = html`<svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M2.75 5.25a1.5 1.5 0 0 1 1.5-1.5h3.5l1.75 2h6.25a1.5 1.5 0 0 1 1.5 1.5v7.5a1.5 1.5 0 0 1-1.5 1.5H4.25a1.5 1.5 0 0 1-1.5-1.5z"/></svg>`;
const HC_CLOCK = html`<svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="10" r="7.25"/><path d="M10 6v4.25l2.75 1.75"/></svg>`;
const HC_MODEL = html`<svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M10 2.75l6.25 3.6v7.3L10 17.25l-6.25-3.6v-7.3z"/><path d="M3.75 6.35L10 10l6.25-3.65M10 10v7.25"/></svg>`;
const HC_TERM = html`<svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.75" y="3.75" width="14.5" height="12.5" rx="2"/><path d="M6 8l2.5 2L6 12M10.5 12.5h3.5"/></svg>`;
const HC_CHAT = html`<svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M3.75 4.75h12.5v8.5h-7.5l-3.5 3v-3h-1.5z"/></svg>`;

function SessionHoverCard() {
  const h = sessHoverSig.value;
  if (!h) return null;
  const s = sessionsSig.value.find((x) => x.id === h.id);
  if (!s) return null;
  const p = projectById(s.project_id);
  const where = p ? p.name : (s.workspace || '').split('/').filter(Boolean).pop() || s.workspace;
  const top = Math.min(h.top, window.innerHeight - 190);
  const model = [s.model, s.effort, s.mode].filter(Boolean).join(' · ');
  return html`<div class="sess-hover" style=${`top:${Math.max(8, top)}px;left:${h.left}px`}
      onMouseEnter=${() => clearTimeout(sessHoverTimer)} onMouseLeave=${sessHoverOut}>
    <div class="sh-title">${s.name || s.id}${s.status === 'running' ? html` <span class="sh-run">running</span>` : null}</div>
    ${s.name ? html`<div class="sh-id">${s.id}</div>` : null}
    ${where ? html`<div class="sh-row" title=${s.workspace}>${HC_FOLDER}<span>${where}${s.worktree ? html` <span class="sh-dim">⑂ ${s.worktree}</span>` : null}</span></div>` : null}
    ${s.updated_ms ? html`<div class="sh-row">${HC_CLOCK}<span>Updated ${fmtWhen(s.updated_ms)}</span></div>` : null}
    ${s.turns ? html`<div class="sh-row">${HC_CHAT}<span>${s.turns} turn${s.turns === 1 ? '' : 's'}${s.tool_calls ? `, ${s.tool_calls} tool call${s.tool_calls === 1 ? '' : 's'}` : ''}</span></div>` : null}
    ${model ? html`<div class="sh-row">${HC_MODEL}<span>${model}</span></div>` : null}
    ${s.remote_control ? html`<div class="sh-row">${HC_TERM}<span>Running in the terminal ${sessionPlace(s)}</span></div>` : null}
  </div>`;
}

// ---- Machines (hub mode) & Projects -----------------------------------------
// On a hub, sessions always run on a connected computer (never on the hub).
const isHubSig = signal(false);
const machinesSig = signal([]);
const offlineMachinesSig = signal([]);
const localMachineNameSig = signal('');
const terminalsSig = signal([]);
const activeTermSig = signal(null);
const activeMachineSig = signal(null);
const selectedMachineSig = signal((() => { try { return localStorage.getItem('hxo_machine') || ''; } catch (_) { return ''; } })());
let modelsLoadedForMachine = null;

// The folder of a new session no one chose one for. A hub's own folder is not
// on its computers: '.' sends none, and the computer uses its own.
function defaultWorkspace(isHub, serverWorkspace) {
  return isHub ? '.' : serverWorkspace || '.';
}

// Sets each computer's label: its name, plus the start of its id when another
// has the same name.
function labelMachines(all) {
  for (const m of all) {
    const twins = all.filter((o) => o.name === m.name && o.id !== m.id);
    let n = 4;
    while (n < m.id.length && twins.some((o) => o.id.slice(0, n) === m.id.slice(0, n))) n++;
    m.label = !m.name ? m.id : twins.length ? `${m.name} · ${m.id.slice(0, n)}` : m.name;
  }
}

// Where a session runs, as shown: its computer's label, or the name it came with.
function sessionPlace(s) {
  if (!s || !s.remote_control) return '';
  const m = s.machine_id && machinesSig.value.concat(offlineMachinesSig.value).find((x) => x.id === s.machine_id);
  return m && m.name === s.remote_control ? m.label : s.remote_control;
}

// The computer to use after a health answer. A chosen one that is offline stays
// chosen (its requests fail and say so): moving on by itself would run the
// next message on another computer. Only no choice, or a computer no longer
// paired, takes the first one connected.
function pickMachine(cur, online, offline) {
  const known = online.concat(offline).find((m) => m.id === cur) || online.find((m) => m.name === cur);
  if (cur && known) return known.id;
  return online.length ? online[0].id : '';
}

function machineQuery(sep = '?') {
  return isHubSig.value && selectedMachineSig.value ? `${sep}machine=${encodeURIComponent(selectedMachineSig.value)}` : '';
}

function setSelectedMachine(id, reload = true) {
  selectedMachineSig.value = id || '';
  try { localStorage.setItem('hxo_machine', selectedMachineSig.value); } catch (_) {}
  loadLivePanels();
  if (reload) {
    draftProjectSig.value = '';
    loadMachineModels(selectedMachineSig.value);
    loadProjects();
  }
}

async function loadMachineModels(machineId) {
  const key = machineId || '__local__';
  modelsLoadedForMachine = key;
  const qs = machineId ? `?machine=${encodeURIComponent(machineId)}` : '';
  const r = await api(`/models${qs}`);
  if (!r.ok || !r.data || !Array.isArray(r.data.models)) return;
  const rows = r.data.models.map((m) => ({ provider: m.provider || '', model: m.model || '' })).filter((m) => m.model);
  if (rows.length) {
    choicesSig.value = rows;
    const names = [...new Set(rows.map((m) => m.model))];
    state.availableModels = names;
    modelsSig.value = names;
    if (isHubSig.value && (!state.draftTouched || !state.draftModel || state.draftModel === 'qwen4')) {
      const curRow = r.data.models.find((m) => m.current) || rows[0];
      if (curRow) {
        state.serverModel = curRow.model;
        state.serverProvider = curRow.provider || '';
        state.draftModel = curRow.model;
        state.draftProvider = curRow.provider || '';
        setServerModel(curRow.model, state.serverEffort || 'high');
        syncComposerOpts();
      }
    }
  }
}

// One project per folder (server: projects.xo). The sidebar dropdown filters
// the session list; the new chat's chip picks the folder a new session uses.
const projectsSig = signal([]);
const projectFilterSig = signal((() => { try { return localStorage.getItem('hxo_project') || ''; } catch (_) { return ''; } })());
const draftProjectSig = signal(projectFilterSig.value);
const serverWsSig = signal('');

async function loadProjects() {
  const mq = isHubSig.value && selectedMachineSig.value ? `?machine=${encodeURIComponent(selectedMachineSig.value)}` : '';
  const r = await api(`/projects${mq}`);
  if (!r.ok || !r.data) return;
  projectsSig.value = (r.data.projects || []).slice().sort((a, b) => (b.updated_ms || 0) - (a.updated_ms || 0));
  if (projectFilterSig.value && !projectsSig.value.some((p) => p.id === projectFilterSig.value)) setProjectFilter('');
  updateDocTitle();
}

function projectById(id) {
  return projectsSig.value.find((p) => p.id === id) || null;
}

function parentName(p) {
  const parts = String(p.path || '').replace(/\/+$/, '').split('/');
  return parts.length > 1 ? parts[parts.length - 2] : '';
}

// Names shared by two or more projects get their parent folder alongside.
function projectLabel(p, all) {
  const dup = (all || projectsSig.value).filter((q) => q.name === p.name).length > 1;
  return dup ? html`${p.name} <span class="proj-parent">· ${parentName(p)}</span>` : p.name;
}

function setProjectFilter(id) {
  projectFilterSig.value = id || '';
  try { localStorage.setItem('hxo_project', projectFilterSig.value); } catch (_) {}
  if (!state.sid) draftProjectSig.value = projectFilterSig.value;
}

// In-page dialogs (no native prompt/confirm/alert). Each returns a promise:
// uiPrompt the trimmed text or null, uiConfirm true or false.
// ---- Shared UI elements (docs/ui-elements.md) ----

// The toggle: a segmented control, one button per choice, the chosen one
// marked .on. items: [{label, on, onclick (inline handler text)}].
function uiSeg(items) {
  return '<div class="seg" role="group">' + items.map((it) =>
    `<button type="button" class="${it.on ? 'on' : ''}" aria-pressed="${it.on ? 'true' : 'false'}" onclick="${it.onclick}">${esc(it.label)}</button>`
  ).join('') + '</div>';
}

// Marks choice i of the toggle inside host (or host itself) as chosen.
function segSelect(host, i) {
  const seg = host && (host.classList && host.classList.contains('seg') ? host : host.querySelector('.seg'));
  if (!seg) return;
  [...seg.children].forEach((b, j) => {
    b.classList.toggle('on', j === i);
    b.setAttribute('aria-pressed', j === i ? 'true' : 'false');
  });
}

// The dropdown, in place of a native <select>: a button with the chosen
// label and our chevron, opening a pop-menu list (with a filter box when
// search is set). Keys: arrows, Enter, Escape; typing filters. The value is
// kept in host.dataset.value. opts: {options: [{value, label}], value,
// onChange(value), search, label (for screen readers), placeholder}.
function uiSelect(host, opts) {
  const options = opts.options || [];
  let value = opts.value != null ? String(opts.value) : '';
  host.classList.add('ui-select');
  host.dataset.value = value;
  const labelOf = (v) => { const o = options.find((x) => String(x.value) === v); return o ? o.label : ''; };
  host.innerHTML =
    `<button type="button" class="ui-select-btn" aria-haspopup="listbox" aria-expanded="false" aria-label="${esc(opts.label || '')}">` +
    '<span class="ui-select-val"></span><span class="dd-chev"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></span></button>';
  const btn = host.querySelector('.ui-select-btn');
  const valEl = host.querySelector('.ui-select-val');
  const show = () => {
    const l = labelOf(value);
    valEl.textContent = l || opts.placeholder || '';
    valEl.classList.toggle('ui-select-ph', !l);
  };
  show();
  let menu = null;
  let shown = [];
  let cur = 0;
  const close = (refocus) => {
    if (!menu) return;
    menu.remove();
    menu = null;
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onDoc, true);
    if (refocus) btn.focus();
  };
  const onDoc = (e) => { if (menu && !host.contains(e.target)) close(false); };
  const pick = (v) => {
    value = String(v);
    host.dataset.value = value;
    show();
    close(true);
    if (opts.onChange) opts.onChange(value);
  };
  const draw = (q) => {
    const f = String(q || '').toLowerCase().replace(/[\s_]+/g, ' ');
    shown = options.filter((o) => !f || String(o.label).toLowerCase().replace(/[\s_]+/g, ' ').includes(f));
    if (cur >= shown.length) cur = Math.max(0, shown.length - 1);
    const list = menu.querySelector('.pop-list');
    list.innerHTML = shown.length ? shown.map((o, i) =>
      `<button type="button" role="option" class="pop-item${i === cur ? ' open' : ''}" aria-selected="${String(o.value) === value}" data-i="${i}"><span>${esc(o.label)}</span>${String(o.value) === value ? '<span class="pop-check">✓</span>' : ''}</button>`
    ).join('') : '<div class="pop-head">No matches</div>';
    const c = list.querySelector('.pop-item.open');
    if (c) c.scrollIntoView({ block: 'nearest' });
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!shown.length) return;
      cur = (cur + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length;
      draw(menu.querySelector('.ui-select-q') ? menu.querySelector('.ui-select-q').value : '');
      return;
    }
    if (e.key === 'Enter') { e.preventDefault(); if (shown[cur]) pick(shown[cur].value); }
    if (e.key === 'Tab') close(false);
  };
  const open = () => {
    if (menu) { close(true); return; }
    menu = document.createElement('div');
    menu.className = 'pop-menu ui-select-menu';
    menu.setAttribute('role', 'listbox');
    menu.innerHTML = (opts.search ? '<input class="ui-select-q" placeholder="Search" autocomplete="off" spellcheck="false"/>' : '') + '<div class="pop-list"></div>';
    host.appendChild(menu);
    btn.setAttribute('aria-expanded', 'true');
    cur = Math.max(0, options.findIndex((o) => String(o.value) === value));
    draw('');
    menu.addEventListener('mousedown', (e) => {
      const it = e.target.closest('.pop-item');
      if (it) { e.preventDefault(); pick(shown[+it.dataset.i].value); }
    });
    menu.addEventListener('keydown', onKey);
    const q = menu.querySelector('.ui-select-q');
    if (q) {
      q.addEventListener('input', () => { cur = 0; draw(q.value); });
      q.focus();
    } else {
      menu.tabIndex = -1;
      menu.focus();
    }
    document.addEventListener('mousedown', onDoc, true);
  };
  btn.addEventListener('click', open);
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!menu) open(); }
  });
}

function uiDialog({ title, message = '', input = null, okLabel = 'OK', cancelLabel = 'Cancel', danger = false, extraLabel = '' }) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const wrap = document.createElement('div');
    wrap.className = 'ui-dialog-wrap';
    wrap.innerHTML = '<form class="ui-dialog" role="dialog" aria-modal="true">' +
      `<h3 class="ui-dialog-title">${esc(title)}</h3>` +
      (message ? `<p class="ui-dialog-msg">${esc(message).replace(/\n/g, '<br>')}</p>` : '') +
      (input ? `<input class="ui-dialog-input" name="v" autocomplete="off" spellcheck="false" placeholder="${esc(input.placeholder || '')}"/>` : '') +
      '<div class="ui-dialog-btns">' +
      (cancelLabel ? `<button type="button" class="btn ui-dialog-cancel">${esc(cancelLabel)}</button>` : '') +
      (extraLabel ? `<button type="button" class="btn ui-dialog-extra">${esc(extraLabel)}</button>` : '') +
      `<button type="submit" class="btn ${danger ? 'btn-danger' : 'btn-accent'}">${esc(okLabel)}</button></div></form>`;
    const form = wrap.querySelector('form');
    const field = form.elements.v;
    if (field) field.value = input.value || '';
    const done = (val) => {
      document.removeEventListener('keydown', onKey, true);
      wrap.remove();
      if (prev && prev.focus) prev.focus();
      resolve(val);
    };
    const cancel = () => done(input ? null : false);
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); cancel(); } };
    document.addEventListener('keydown', onKey, true);
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) cancel(); });
    const cb = form.querySelector('.ui-dialog-cancel');
    if (cb) cb.addEventListener('click', cancel);
    // A third choice (extraLabel) resolves to 'extra'.
    const xb = form.querySelector('.ui-dialog-extra');
    if (xb) xb.addEventListener('click', () => done('extra'));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!input) return done(true);
      const v = field.value.trim();
      if (!v) { field.focus(); return; }
      done(v);
    });
    document.body.appendChild(wrap);
    if (field) { field.focus(); field.select(); } else form.querySelector('[type=submit]').focus();
  });
}
function uiPrompt(title, value, opts = {}) { return uiDialog({ title, input: { value, placeholder: opts.placeholder }, okLabel: opts.okLabel || 'Save', message: opts.message || '' }); }
function uiConfirm(title, message, opts = {}) { return uiDialog({ title, message, okLabel: opts.okLabel || 'OK', danger: !!opts.danger }); }
function uiAlert(title, message) { return uiDialog({ title, message, cancelLabel: '' }); }

async function renameProject(p) {
  const next = await uiPrompt('Rename project', p.name, { okLabel: 'Rename', placeholder: 'Project name' });
  if (!next) return;
  await api(`/projects/${encodeURIComponent(p.id)}${machineQuery()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: next.trim() }),
  });
  await loadProjects();
}

async function archiveProject(p, archived) {
  await api(`/projects/${encodeURIComponent(p.id)}${machineQuery()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ archived }),
  });
  if (archived && projectFilterSig.value === p.id) setProjectFilter('');
  if (archived && draftProjectSig.value === p.id) draftProjectSig.value = '';
  await loadProjects();
}

async function deleteProject(p) {
  const n = p.sessions || 0;
  const msg = `Its ${n} session${n === 1 ? '' : 's'} are deleted too. The folder ${p.path} is not touched. This cannot be undone.`;
  if (!(await uiConfirm(`Delete project "${p.name}"?`, msg, { okLabel: 'Delete', danger: true }))) return;
  const r = await api(`/projects/${encodeURIComponent(p.id)}${machineQuery()}`, { method: 'DELETE' });
  if (!r.ok) return;
  if (projectFilterSig.value === p.id) setProjectFilter('');
  if (draftProjectSig.value === p.id) draftProjectSig.value = '';
  const cur = sessionsSig.value.find((s) => s.id === state.sid);
  if (cur && cur.project_id === p.id) await newSession();
  await loadSessions();
}

// Close a popup on an outside click or Escape.
function useDismiss(open, close) {
  const ref = HxoUI.useRef(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) close(); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);
  return ref;
}

function ProjectRow({ p, all, selected, onPick, actions }) {
  const [menu, setMenu] = useState(false);
  return html`<div class=${'proj-row' + (selected ? ' selected' : '')} title=${p.path + (p.repo_url ? '\n' + p.repo_url : '')} onClick=${() => onPick(p)}>
    <span class="proj-name">${projectLabel(p, all)}${p.missing ? html` <span class="proj-parent">(missing)</span>` : null}</span>
    <span class="proj-meta">
      ${selected ? html`<span class="pop-check row-ic" dangerouslySetInnerHTML=${{ __html: ICONS.rowCheck }}></span>` : html`<span class="proj-count">${p.sessions || ''}</span>`}
      ${actions ? html`<span class="proj-actions">
        <button class="sess-del" title="Rename project" aria-label="Rename project" onClick=${(e) => { e.stopPropagation(); renameProject(p); }} dangerouslySetInnerHTML=${{ __html: ICONS.rowEdit }}></button>
        <button class="sess-del" title="More" aria-label="More" onClick=${(e) => { e.stopPropagation(); setMenu(!menu); }} dangerouslySetInnerHTML=${{ __html: ICONS.rowMore }}></button>
      </span>` : null}
    </span>
  </div>
  ${menu ? html`<div class="proj-more">
    <button class="pop-item" onClick=${() => { setMenu(false); archiveProject(p, !p.archived); }}><span>${p.archived ? 'Unarchive' : 'Archive'}</span></button>
    <button class="pop-item pop-danger" onClick=${() => { setMenu(false); deleteProject(p); }}><span>Delete project and sessions</span></button>
  </div>` : null}`;
}

function ProjectPicker() {
  const [open, setOpen] = useState(false);
  const [showArch, setShowArch] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const all = projectsSig.value;
  const live = all.filter((p) => !p.archived);
  const arch = all.filter((p) => p.archived);
  const cur = projectById(projectFilterSig.value);
  const total = sessionsSig.value.filter((s) => { if (s.archived) return false; const p = projectById(s.project_id); return !p || !p.archived; }).length;
  const pick = (p) => { setProjectFilter(p ? p.id : ''); setOpen(false); };
  return html`<div class="proj-picker" ref=${ref}>
    <button class="proj-btn" onClick=${() => setOpen(!open)} title=${cur ? cur.path : 'Sessions from every project'}>
      <span class="proj-icon">${FOLDER_ICON}</span>
      <span class="proj-name">${cur ? projectLabel(cur, all) : 'All projects'}</span>
      <span class="dd-chev">${CHEV_DOWN}</span>
    </button>
    ${open ? html`<div class="pop-menu proj-menu">
      <div class=${'proj-row' + (!cur ? ' selected' : '')} onClick=${() => pick(null)}>
        <span class="proj-name">All projects</span>
        <span class="proj-meta">${!cur ? html`<span class="pop-check row-ic" dangerouslySetInnerHTML=${{ __html: ICONS.rowCheck }}></span>` : html`<span class="proj-count">${total}</span>`}</span>
      </div>
      <div class="pop-sep"></div>
      <div class="pop-list">
        ${live.map((p) => html`<${ProjectRow} key=${p.id} p=${p} all=${all} selected=${cur && cur.id === p.id} onPick=${pick} actions=${true} />`)}
        ${showArch ? arch.map((p) => html`<${ProjectRow} key=${p.id} p=${p} all=${all} selected=${cur && cur.id === p.id} onPick=${pick} actions=${true} />`) : null}
      </div>
      ${arch.length ? html`<button class="pop-item" onClick=${() => setShowArch(!showArch)}><span class="proj-parent">${showArch ? 'Hide' : 'Show'} archived (${arch.length})</span></button>` : null}
      <div class="pop-sep"></div>
      <button class="pop-item" onClick=${() => { setOpen(false); openNewProjectDrawer(); }}><span>+ New project from folder…</span></button>
    </div>` : null}
  </div>`;
}

const MACHINE_ICON = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/></svg>`;
const FOLDER_ICON = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/></svg>`;

// Connected computer selector on a hub (sessions run on a machine, never on the hub).
function MachineChip() {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const isHub = isHubSig.value;
  const ms = machinesSig.value;
  if (!isHub && !ms.length) return null;
  const off = offlineMachinesSig.value.find((m) => m.id === selectedMachineSig.value);
  const cur = ms.find((m) => m.id === selectedMachineSig.value) || off || ms[0] || null;
  const label = cur ? (cur.label || cur.name || cur.id) + (cur === off ? ' (offline)' : '') : 'No machine connected';
  return html`<span class="model-picker proj-chip" ref=${ref}>
    <button class="composer-chip" onClick=${() => setOpen(!open)} title=${cur ? `Run session on ${label}` : 'No computer connected to this hub'}>
      <span class="opt-icon">${MACHINE_ICON}</span><span>${label}</span><span class="dd-chev">${CHEV_DOWN}</span>
    </button>
    ${open ? html`<div class="pop-menu pop-down">
      <div class="pop-head"><span>Run on machine</span></div>
      <div class="pop-list">
        ${ms.length ? ms.map((m) => html`<div key=${m.id} class="pop-item" style="display:flex;align-items:center;gap:6px">
          <button style="flex:1;display:flex;align-items:center;justify-content:space-between;background:none;border:0;color:inherit;font:inherit;padding:0;cursor:pointer;text-align:left" onClick=${() => { setSelectedMachine(m.id, true); setOpen(false); }}>
            <span>${m.label || m.name || m.id}</span>${cur && cur.id === m.id ? html`<span class="pop-check row-ic" dangerouslySetInnerHTML=${{ __html: ICONS.rowCheck }}></span>` : null}
          </button>
          ${m.device_id ? html`<button class="sess-del" title="Rename computer" aria-label="Rename computer" onClick=${(e) => { e.stopPropagation(); setOpen(false); renameDevice(m.device_id, m.name || m.id); }} dangerouslySetInnerHTML=${{ __html: ICONS.rowEdit }}></button>` : null}
        </div>`) : html`<div class="pop-item" style="opacity:.6">No machines connected</div>`}
      </div>
    </div>` : null}
  </span>`;
}

// The new chat's project: where the next session starts.
function ProjectChip() {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const isHub = isHubSig.value;
  const all = projectsSig.value;
  const live = all.filter((p) => !p.archived && !p.missing);
  const cur = projectById(draftProjectSig.value);
  const fallbackLbl = isHub ? 'Default folder' : workspaceDisplayLabel(serverWsSig.value);
  const label = cur ? projectLabel(cur, all) : fallbackLbl;
  return html`<span class="model-picker proj-chip" ref=${ref}>
    <button class="composer-chip" onClick=${() => setOpen(!open)} title=${cur ? cur.path : fallbackLbl}>
      <span class="opt-icon">${FOLDER_ICON}</span><span>${label}</span><span class="dd-chev">${CHEV_DOWN}</span>
    </button>
    ${open ? html`<div class="pop-menu pop-down">
      <div class="pop-head"><span>Start in project</span></div>
      <div class="pop-list">
        <button class=${'pop-item'} onClick=${() => { draftProjectSig.value = ''; setOpen(false); }}>
          <span>${fallbackLbl}${isHub ? '' : html` <span class="proj-parent">· server folder</span>`}</span>${!cur ? html`<span class="pop-check row-ic" dangerouslySetInnerHTML=${{ __html: ICONS.rowCheck }}></span>` : null}
        </button>
        ${live.map((p) => html`<button key=${p.id} class="pop-item" title=${p.path} onClick=${() => { draftProjectSig.value = p.id; setOpen(false); }}>
          <span>${projectLabel(p, all)}</span>${cur && cur.id === p.id ? html`<span class="pop-check row-ic" dangerouslySetInnerHTML=${{ __html: ICONS.rowCheck }}></span>` : null}
        </button>`)}
      </div>
      <div class="pop-sep"></div>
      <button class="pop-item" onClick=${() => { setOpen(false); openNewProjectDrawer(); }}><span>+ New project from folder…</span></button>
    </div>` : null}
  </span>`;
}

// The folder picker: a path field over the folders of its last directory.
// Typing filters the list (a name's start first, then anywhere in it);
// ↑/↓ move, Enter or Tab goes into the highlighted folder, ⌘/Ctrl+Enter or
// OK takes the folder in the field, ".." goes up, Escape cancels.
// Resolves to the chosen absolute folder, or null.
function pickFolder(start = '~/') {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const wrap = document.createElement('div');
    wrap.className = 'fp-wrap';
    const ms = isHubSig.value ? machinesSig.value : [];
    let curMachine = isHubSig.value ? (selectedMachineSig.value || (ms[0] ? ms[0].id : '')) : '';
    const machineSelectHtml = isHubSig.value && ms.length
      ? `<select class="fp-machine" style="margin-right:auto;background:var(--bg2);color:var(--fg);border:1px solid var(--border);border-radius:6px;padding:2px 6px;font-size:12px">` +
        ms.map((m) => `<option value="${esc(m.id)}"${m.id === curMachine ? ' selected' : ''}>${esc(m.label || m.name || m.id)}</option>`).join('') +
        `</select>`
      : '';
    wrap.innerHTML = '<div class="fp" role="dialog" aria-modal="true">' +
      '<div class="fp-head"><input class="fp-in" autocomplete="off" spellcheck="false" placeholder="Type a folder path"/>' +
      '<button class="fp-ok" type="button">OK</button>' +
      '<button class="fp-close" type="button" aria-label="Close" style="background:transparent;color:var(--muted);border:1px solid var(--border);border-radius:6px;padding:4px 9px;font-size:16px;line-height:1;cursor:pointer">×</button></div>' +
      '<div class="fp-path" aria-hidden="true"></div>' +
      `<div class="fp-jump">${machineSelectHtml}<button type="button" data-go="/">Root</button><button type="button" data-go="~">Home</button></div>` +
      '<div class="fp-list"></div><div class="fp-err" hidden></div></div>';
    document.body.appendChild(wrap);
    const input = wrap.querySelector('.fp-in');
    const list = wrap.querySelector('.fp-list');
    const errEl = wrap.querySelector('.fp-err');
    const machSel = wrap.querySelector('.fp-machine');
    const closeBtn = wrap.querySelector('.fp-close');
    const cache = new Map();
    let home = '';
    let rows = [];
    let hi = 0;
    let seq = 0;
    const done = (v) => {
      document.removeEventListener('keydown', onKey, true);
      wrap.remove();
      if (prev && prev.focus) prev.focus();
      resolve(v);
    };
    if (closeBtn) closeBtn.addEventListener('click', () => done(null));
    if (machSel) {
      machSel.addEventListener('change', () => {
        curMachine = machSel.value;
        setSelectedMachine(curMachine, true);
        cache.clear();
        home = '';
        input.value = '~/';
        refresh();
      });
    }
    const split = (v) => {
      const i = v.lastIndexOf('/');
      return i < 0 ? { dir: '~', part: v } : { dir: v.slice(0, i + 1) || '/', part: v.slice(i + 1) };
    };
    const expand = (p) => (home && (p === '~' || p.startsWith('~/')) ? home + p.slice(1) : p);
    async function browse(dir) {
      const key = expand(dir);
      const ckey = `${curMachine}:${key}`;
      if (cache.has(ckey)) return cache.get(ckey);
      const mq = curMachine ? `&machine=${encodeURIComponent(curMachine)}` : '';
      const r = await api(`/fs/browse?path=${encodeURIComponent(key)}&hidden=1${mq}`);
      const v = r.ok && r.data ? r.data : null;
      if (v && v.home) home = v.home;
      cache.set(ckey, v);
      return v;
    }
    function draw() {
      list.innerHTML = rows.map((r, i) => `<div class="fp-row${i === hi ? ' on' : ''}" data-i="${i}">` +
        `<span class="fp-ic">${r.up ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>' : '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/></svg>'}</span>` +
        `<span class="fp-name">${esc(r.name)}</span>${r.git ? '<span class="fp-git">git</span>' : ''}</div>`).join('') ||
        '<div class="fp-empty">No matching folders</div>';
      const on = list.querySelector('.fp-row.on');
      if (on) on.scrollIntoView({ block: 'nearest' });
    }
    // The end of a long path matters most: keep it in view, and show the
    // folder being listed as tappable segments (each one jumps there).
    const showEnd = () => {
      input.scrollLeft = input.scrollWidth;
      const pathEl = wrap.querySelector('.fp-path');
      const { dir } = split(input.value);
      const full = expand(dir);
      const segs = full.split('/').filter(Boolean);
      let acc = '';
      pathEl.innerHTML = `<button type="button" data-go="/">/</button>` + segs.map((sg) => {
        acc += '/' + sg;
        return `<button type="button" data-go="${esc(acc)}">${esc(sg)}</button>`;
      }).join('<span class="fp-sep">/</span>');
      pathEl.scrollLeft = pathEl.scrollWidth;
    };
    async function refresh() {
      const my = ++seq;
      showEnd();
      const { dir, part } = split(input.value);
      const v = await browse(dir);
      if (my !== seq) return;
      if (!v) { rows = []; errEl.hidden = false; errEl.textContent = `Cannot open ${dir}`; draw(); return; }
      errEl.hidden = true;
      const q = part.toLowerCase();
      let dirs = v.dirs || [];
      if (q) {
        const a = dirs.filter((d) => d.name.toLowerCase().startsWith(q));
        const b = dirs.filter((d) => !d.name.toLowerCase().startsWith(q) && d.name.toLowerCase().includes(q));
        dirs = a.concat(b);
      } else {
        // Hidden folders last, unless the name typed starts with a dot.
        dirs = dirs.filter((d) => !d.name.startsWith('.')).concat(dirs.filter((d) => d.name.startsWith('.')));
      }
      rows = (v.parent && !q ? [{ up: true, name: '..', path: v.parent }] : []).concat(dirs.map((d) => ({ name: d.name, path: d.path, git: d.git })));
      // Nothing typed after the slash: no row is chosen, so Enter takes the
      // folder in the field; a name typed: its first match is.
      hi = q ? 0 : -1;
      draw();
    }
    const into = (p) => { input.value = (p === '/' ? '' : p) + '/'; refresh(); };
    const take = async () => {
      const raw = input.value.trim();
      if (!raw) return;
      const v = await browse(raw.endsWith('/') ? raw : raw + '/');
      if (!v) { errEl.hidden = false; errEl.textContent = `Not a folder: ${raw}`; return; }
      done(v.path);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); return; }
      if (e.target !== input) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); if (rows.length) { hi = (hi + 1) % rows.length; draw(); } }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (rows.length) { hi = hi <= 0 ? rows.length - 1 : hi - 1; draw(); } }
      else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); take(); }
      else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        if (rows[hi]) into(rows[hi].path);
        else if (e.key === 'Enter') take();
        else if (rows.length) { hi = 0; draw(); }
      }
    };
    document.addEventListener('keydown', onKey, true);
    input.addEventListener('input', refresh);
    list.addEventListener('mousedown', (e) => e.preventDefault());
    list.addEventListener('click', (e) => { const r = e.target.closest('.fp-row'); if (r) into(rows[+r.dataset.i].path); });
    list.addEventListener('dblclick', (e) => { const r = e.target.closest('.fp-row'); if (r) done(rows[+r.dataset.i].path); });
    wrap.querySelector('.fp-ok').addEventListener('click', take);
    wrap.addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) into(b.dataset.go === '~' && home ? home : b.dataset.go); });
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) done(null); });
    (async () => {
      await browse('~');
      input.value = start === '~/' && home ? home + '/' : start;
      if (!matchMedia('(pointer: coarse)').matches) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
      refresh();
    })();
  });
}

// A 403 for a folder the server does not trust yet: ask, trust it, and
// say whether to retry.
async function trustFolderAfter(r) {
  if (!r || r.status !== 403 || !r.data || !r.data.untrusted) return false;
  const dir = r.data.untrusted;
  const ok = await uiConfirm('Work in this folder?', `${dir} is not a trusted folder on this computer yet. Trust it, and every folder inside it, so sessions can start there?`, { okLabel: 'Trust folder' });
  if (!ok) return false;
  const t = await api('/trusted', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(isHubSig.value && selectedMachineSig.value ? { path: dir, machine: selectedMachineSig.value } : { path: dir }),
  });
  if (!t.ok) { uiAlert('Could not trust the folder', (t.data && t.data.error) || ''); return false; }
  return true;
}

// New project: pick its folder; the project takes the folder's name
// (rename it later from the projects menu).
async function openNewProjectDrawer() {
  if (isHubSig.value && !machinesSig.value.length) {
    uiAlert('No machine connected', 'Connect a computer running hxo daemon to this hub before creating a project.');
    return;
  }
  const p = await pickFolder('~/');
  if (!p) return;
  const create = () => api('/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(isHubSig.value && selectedMachineSig.value ? { path: p, name: '', machine: selectedMachineSig.value } : { path: p, name: '' }),
  });
  let r = await create();
  if (await trustFolderAfter(r)) r = await create();
  if (!r.ok) { uiAlert('Could not create the project', (r.data && r.data.error) || ''); return; }
  await loadProjects();
  setProjectFilter(r.data.id);
  draftProjectSig.value = r.data.id;
}

let sessionListMounted = false;
async function loadSessions() {
  const r = await api('/sessions');
  if (!r.ok) return [];
  const list = (r.data || []).slice().sort((a, b) => (b.updated_ms || 0) - (a.updated_ms || 0));
  if (!sessionListMounted) {
    sessionListMounted = true;
    renderUI(html`<${SessionList}/>`, el('sess-list'));
    const hc = document.createElement('div');
    document.body.appendChild(hc);
    renderUI(html`<${SessionHoverCard}/>`, hc);
    renderUI(html`<${ProjectPicker}/>`, el('project-picker'));
    renderUI(html`<${MachineChip}/><${ProjectChip}/>`, el('project-chip'));
  }
  loadProjects();
  activeSidSig.value = state.sid;
  sessionsSig.value = list;
  const cur = list.find((s) => s.id === state.sid);
  if (cur) {
    setSessPill(cur.name || cur.id, sessionPlace(cur));
    if (cur.status === 'running') setTurnRunning(true);
    state.sessMeta = { model: cur.model, effort: cur.effort, mode: cur.mode, provider: cur.provider };
    syncComposerOpts();
    updateTokenPill(cur);
  }
  return list;
}

async function renameSessionPrompt(sid, curName, ev) {
  if (ev) ev.stopPropagation();
  const next = await uiPrompt('Rename session', curName || '', { okLabel: 'Rename', placeholder: 'Session name' });
  if (!next) return;
  const r = await api(`/sessions/${encodeURIComponent(sid)}/rename`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: next.trim() }),
  });
  if (r.ok) {
    await loadSessions();
  }
}

async function archiveSession(sid, archived, ev) {
  if (ev) ev.stopPropagation();
  const r = await api(`/sessions/${encodeURIComponent(sid)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ archived: !!archived }),
  });
  if (!r.ok) return;
  if (archived && state.sid === sid && !showArchivedSessionsSig.value) {
    await newSession();
  } else {
    await loadSessions();
  }
}

async function deleteSession(sid, ev) {
  if (ev) ev.stopPropagation();
  const isCliActive = state.activeCliSid && state.activeCliSid === sid;
  const promptMsg = isCliActive
    ? 'It is open in a terminal; the terminal starts a new session on its next message. This cannot be undone.'
    : 'This cannot be undone.';
  if (!(await uiConfirm(`Delete session "${sid}"?`, promptMsg, { okLabel: 'Delete', danger: true }))) return;
  const r = await api(`/sessions/${encodeURIComponent(sid)}`, { method: 'DELETE' });
  if (!r.ok) return;
  if (isCliActive) state.activeCliSid = null;
  if (state.sid === sid) {
    await newSession();
  } else {
    await loadSessions();
  }
}

async function ensureSession(pushUrl) {
  if (state.sid) return state.sid;
  if (state.creatingSession) return state.creatingSession;
  state.creatingSession = (async () => {
    const payload = {
      mode: state.draftMode || 'edit',
      model: state.draftModel || state.serverModel || '',
      effort: state.draftEffort || state.serverEffort || '',
      provider: state.draftModel ? state.draftProvider || '' : '',
    };
    if (isHubSig.value) {
      if (!selectedMachineSig.value) {
        state.creatingSession = null;
        uiAlert('No computer connected', 'Start hxo daemon --hub on a computer, then send again.');
        return null;
      }
      payload.machine = selectedMachineSig.value;
    }
    const dp = projectById(draftProjectSig.value);
    if (dp) {
      payload.workspace = dp.path;
    } else if (state.draftWorkspace && state.draftWorkspace !== '.') {
      payload.workspace = state.draftWorkspace;
    }
    const create = () => api('/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    let r;
    try {
      r = await create();
      if (await trustFolderAfter(r)) r = await create();
    } catch (_) {
      r = { ok: false, data: { error: 'The server did not answer.' } };
    }
    state.creatingSession = null;
    if (!r.ok) {
      // An untrusted folder was asked about already.
      if (!r.data.untrusted) uiAlert('Could not start the conversation', r.data.error || `The server answered ${r.status}.`);
      return null;
    }
    const sid = r.data.id;
    state.sessMeta = r.data;
    syncComposerOpts();
    selectSession(sid, !!pushUrl, true);
    await loadSessions();
    return sid;
  })();
  return state.creatingSession;
}

// The wordmark: back to the home page (a new conversation) without a reload;
// a modified click opens it in a new tab as a link would.
function goHome(ev) {
  if (ev && (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button > 0)) return;
  if (ev) ev.preventDefault();
  newSession();
}

async function newSession(pushUrl) {
  acpCommandsSig.value = [];
  quickRepliesSig.value = [];
  hideTerminalView();
  hideMachineView();
  closeNarrowOverlays();
  chatPinned = true;
  if (state.es) {
    state.es.close();
    state.es = null;
  }
  state.sid = null;
  state.after = 0;
  state.liveId = null;
  state.liveTurn = 0;
  state.liveRaw = '';
  state.pendingUser = null;
  state.pendingId = null;
  state.streamedTurns = {};
  hideThinking();
  chatClear();
  el('sess-pill').textContent = '';
  updateDocTitle();
  paneSessionChanged();
  state.sessMeta = null;
  updateTokenPill(null);
  el('prompt-input').value = '';
  autoGrow();
  pendingImages = [];
  renderAttachBar();
  updateSlashMenu();
  populateNewSessionOptions(null, true);
  updateNewChatView();
  syncUrl(null, pushUrl !== false);
  await loadSessions();
  el('prompt-input').focus();
}

async function selectSession(sid, pushUrl, keepDraft, resync) {
  hideTerminalView();
  hideMachineView();
  // A resync reloads the same conversation in place: open panels stay open.
  if (!resync) closeNarrowOverlays();
  chatPinned = true;
  if (state.es) {
    state.es.close();
    state.es = null;
  }
  state.sid = sid;
  state.after = 0;
  state.liveId = null;
  state.liveTurn = 0;
  state.liveRaw = '';
  state.pendingUser = null;
  state.pendingId = null;
  state.streamedTurns = {};
  hideThinking();
  updateNewChatView();
  chatClear();
  const known = sessionsSig.value.find((x) => x.id === sid);
  setTurnRunning(known && known.status === 'running');
  setSessPill(known ? (known.name || sid) : sid, sessionPlace(known));
  paneSessionChanged();
  state.sessMeta = known ? { model: known.model, effort: known.effort, mode: known.mode, provider: known.provider } : null;
  syncComposerOpts();
  syncUrl(sid, !!pushUrl);
  if (!keepDraft) {
    el('prompt-input').value = '';
    restoreDraft(sid);
    autoGrow();
  } else {
    saveDraft();
  }
  loadSessions();
  const snap = await api(`/sessions/${encodeURIComponent(sid)}/events?after=0`);
  if (state.sid !== sid) return;
  if (snap.ok && Array.isArray(snap.data.events)) {
    for (const item of snap.data.events) {
      if (item.seq > state.after) state.after = item.seq;
      renderEvent(item);
    }
    if (snap.data.status !== 'running') { hideThinking(); setTurnRunning(false); }
    loadTurnImages(sid);
    renderMermaidBlocks(el('chat'));
    stickToBottom(sid);
  }
  connectStream(sid);
  pushWatch('watch');
}

function connectStream(sid) {
  const es = new EventSource(`/sessions/${encodeURIComponent(sid)}/stream?after=${state.after}`);
  state.es = es;
  // A dropped stream (the server restarted, a deploy, the phone slept) may
  // have missed events, or the server's log may have started over: once it
  // is back, load the conversation again from the server rather than trust
  // this page's view (which showed a turn as running that no longer was).
  let dropped = false;
  es.onerror = () => {
    if (state.es !== es) return;
    dropped = true;
    // A proxy's 502 while the server restarts ends an EventSource for good: retry ourselves.
    if (es.readyState === EventSource.CLOSED) scheduleResync(sid);
  };
  es.onopen = () => {
    if (state.es !== es || !dropped) return;
    resyncSession(sid);
  };
  es.onmessage = (ev) => {
    try {
      const item = JSON.parse(ev.data);
      if (item.seq > state.after) state.after = item.seq;
      renderEvent(item);
    } catch (_) {}
  };
  es.addEventListener('live_tokens', (ev) => {
    try {
      const d = JSON.parse(ev.data);
      if (d && Number(d.tokens) > thinkLiveTok) {
        thinkLiveTok = Number(d.tokens);
      }
    } catch (_) {}
  });
}

let resyncTimer = null;
function scheduleResync(sid) {
  clearTimeout(resyncTimer);
  resyncTimer = setTimeout(() => resyncSession(sid), 2000);
}
async function resyncSession(sid) {
  clearTimeout(resyncTimer);
  if (state.sid !== sid) return;
  // Not while a message is on its way: its own response sorts it out.
  if (state.pendingUser) return scheduleResync(sid);
  const r = await api(`/sessions/${encodeURIComponent(sid)}`).catch(() => null);
  if (state.sid !== sid) return;
  if (!r || !r.ok) {
    // The server is still away (or the session is gone): try again shortly.
    if (!r || r.status >= 500 || r.status === 0) return scheduleResync(sid);
    return;
  }
  selectSession(sid, false, true, true);
}
// The phone woke up or the tab came back: reopen any closed stream and
// immediately refresh machines, conversations, and terminals (debounced).
let lastResumeRefreshAt = 0;
function refreshAppStateOnResume() {
  if (document.visibilityState === 'hidden') return;
  const now = Date.now();
  if (now - lastResumeRefreshAt < 3000) return;
  lastResumeRefreshAt = now;
  refreshHealth();
  loadSessions();
  loadTerminals();
  const activeMach = activeMachineSig.value;
  if (activeMach) openMachineView(activeMach);
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  refreshAppStateOnResume();
  if (state.sid && (!state.es || state.es.readyState === EventSource.CLOSED)) {
    resyncSession(state.sid);
  }
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted) refreshAppStateOnResume();
});
window.addEventListener('online', () => {
  refreshAppStateOnResume();
  if (state.sid && (!state.es || state.es.readyState === EventSource.CLOSED)) {
    resyncSession(state.sid);
  }
});

// ---- Chat transcript -------------------------------------------------------
// The transcript is a signal of items rendered by <Chat>. Event handlers add
// or replace items; Preact keeps the DOM in step (no manual DOM building).
const chatSig = signal([]);
let chatSeq = 0;
function chatAdd(item) {
  item.id = ++chatSeq;
  chatSig.value = [...chatSig.value, item];
  return item.id;
}
function chatUpdate(id, fn) {
  chatSig.value = chatSig.value.map((i) => (i.id === id ? fn(i) : i));
}
function chatRemove(pred) {
  chatSig.value = chatSig.value.filter((i) => !pred(i));
}
function chatClear() {
  chatSig.value = [];
  state.workId = null;
  toolWaiting = [];
}
function chatNote(text, cls) {
  chatAdd({ type: 'card', cls: cls || '', text });
}
function chatNoteHtml(h, cls) {
  chatAdd({ type: 'card', cls: cls || '', html: h });
}

function Pending() {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, []);
  const ms = Date.now() - thinkStartMs;
  const icon = THINK_ICONS[Math.floor(ms / 250) % THINK_ICONS.length];
  const secs = Math.floor(ms / 1000);
  const parts = [];
  if (secs >= 1) parts.push(`${secs}s`);
  if (thinkLiveTok > 0) parts.push(`↓ ${fmtTokens(thinkLiveTok)} tokens`);
  return html`<div class="pending-think"><span class="shimmer-text"><span class="think-ic">${icon} </span>${thinkWordCur}...</span>${parts.length ? html` <span style="color:var(--muted)">(${parts.join(' · ')})</span>` : null}</div>`;
}

function Braille() {
  const [f, setF] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setF((x) => (x + 1) % TODO_BRAILLE.length), 160);
    return () => clearInterval(t);
  }, []);
  return html`<span class="todo-braille">${TODO_BRAILLE[f]}</span>`;
}

function Step({ s }) {
  if (s.bash) return html`<${BashStep} s=${s} />`;
  if (s.tool) return html`<${ToolStep} s=${s} />`;
  return html`<details class=${'card ' + s.cls} open=${s.open}>
    <summary dangerouslySetInnerHTML=${{ __html: s.summary }}></summary>
    ${s.diff != null ? html`<div class="diff-box" dangerouslySetInnerHTML=${{ __html: s.diff }}></div>` : html`<pre>${s.pre}</pre>`}
  </details>`;
}

// A Bash call: "Ran <what it does>", then a box with the command (a copy
// button on hover) and, under a line, its output.
function BashStep({ s }) {
  const b = s.bash;
  const running = b.out == null;
  const head = b.desc || singleLine(b.cmd, 90);
  const icon = running ? html`<span class="bx-ic run" dangerouslySetInnerHTML=${{ __html: ICONS.run }}></span>` : b.err ? html`<span class="bx-ic bad">✕</span>` : null;
  const copy = (e) => { e.preventDefault(); e.stopPropagation(); copyText(b.cmd, e.currentTarget); };
  return html`<details class="bx" open=${s.open}>
    <summary class="bx-sum">${icon}<span class="bx-verb">${running ? 'Running' : 'Ran'}</span><span class="bx-what">${head}</span><span class="bx-caret" dangerouslySetInnerHTML=${{ __html: svg(14, '<path d="M6 8l4 4 4-4"/>') }}></span></summary>
    <div class="bx-box">
      <div class="bx-cmd"><span class="bx-ps">${b.dir ? `${shortDir(b.dir)} $` : '$'}</span><pre class="bx-code" dangerouslySetInnerHTML=${{ __html: shellHtml(b.cmd) }}></pre>
        <button class="icon-btn bx-copy" onClick=${copy} data-tip="Copy command" aria-label="Copy command" dangerouslySetInnerHTML=${{ __html: ICONS.copy }}></button></div>
      ${running ? null : html`<pre class=${'bx-out' + (b.err ? ' bad' : '')}>${b.out.trim() ? b.out.replace(/\s+$/, '') : '(no output)'}</pre>`}
    </div>
  </details>`;
}

function shortDir(d) {
  const parts = String(d).replace(/^\/Users\/[^/]+/, '~').split('/').filter(Boolean);
  return parts.length > 2 ? `${parts[0] === '~' ? '~' : ''}/…/${parts[parts.length - 1]}` : parts.join('/') || '/';
}

// Shell highlighting: each command's first word, strings, flags, numbers,
// comments, and the operators between commands.
function shellHtml(src) {
  const out = [];
  let i = 0;
  let cmdStart = true;
  const s = String(src || '');
  while (i < s.length) {
    const c = s[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== c) { if (c === '"' && s[j] === '\\') j++; j++; }
      out.push(`<span class="sh-str">${esc(s.slice(i, j + 1))}</span>`);
      i = j + 1; cmdStart = false; continue;
    }
    if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) {
      const j = s.indexOf('\n', i);
      const e = j < 0 ? s.length : j;
      out.push(`<span class="sh-com">${esc(s.slice(i, e))}</span>`);
      i = e; continue;
    }
    const op = /^(&&|\|\||\||;|\n|\$\(|\()/.exec(s.slice(i));
    if (op) { out.push(op[0] === '\n' ? '\n' : `<span class="sh-op">${esc(op[0])}</span>`); i += op[0].length; cmdStart = true; continue; }
    if (/\s/.test(c)) { out.push(c); i++; continue; }
    let j = i;
    while (j < s.length && !/[\s'";|&()]/.test(s[j])) j++;
    if (j === i) { out.push(esc(c)); i++; continue; }
    const w = s.slice(i, j);
    let cls = '';
    if (cmdStart && !/^\w+=/.test(w)) { cls = 'sh-cmd'; cmdStart = false; }
    else if (/^-/.test(w)) cls = 'sh-flag';
    else if (/^\d+(\.\d+)?$/.test(w)) cls = 'sh-num';
    else if (/^\$/.test(w)) cls = 'sh-var';
    out.push(cls ? `<span class="${cls}">${esc(w)}</span>` : esc(w));
    i = j;
  }
  return out.join('');
}

// Tool calls waiting for their result, oldest first: a result goes to the
// oldest call of its tool.
let toolWaiting = [];

// "Read daemon.xo", "Searched for foo": the verb by tool, then what it acted on.
const TOOL_VERBS = {
  Read: ['Reading', 'Read'], Grep: ['Searching for', 'Searched for'], Glob: ['Finding', 'Found'],
  Edit: ['Editing', 'Edited'], MultiEdit: ['Editing', 'Edited'], Write: ['Writing', 'Wrote'], ApplyPatch: ['Patching', 'Patched'],
  NotebookEdit: ['Editing', 'Edited'], WebFetch: ['Fetching', 'Fetched'], WebSearch: ['Searching the web for', 'Searched the web for'],
  Agent: ['Running subagent', 'Ran subagent'], SubagentFork: ['Running fork', 'Ran fork'], TodoWrite: ['Updating', 'Updated'],
  TaskOutput: ['Reading output of', 'Read output of'], TaskStop: ['Stopping', 'Stopped'], LS: ['Listing', 'Listed'],
};

function toolObject(name, inp) {
  if (!inp) return '';
  if (name === 'TodoWrite') return 'the checklist';
  const p = inp.file_path || inp.path || inp.notebook_path || '';
  if (p && looksLikeFileRef(p)) return { file: p };
  return inp.pattern || inp.query || inp.url || inp.task_id || inp.name || singleLine(inp.task || inp.description || inp.command || p || '', 90);
}

function ToolStep({ s }) {
  const t = s.tool;
  const running = t.out == null;
  const verbs = TOOL_VERBS[t.name] || ['Calling', 'Called'];
  const obj = toolObject(t.name, t.input);
  const what = obj && obj.file
    ? html`<span dangerouslySetInnerHTML=${{ __html: fileLinkHtml(obj.file, esc(obj.file.split('/').pop())) }}></span>`
    : html`<span class="bx-what">${obj || ''}</span>`;
  const icon = running ? html`<span class="bx-ic run" dangerouslySetInnerHTML=${{ __html: ICONS.run }}></span>` : t.err ? html`<span class="bx-ic bad">✕</span>` : null;
  const lead = TOOL_VERBS[t.name] ? (running ? verbs[0] : verbs[1]) : `${running ? verbs[0] : verbs[1]} ${t.name}`;
  const body = t.diff
    ? html`<div class="bx-box"><div class="diff-box bx-diff" dangerouslySetInnerHTML=${{ __html: t.diff }}></div></div>`
    : running ? null : html`<div class="bx-box"><pre class=${'bx-out bx-only' + (t.err ? ' bad' : '')}>${String(t.out || '').replace(/\s+$/, '') || '(no output)'}</pre></div>`;
  return html`<details class="bx" open=${s.open}>
    <summary class="bx-sum">${icon}<span class="bx-verb">${lead}</span>${what}<span class="bx-caret" dangerouslySetInnerHTML=${{ __html: svg(14, '<path d="M6 8l4 4 4-4"/>') }}></span></summary>
    ${body}
  </details>`;
}

function updateStep(key, fn) {
  chatSig.value = chatSig.value.map((it) => {
    if (it.type === 'step' && it.step.key === key) return { ...it, step: fn(it.step) };
    if (it.type === 'work' && it.steps.some((x) => x.key === key)) return { ...it, steps: it.steps.map((x) => (x.key === key ? fn(x) : x)) };
    return it;
  });
}

function bashInput(msg) {
  const rest = String(msg || '').replace(/^Bash\s*/, '');
  try {
    const o = JSON.parse(rest);
    if (o && typeof o.command === 'string') return { cmd: o.command, desc: String(o.description || '').trim(), dir: o.workdir || o._cwd || o.cwd || '' };
  } catch (_) {}
  return null;
}

function fmtDur(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}

function Work({ item }) {
  const n = item.steps.length;
  const label = `Worked for ${fmtDur(item.t1 - item.t0)}`;
  const tip = `${n} step${n === 1 ? '' : 's'}`;
  const todo = item.live ? chatSig.value.find((i) => i.type === 'todo') : null;
  const prog = todo && todo.steps.length ? `${todo.steps.filter((x) => x.status === 'done').length}/${todo.steps.length} steps` : '';
  return html`<details class="work-group" title=${tip}>
    <summary>${label}<span class="wg-caret" dangerouslySetInnerHTML=${{ __html: svg(14, '<path d="M8 6l4 4-4 4"/>') }}></span>${item.live ? html`<span class="wg-live"><span class="wg-spin"></span>${prog}</span>` : null}</summary>
    <div class="work-body">${item.steps.map((s) => html`<${Step} key=${s.key} s=${s} />`)}</div>
  </details>`;
}

function Bar({ b }) {
  if (!b) return null;
  if (b.kind === 'sending') return html`<div class="turn-bar"><span>Sending…</span></div>`;
  if (b.kind === 'failed') return html`<div class="turn-bar"><span style="color:var(--err)">${b.error ? `Send failed: ${b.error}` : 'Send failed'}</span></div>`;
  if (b.kind === 'steer') return html`<div class="turn-bar"><span>↳ Steered at turn ${b.turn}</span></div>`;
  return null;
}

function fullTime(ms) {
  const d = new Date(ms);
  return `${d.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })} at ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

function agoText(ms) {
  const a = fmtAge(ms);
  return a === 'now' ? 'just now' : `${a} ago`;
}

const ICON_COPY = html`<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><rect x="6.75" y="6.75" width="10.5" height="10.5" rx="2"/><path d="M13.25 6.75V4.75a2 2 0 0 0-2-2h-6.5a2 2 0 0 0-2 2v6.5a2 2 0 0 0 2 2h2"/></svg>`;
const ICON_CHECK = html`<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg>`;
const ICON_REWIND = html`<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 4.5L4 8l3.5 3.5"/><path d="M4 8h8a4.25 4.25 0 0 1 0 8.5H9.5"/></svg>`;

// Under a user message, on hover: when it was sent, copy, rewind.
function UserActions({ item }) {
  const [copied, setCopied] = useState(false);
  const b = item.bar || {};
  const copy = () => {
    clip(item.text || '').then((ok) => { if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1200); } });
  };
  return html`<div class="user-actions">
    ${item.ts ? html`<span class="ua-time" data-tip=${fullTime(item.ts)}>${agoText(item.ts)}</span>` : null}
    <button class="ua-btn" data-tip=${copied ? 'Copied' : 'Copy'} aria-label="Copy" onClick=${copy}>${copied ? ICON_CHECK : ICON_COPY}</button>
    ${b.kind === 'rewind' && b.turn > 0 ? html`<button class="ua-btn" data-tip="Rewind to here" aria-label="Rewind to here" onClick=${() => rewindTurn(b.turn)}>${ICON_REWIND}</button>` : null}
  </div>`;
}

function Approval({ item }) {
  const ap = item.ap;
  return html`<div class="approval-card">
    <div><strong>Approval required:</strong> ${ap.summary || item.raw}</div>
    ${item.result != null
      ? html`<div><span style="color:var(--muted)">${item.result}</span></div>`
      : html`<div style="display:flex;gap:8px;">
          <button class="btn btn-accent" onClick=${() => decideApproval(item.id, ap, true, false)}>Allow</button>
          <button class="btn" onClick=${() => decideApproval(item.id, ap, true, true)}>Always</button>
          <button class="btn" onClick=${() => decideApproval(item.id, ap, false, false)}>Deny</button>
        </div>`}
  </div>`;
}

function Question({ item }) {
  const qr = item.qr;
  const qs = Array.isArray(qr.questions) ? qr.questions : [];
  return html`<div class="approval-card" data-qid=${qr.id || ''}>
    <div><strong>Question${qs.length > 1 ? 's' : ''} from agent</strong></div>
    ${qs.map((q, qi) => html`<div key=${qi} style="margin-top:8px;" data-qi=${qi} data-multi=${q.multi_select ? '1' : '0'}>
      <div style="font-weight:600;margin-bottom:4px;">${q.header ? html`<span style="color:var(--attn, var(--warn));margin-right:6px;">[${q.header}]</span>` : null}${q.question || ''}</div>
      ${(q.options || []).map((opt, oi) => html`<label key=${oi} style="display:block;margin:3px 0;cursor:pointer;">
        <input type=${q.multi_select ? 'checkbox' : 'radio'} name=${`ask_${qr.id}_${qi}`} value=${opt.label} defaultChecked=${!q.multi_select && oi === 0} />
        ${' '}${opt.label}${opt.description ? html` <span style="color:var(--muted)">— ${opt.description}</span>` : null}
      </label>`)}
      <div style="margin-top:4px;"><input type="text" class="ask-other-input" placeholder="Or type a custom answer..." style="width:100%;padding:4px 6px;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:4px;" /></div>
    </div>`)}
    ${item.result != null
      ? html`<div style="margin-top:10px;"><span style="color:var(--muted)">${item.result}</span></div>`
      : html`<div style="display:flex;gap:8px;margin-top:10px;">
          <button class="btn btn-accent" onClick=${(e) => submitQuestionCard(item.id, qr.id, false, e.currentTarget)}>Submit</button>
          <button class="btn" onClick=${(e) => submitQuestionCard(item.id, qr.id, true, e.currentTarget)}>Decline</button>
        </div>`}
  </div>`;
}

function Card({ item }) {
  if (item.fold) {
    return html`<details class="bx fold-card">
      <summary class="bx-sum"><span class="fold-ic" dangerouslySetInnerHTML=${{ __html: item.icon || '' }}></span><span class="bx-what">${item.fold}</span><span class="bx-caret" dangerouslySetInnerHTML=${{ __html: svg(14, '<path d="M6 8l4 4 4-4"/>') }}></span></summary>
      <div class="bx-box"><pre class="bx-out bx-only fold-body">${item.text}</pre></div>
    </details>`;
  }
  const cls = 'card' + (item.cls ? ' ' + item.cls : '');
  if (item.html != null) return html`<div class=${cls} dangerouslySetInnerHTML=${{ __html: item.html }}></div>`;
  return html`<div class=${cls}>${item.label ? html`<span style=${'color:' + (item.color || 'var(--accent)') + ';font-weight:600;'}>${item.label}</span>${' '}` : null}${item.text}</div>`;
}

function turnRunningNow() {
  return document.body.classList.contains('turn-running');
}

function Todo({ item }) {
  const steps = item.steps;
  const doneN = steps.filter((s) => s.status === 'done').length;
  // Its current step moves only while the turn that last updated it runs.
  return html`<details class=${'card todo-live-card' + (item.live ? ' is-live' : '')} style="padding:10px 14px;">
    <summary>⠿ ${doneN}/${steps.length} steps</summary>
    <div style="margin-top:4px;">${steps.map((s, i) => {
      const st = String(s.status || 'pending');
      let icon = html`<span style="color:var(--muted)">○</span>`;
      let label = html`<span style="color:var(--muted)">${s.title || ''}</span>`;
      if (st === 'in_progress') {
        // Moves only while a turn runs; a stopped or finished turn leaves a
        // still marker (CSS: a card that is not .is-live).
        icon = html`<span class="todo-spin"><${Braille} /></span><span class="todo-idle">◐</span>`;
        label = html`<span class="todo-sweep-text">${s.title || ''}</span>`;
      } else if (st === 'done') {
        icon = html`<span style="color:var(--ok,#6bbf8a)">✓</span>`;
        label = html`<span style="color:var(--muted);text-decoration:line-through;opacity:0.8">${s.title || ''}</span>`;
      } else if (st === 'failed') {
        icon = html`<span style="color:var(--err,#e06c65)">✕</span>`;
        label = html`<span style="color:var(--err,#e06c65)">${s.title || ''}</span>`;
      } else if (st === 'skipped') {
        icon = html`<span style="color:var(--muted)">–</span>`;
      }
      return html`<div key=${i} style="display:flex;gap:8px;align-items:baseline;padding:2px 0;">${icon}${label}</div>`;
    })}</div>
  </details>`;
}

function ChatItem({ item }) {
  switch (item.type) {
    case 'user': return html`<div class="user-turn"><${UserImages} item=${item} />${item.text ? html`<div class="msg msg-user">${item.text}</div>` : null}<${Bar} b=${item.bar} />${item.bar && (item.bar.kind === 'sending' || item.bar.kind === 'failed') ? null : html`<${UserActions} item=${item} />`}</div>`;
    case 'assistant': return html`<div class="msg msg-assistant"><div class="msg-prose" dangerouslySetInnerHTML=${{ __html: item.html }}></div></div>`;
    case 'work': return html`<${Work} item=${item} />`;
    case 'step': return html`<${Step} s=${item.step} />`;
    case 'todo': return html`<${Todo} item=${item} />`;
    case 'approval': return html`<${Approval} item=${item} />`;
    case 'question': return html`<${Question} item=${item} />`;
    case 'bar': return html`<div class=${'turn-bar' + (item.done ? ' turn-done' : '')}>${item.text}</div>`;
    case 'pending': return html`<${Pending} />`;
    default: return html`<${Card} item=${item} />`;
  }
}

// The chat follows new text only while you are at its end: scroll up and it
// stays where you are; come back down (or send a message) and it follows again.
let chatPinned = true;
el('chat').addEventListener('scroll', () => {
  const c = el('chat');
  chatPinned = c.scrollHeight - c.clientHeight - c.scrollTop < 60;
}, { passive: true });

const acpCommandsSig = signal([]);
const quickRepliesSig = signal([]);

function extractQuickRepliesFromText(txt) {
  const lines = String(txt || '').split('\n');
  const opts = [];
  let expectN = 1;
  for (const raw of lines) {
    let ln = raw.trim();
    if (ln.startsWith('- ') || ln.startsWith('* ') || ln.startsWith('• ')) {
      ln = ln.slice(2).trim();
    }
    const tag = `[${expectN}]`;
    if (ln.startsWith(tag)) {
      const label = ln.slice(tag.length).trim();
      if (label) {
        opts.push(label);
        expectN += 1;
      }
    }
  }
  return opts.length >= 2 ? opts : [];
}

function pickQuickReply(label) {
  quickRepliesSig.value = [];
  const ta = el('prompt-input');
  if (!ta) return;
  ta.value = label;
  autoGrow();
  sendPrompt();
}

function Chat() {
  const items = chatSig.value;
  const liveQR = quickRepliesSig.value;
  useEffect(() => {
    const c = el('chat');
    if (chatPinned) c.scrollTop = c.scrollHeight;
    renderMermaidBlocks(c);
  });
  let qrOpts = [];
  if (!turnRunningNow() && items.length) {
    // Only show quick replies when the last substantive message is from the assistant.
    let lastMsg = null;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.type === 'user' || it.type === 'assistant') { lastMsg = it; break; }
    }
    if (lastMsg && lastMsg.type === 'assistant') {
      qrOpts = liveQR.length ? liveQR : extractQuickRepliesFromText(lastMsg.raw || lastMsg.text || '');
    }
  }
  return html`${items.map((item) => html`<${ChatItem} key=${item.id} item=${item} />`)}${qrOpts.length ? html`<div class="qr-bar" role="group" aria-label="Quick replies">
    ${qrOpts.map((opt, idx) => html`<button type="button" key=${idx} class="qr-btn" onClick=${() => pickQuickReply(opt)}><span class="qr-num">${idx + 1}</span><span>${opt}</span></button>`)}
    <button type="button" class="qr-btn other" onClick=${() => { const ta = el('prompt-input'); if (ta) ta.focus(); }}>Other…</button>
  </div>` : null}`;
}

renderUI(html`<${Chat} />`, el('chat'));

// Thinking and tool calls: one collapsed "Worked" group per run of steps
// (Web UI setting web_collapse, on by default).
function addWork(step, ts) {
  step.key = ++chatSeq;
  if (!state.collapse) {
    chatAdd({ type: 'step', step });
    return;
  }
  // Opening a "Worked" group shows one line per step: Bash calls and diffs,
  // open by default inline, start closed here too.
  step.open = false;
  const t = ts || Date.now();
  const cur = state.workId && chatSig.value.find((i) => i.id === state.workId);
  if (!cur) {
    state.workId = chatAdd({ type: 'work', steps: [step], t0: t, t1: t, live: document.body.classList.contains('turn-running') });
  } else {
    chatUpdate(cur.id, (i) => ({ ...i, steps: [...i.steps, step], t1: t }));
  }
}
function closeWork() {
  if (state.workId) chatUpdate(state.workId, (i) => (i.live ? { ...i, live: false } : i));
  state.workId = null;
}

function doneDiffHtml(body) {
  return body.split('\n').map((l) => {
    if (l.startsWith('+++') || l.startsWith('---') || l.startsWith('@@')) return `<div class="diff-line" style="font-weight:600;opacity:0.85;">${esc(l)}</div>`;
    if (l.startsWith('+')) return `<div class="diff-line diff-add">${esc(l)}</div>`;
    if (l.startsWith('-')) return `<div class="diff-line diff-del">${esc(l)}</div>`;
    return `<div class="diff-line">${esc(l)}</div>`;
  }).join('');
}

function renderEvent(ev) {
  if (ev.kind === 'text_delta') {
    hideThinking();
    state.streamedTurns[ev.turn] = true;
    if (state.liveId && state.liveTurn === ev.turn) {
      state.liveRaw += ev.message;
    } else {
      state.liveRaw = ev.message;
      state.liveTurn = ev.turn;
      state.liveId = chatAdd({ type: 'assistant', turn: ev.turn, html: '' });
    }
    const raw = state.liveRaw;
    chatUpdate(state.liveId, (i) => ({ ...i, html: renderMarkdown(raw) }));
    return;
  }
  if (ev.kind === 'text') {
    hideThinking();
    closeWork();
    if (!state.streamedTurns[ev.turn]) {
      chatAdd({ type: 'assistant', turn: ev.turn, html: renderMarkdown(ev.message) });
    }
    state.liveId = null;
    state.liveRaw = '';
    return;
  }
  state.liveId = null;
  state.liveRaw = '';
  if (ev.kind === 'user') {
    closeWork();
    if (state.pendingUser !== null) {
      if (state.pendingId) chatUpdate(state.pendingId, (i) => ({ ...i, ts: ev.ts_ms || i.ts, bar: { kind: 'rewind', turn: ev.turn } }));
      state.pendingUser = null;
      state.pendingId = null;
    } else {
      chatAdd({ type: 'user', text: ev.message, ts: ev.ts_ms || 0, bar: { kind: 'rewind', turn: ev.turn } });
      // Prompt originated from CLI or another connected client: start live thinking indicator.
      showThinking();
    }
  } else if (ev.kind === 'session_archived' || ev.kind === 'session_unarchived') {
    loadSessions();
  } else if (ev.kind === 'session_deleted') {
    if (state.sid) newSession();
    else loadSessions();
  } else if (ev.kind === 'mode_changed') {
    if (ev.message) {
      state.sessMeta = { ...(state.sessMeta || {}), mode: ev.message };
      syncComposerOpts();
    }
  } else if (ev.kind === 'thinking') {
    hideThinking();
    addWork({ cls: '', open: false, summary: 'Thinking', pre: ev.message }, ev.ts_ms);
  } else if (ev.kind === 'tool_start') {
    hideThinking();
    const msg = String(ev.message || '');
    const name = msg.split(/\s/, 1)[0];
    const bi = name === 'Bash' ? bashInput(msg) : null;
    let step;
    if (bi) {
      step = { cls: 'tool-card', open: true, bash: { ...bi, out: null } };
    } else {
      let input = {};
      try { input = JSON.parse(msg.slice(name.length).trim() || '{}'); } catch (_) { input = null; }
      const diff = renderEditDiff(msg);
      step = { cls: 'tool-card', open: !!diff, tool: { name, input, raw: msg, diff, out: null } };
    }
    addWork(step, ev.ts_ms);
    toolWaiting.push({ name, key: step.key });
  } else if (ev.kind === 'tool_done') {
    if (/^(Bash|TaskStop)\b/.test(String(ev.message || ''))) loadTasksSoon();
    const rawMsg = String(ev.message || '');
    const isErr = rawMsg.includes('error:') || rawMsg.includes('exit ');
    const arrow = rawMsg.indexOf(' -> ');
    const name = arrow >= 0 ? rawMsg.slice(0, arrow).trim() : rawMsg.split(/\s/, 1)[0];
    const out = arrow >= 0 ? rawMsg.slice(arrow + 4) : '';
    const wi = toolWaiting.findIndex((w) => w.name === name);
    if (wi >= 0) {
      const { key } = toolWaiting.splice(wi, 1)[0];
      const first = out.split('\n')[0];
      updateStep(key, (st) => {
        if (st.bash) {
          const err = /^error:|\bexit(ed)? (code )?[1-9]/.test(first) || /\n\[?exit(ed)? (code |status )?[1-9]\d*\]?\s*$/.test(out);
          return { ...st, bash: { ...st.bash, out, err } };
        }
        const err = /^(error|Error)\b|^error:/.test(first);
        const hasDiff = out.includes('\n--- a/') || out.includes('\n+++ b/');
        return { ...st, tool: { ...st.tool, out, err, diff: hasDiff ? doneDiffHtml(out) : st.tool.diff } };
      });
      return;
    }
    // A result with no start seen (a session opened mid-turn).
    const cls = `tool-card ${isErr ? 'tool-err' : 'tool-ok'}`;
    const summary = toolSummary(rawMsg, isErr ? '✕' : '✓');
    if (rawMsg.includes('\n--- a/') || rawMsg.includes('\n+++ b/')) {
      addWork({ cls, open: true, summary, diff: doneDiffHtml(out || rawMsg) }, ev.ts_ms);
    } else {
      addWork({ cls, open: false, summary, pre: rawMsg }, ev.ts_ms);
    }
  } else if (ev.kind === 'file_changes') {
    // The files a Bash command changed, each diffed like an Edit.
    const msg = String(ev.message || '');
    const heads = msg.split('\n').filter((l) => /^(Updated|Created|Deleted) /.test(l));
    const summary = heads.length === 1 ? heads[0] : `Changed ${heads.length} files: ${heads.map((h) => h.split(' ')[1]).join(', ')}`;
    addWork({ cls: 'tool-card tool-ok', open: true, summary: esc(summary), diff: doneDiffHtml(msg) }, ev.ts_ms);
  } else if (ev.kind === 'approval_required') {
    hideThinking();
    let ap = {};
    try { ap = JSON.parse(ev.message); } catch (_) {}
    chatAdd({ type: 'approval', ap, raw: ev.message, result: null });
  } else if (ev.kind === 'question_required') {
    hideThinking();
    let qr = {};
    try { qr = JSON.parse(ev.message); } catch (_) {}
    chatAdd({ type: 'question', qr, result: null });
  } else if (ev.kind === 'error' || ev.kind === 'policy_denied') {
    hideThinking();
    chatNote(`[${ev.kind}] ${ev.message}`, 'card-err');
  } else if (ev.kind === 'policy_hint') {
    chatAdd({ type: 'card', label: '◆ Tool Hint:', color: 'var(--warn)', text: ev.message });
  } else if (ev.kind === 'user_steer') {
    if (state.pendingUser !== null) {
      if (state.pendingId) chatUpdate(state.pendingId, (i) => ({ ...i, bar: { kind: 'steer', turn: ev.turn } }));
      state.pendingUser = null;
      state.pendingId = null;
    } else {
      chatAdd({ type: 'user', text: ev.message, ts: ev.ts_ms || 0, bar: { kind: 'steer', turn: ev.turn } });
    }
  } else if (ev.kind === 'subagent_start' || ev.kind === 'subagent_done') {
    const m = String(ev.message || '');
    const sm = /^\[([^\]]*)\]\s*/.exec(m);
    const body = sm ? m.slice(sm[0].length) : m;
    chatAdd({ type: 'card', icon: ICONS.agent, fold: ev.kind === 'subagent_start' ? `Subagent started: ${singleLine(body, 80)}` : 'Subagent finished', text: ev.kind === 'subagent_start' ? body : m });
    noteSubagent(ev);
  } else if (ev.kind === 'agent_msg') {
    const m = String(ev.message || '');
    const am = /^\[Incoming message from (?:agent )?([^\]]*)\]:?\s*/.exec(m);
    chatAdd({ type: 'card', icon: svg(15, '<path d="M3.75 5.25h12.5v8.5h-7.5l-3.5 3v-3h-1.5z"/>'), fold: am ? `Incoming message from ${am[1]}` : 'Incoming message', text: am ? m.slice(am[0].length) : m });
    if (state.pane && activeTab() && activeTab().kind === 'team') loadTeamPanel();
  } else if (ev.kind === 'bg_done') {
    const m = String(ev.message || '');
    const bm = /^(bg-\d+) finished \(([^)]*)\)/.exec(m);
    chatAdd({ type: 'card', icon: ICONS.term, fold: bm ? `Background task ${bm[1]} finished (${bm[2]})` : 'Background task finished', text: m });
    loadTasksSoon();
  } else if (ev.kind === 'tool_progress') {
    showThinking();
  } else if (ev.kind === 'compacted') {
    chatAdd({ type: 'card', label: '✻ Compacted:', color: 'var(--muted)', text: ev.message });
  } else if (ev.kind === 'login') {
    chatAdd({ type: 'card', label: '✳ Login:', color: 'var(--muted)', text: ev.message });
  } else if (ev.kind === 'llm_retry') {
    chatAdd({ type: 'card', label: '↻ Retry:', color: '#f2cc60', text: ev.message });
    showThinking();
  } else if (ev.kind === 'usage_update') {
    try {
      const u = JSON.parse(ev.message || '{}');
      if (u && typeof u.used === 'number' && u.used > 0) {
        usageSig.value = { ...usageSig.value, input: u.used };
      }
    } catch (_) {}
  } else if (ev.kind === 'acp_commands') {
    try {
      const xs = JSON.parse(ev.message || '[]');
      if (Array.isArray(xs)) {
        acpCommandsSig.value = xs
          .filter((c) => c && c.name)
          .map((c) => ({ name: c.name.startsWith('/') ? c.name : `/${c.name}`, desc: c.description || 'ACP command', needsArg: true }));
      }
    } catch (_) {}
  } else if (ev.kind === 'quick_replies') {
    try {
      const xs = JSON.parse(ev.message || '[]');
      if (Array.isArray(xs) && xs.length >= 2) quickRepliesSig.value = xs;
    } catch (_) {}
  } else if (ev.kind === 'todo_update') {
    let steps = [];
    try { steps = JSON.parse(ev.message || '[]'); } catch (_) {}
    const ex = chatSig.value.find((i) => i.type === 'todo');
    if (!Array.isArray(steps) || !steps.length) {
      if (ex) chatRemove((i) => i === ex);
    } else if (ex) {
      // Keep the card's id (and open state) and move it to the end.
      chatSig.value = [...chatSig.value.filter((i) => i !== ex), { ...ex, steps, live: turnRunningNow() }];
    } else {
      chatAdd({ type: 'todo', steps, live: turnRunningNow() });
    }
  } else if (ev.kind === 'turn_done' || ev.kind === 'canceled' || ev.kind === 'done') {
    loadTasksSoon();
    hideThinking();
    setTurnRunning(false);
    if (ev.kind !== 'done' && thinkStartMs > 0) {
      const secs = Math.max(1, Math.floor((Date.now() - thinkStartMs) / 1000));
      const doneAt = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      const label = ev.kind === 'canceled' ? `Canceled after ${secs}s` : `${pastTenseWord(thinkWordCur)} for ${secs}s`;
      chatAdd({ type: 'bar', text: `${label} · done ${doneAt}`, done: true });
      thinkStartMs = 0;
    } else if (ev.kind === 'done') {
      thinkStartMs = 0;
    }
    closeWork();
    loadSessions();
  }
}

async function decideApproval(itemId, ap, allow, always) {
  const r = await api(`/sessions/${encodeURIComponent(state.sid)}/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: ap.id, allow, always, tool: ap.tool || '' }),
  });
  if (r.ok) {
    const result = allow ? (always ? 'Allowed for session' : 'Allowed') : 'Denied';
    chatUpdate(itemId, (i) => ({ ...i, result }));
  }
}

async function submitQuestionCard(itemId, qid, declined, btn) {
  const card = btn ? btn.closest('.approval-card') : null;
  const answers = {};
  if (!declined && card) {
    card.querySelectorAll('[data-qi]').forEach((block) => {
      const qi = block.dataset.qi;
      const otherEl = block.querySelector('.ask-other-input');
      const otherVal = otherEl ? otherEl.value.trim() : '';
      if (otherVal) {
        answers[qi] = otherVal;
      } else {
        const checked = Array.from(block.querySelectorAll('input:checked')).map((e) => e.value);
        if (checked.length > 0) answers[qi] = checked.join(', ');
      }
    });
  }
  const r = await api(`/sessions/${encodeURIComponent(state.sid)}/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: qid, declined, answers }),
  });
  if (r.ok) {
    const result = declined ? 'Declined' : Object.values(answers).join(' · ') || 'Submitted';
    chatUpdate(itemId, (i) => ({ ...i, result }));
  }
}

async function rewindTurn(turn) {
  if (!state.sid || !(turn > 0)) return;
  const url = `/sessions/${encodeURIComponent(state.sid)}/rewind`;
  const post = (extra) => api(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target_turn: turn, restore_files: true, ...extra }),
  });
  // Ask the server what the rewind does first: it refuses a turn whose
  // position no longer matches, and lists the files it would put back.
  const plan = await post({ dry_run: true });
  if (!plan.ok) {
    chatNote(`✕ Rewind refused: ${(plan.data && plan.data.error) || 'unknown error'}`);
    return;
  }
  const p = plan.data || {};
  const files = p.files || [];
  let msg = `The conversation goes back to before turn ${turn}` + (p.prompt ? ` ("${p.prompt}")` : '') + `, dropping ${p.messages_dropped || 0} messages.`;
  if (p.from_compacted) msg += '\nThis turn was compacted; its messages come back from the session history.';
  if (files.length) {
    const shown = files.slice(0, 20).map((f) => `  ${f}`).join('\n');
    msg += `\n\nThese ${files.length} files go back to how they were:\n${shown}` + (files.length > 20 ? `\n  and ${files.length - 20} more` : '');
  } else {
    msg += '\n\nNo files change.';
  }
  msg += '\n\nThis cannot be undone.';
  const ok = await uiDialog({ title: 'Rewind to here?', message: msg, okLabel: 'Rewind', danger: true });
  if (!ok) return;
  const r = await post({});
  if (r.ok) {
    chatNote(`↺ Rewound to turn ${turn} (files restored: ${r.data.files_restored})`);
    if (state.pane) refreshTree();
  } else {
    chatNote(`✕ Rewind failed: ${(r.data && r.data.error) || 'unknown error'}`);
  }
}

const WEB_SLASH_CMDS = [
  { name: '/ask', desc: 'Switch to ask mode (prompt before edits and shell)' },
  { name: '/plan', desc: 'Switch to read-only plan mode' },
  { name: '/edit', desc: 'Switch to edit mode (allows edits and shell)' },
  { name: '/rename', desc: 'Rename this session (/rename <name>)', needsArg: true },
  { name: '/project', desc: "Show this session's project, or rename it (/project rename <name>)" },
  { name: '/msg', desc: 'Message another agent session (/msg <name|id|*> <text>)', needsArg: true },
  { name: '/compact', desc: 'Compact conversation context now (/compact [focus])' },
  { name: '/context', desc: 'Show context window token breakdown vs budget' },
  { name: '/memory', desc: 'Inspect or clear persistent project memory (/memory [show|clear])' },
  { name: '/model', desc: 'Switch active model live (/model <name>)', needsArg: true },
  { name: '/clear', desc: 'Start a new session with empty context (alias: /new)' },
  { name: '/new', desc: 'Start a new session with empty context (alias for /clear)' },
  { name: '/rewind', desc: 'Rewind to an earlier turn (/rewind <turn>)', needsArg: true },
  { name: '/plugins', desc: 'Open Settings at Plugins' },
  { name: '/export', desc: 'Download this conversation as Markdown' },
  { name: '/help', desc: 'Show slash commands and shortcuts' },
];
let slashSel = 0;
let slashMatches = [];
let pendingImages = [];

function renderAttachBar() {
  const bar = el('attach-bar');
  if (!bar) return;
  if (!pendingImages.length) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  bar.hidden = false;
  bar.innerHTML = pendingImages
    .map(
      (img, idx) =>
        `<span class="attach-chip"><img src="${img.preview}" alt=""/>` +
        `<span>[Image #${idx + 1}]</span>` +
        `<button onclick="removePendingImage(${idx})" title="Remove">×</button></span>`
    )
    .join('');
}

function removePendingImage(idx) {
  pendingImages.splice(idx, 1);
  renderAttachBar();
}

function addImageFiles(fileList) {
  if (!fileList) return;
  for (const f of Array.from(fileList)) {
    if (!f || !String(f.type || '').startsWith('image/')) continue;
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result || '');
      const comma = url.indexOf(',');
      if (comma < 0) return;
      const b64 = url.slice(comma + 1);
      pendingImages.push({
        name: f.name || 'image.png',
        media_type: f.type || 'image/png',
        data: b64,
        preview: url,
      });
      renderAttachBar();
    };
    reader.readAsDataURL(f);
  }
}

let slashQuery = '';

function updateSlashMenu() {
  const ta = el('prompt-input');
  const menu = el('slash-menu');
  if (!ta || !menu) return;
  const val = ta.value;
  if (!val.startsWith('/') || val.includes(' ') || val.includes('\n')) {
    slashMatches = [];
    slashQuery = '';
    menu.hidden = true;
    return;
  }
  const q = val.toLowerCase();
  const seenNames = new Set(WEB_SLASH_CMDS.map((c) => c.name.toLowerCase()));
  const extraAcp = acpCommandsSig.value.filter((c) => !seenNames.has(c.name.toLowerCase()));
  const allCmds = extraAcp.length ? [...WEB_SLASH_CMDS, ...extraAcp] : WEB_SLASH_CMDS;
  if (q === '/') {
    slashMatches = allCmds.slice();
  } else {
    // Prefer exact & prefix command-name matches so `/context` never matches `/compact` or `/clear` via description.
    const prefix = allCmds.filter((c) => c.name.toLowerCase().startsWith(q));
    if (prefix.length) {
      prefix.sort((a, b) => (a.name.toLowerCase() === q ? -1 : b.name.toLowerCase() === q ? 1 : 0));
      slashMatches = prefix;
    } else {
      const needle = q.slice(1);
      slashMatches = allCmds.filter(
        (c) => c.name.toLowerCase().includes(needle) || c.desc.toLowerCase().includes(needle)
      );
    }
  }
  if (!slashMatches.length) {
    menu.hidden = true;
    return;
  }
  if (q !== slashQuery || slashSel >= slashMatches.length) {
    slashSel = 0;
    slashQuery = q;
  }
  menu.hidden = false;
  menu.innerHTML = slashMatches
    .map(
      (c, i) =>
        `<div class="slash-item ${i === slashSel ? 'active' : ''}" onmousedown="event.preventDefault();pickSlashCmd(${i})">` +
        `<span class="slash-name">${esc(c.name)}</span><span class="slash-desc">${esc(c.desc)}</span></div>`
    )
    .join('');
}

function pickSlashCmd(idx) {
  const c = slashMatches[idx];
  const ta = el('prompt-input');
  if (!c || !ta) return;
  if (c.needsArg) {
    ta.value = `${c.name} `;
    autoGrow();
    updateSlashMenu();
    ta.focus();
  } else {
    ta.value = c.name;
    updateSlashMenu();
    sendPrompt();
  }
}

async function exportSession() {
  if (!state.sid) return;
  window.location.href = `/sessions/${encodeURIComponent(state.sid)}/export`;
}

async function handleWebSlash(txt) {
  if (txt === '/plan' || txt === '/edit' || txt === '/ask') {
    await setSessionMode(txt.slice(1));
    return true;
  }
  if (txt.startsWith('/rename ')) {
    const sid = await ensureSession(false);
    const name = txt.slice(8).trim();
    if (sid && name) {
      const r = await api(`/sessions/${encodeURIComponent(sid)}/rename`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      chatNote(r.ok ? `✓ Renamed session to "${name}".` : `✕ Rename failed: ${(r.data && r.data.error) || ''}`);
      if (r.ok) await loadSessions();
    }
    return true;
  }
  if (txt.startsWith('/msg ')) {
    const sid = await ensureSession(false);
    const rest = txt.slice(5).trim();
    const sp = rest.indexOf(' ');
    if (sid && sp > 0) {
      const to = rest.slice(0, sp).trim();
      const message = rest.slice(sp + 1).trim();
      const r = await api(`/sessions/${encodeURIComponent(sid)}/message_agent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to, message, wake: true }),
      });
      chatNote(r.ok ? `⇄ ${(r.data && r.data.result) || 'Message delivered'}` : `✕ ${(r.data && r.data.error) || 'Delivery failed'}`);
    }
    return true;
  }
  if (txt === '/compact' || txt.startsWith('/compact ')) {
    if (state.sid) {
      const instructions = txt.slice(8).trim();
      const r = await api(`/sessions/${encodeURIComponent(state.sid)}/compact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instructions }),
      });
      chatNote(r.ok
        ? `✓ Compacted context: ${r.data.before_tokens}t → ${r.data.after_tokens}t (${r.data.messages_before} → ${r.data.messages_after} msgs)`
        : `✕ Compact failed: ${(r.data && r.data.error) || ''}`);
    }
    return true;
  }
  if (txt === '/context') {
    if (state.sid) {
      const r = await api(`/sessions/${encodeURIComponent(state.sid)}/context`);
      const d = {};
      if (r.ok) {
        const c = r.data;
        const fmtK = (n) => {
          if (n >= 1000000) return (n % 1000000 === 0 ? `${n / 1000000}M` : `${(n / 1000000).toFixed(1).replace(/\.0$/, '')}M`);
          if (n >= 1000) return (n % 1000 === 0 ? `${n / 1000}k` : `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`);
          return String(n);
        };
        const denom = c.budget_tokens > 0 ? c.budget_tokens : Math.max(c.total_tokens || 1, 1);
        const fmtPct = (p) => {
          if (!p) return '0%';
          const t = Math.floor((p * 1000) / denom);
          if (t === 0) return '<0.1%';
          if (t < 10) return `0.${t}%`;
          return `${Math.round((p * 100) / denom)}%`;
        };
        const msgsAll = (c.messages_tokens || 0) + (c.tool_results_tokens || 0) + (c.images_tokens || 0);
        const cats = [
          { label: 'System prompt', tok: c.system_prompt_tokens || 0, color: '#9ca3af', show: true },
          { label: 'System tools', tok: c.system_tools_tokens || 0, color: '#8294b0', show: true },
          { label: 'MCP tools', tok: c.mcp_tools_tokens || 0, color: '#56d4dd', show: (c.mcp_tools_tokens || 0) > 0 },
          { label: 'MCP server instructions', tok: c.mcp_instructions_tokens || 0, color: '#6bbf8a', show: (c.mcp_instructions_tokens || 0) > 0 },
          { label: 'Memory files', tok: c.memory_files_tokens || 0, color: '#d97757', show: (c.memory_files_tokens || 0) > 0 },
          { label: 'Skills', tok: c.skills_tokens || 0, color: '#f2cc60', show: (c.skills_tokens || 0) > 0 },
          { label: `Messages (${c.message_count || 0})`, tok: msgsAll, color: '#a6b0f6', show: true },
        ];
        const bufCells = c.auto_compact_enabled && c.autocompact_buffer_tokens > 0
          ? Math.max(1, Math.min(20, Math.round((c.autocompact_buffer_tokens * 100) / denom)))
          : 0;
        const maxUsed = 100 - bufCells;
        const cells = [];
        for (const cat of cats) {
          if (cat.tok <= 0 || cells.length >= maxUsed) continue;
          const cnt = Math.max(1, Math.round((cat.tok * 100) / denom));
          for (let i = 0; i < cnt && cells.length < maxUsed; i++) {
            cells.push(`<span style="color:${cat.color}">⛁</span>`);
          }
        }
        while (cells.length < maxUsed) cells.push('<span style="color:var(--muted)">⛶</span>');
        while (cells.length < 100) cells.push('<span style="color:var(--muted)">⛝</span>');
        const gridRows = [];
        for (let rIdx = 0; rIdx < 10; rIdx++) gridRows.push(cells.slice(rIdx * 10, rIdx * 10 + 10).join(' '));
        const legendRows = [
          `<div style="font-weight:600">${esc(state.serverModel || state.draftModel || 'model')}</div>`,
          `<div style="color:var(--muted);margin-bottom:6px">${c.budget_tokens > 0 ? `${fmtK(c.total_tokens)}/${fmtK(c.budget_tokens)} tokens (${c.percent_used}%)` : `${fmtK(c.total_tokens)} tokens (auto-compact disabled)`}</div>`,
          `<div style="color:var(--muted)">Estimated tokens by category</div>`,
          ...cats.filter((x) => x.show).map((x) => `<div><span style="color:${x.color}">⛁</span> ${esc(x.label)}: ${fmtK(x.tok)} <span style="color:var(--muted)">(${fmtPct(x.tok)})</span></div>`),
        ];
        if (c.budget_tokens > 0) {
          legendRows.push(`<div style="color:var(--muted)">⛶ Free space: ${fmtK(c.free_tokens || 0)} (${fmtPct(c.free_tokens || 0)})</div>`);
          if (c.auto_compact_enabled && c.autocompact_buffer_tokens > 0) {
            legendRows.push(`<div style="color:var(--muted)">⛝ Autocompact buffer: ${fmtK(c.autocompact_buffer_tokens)} (${fmtPct(c.autocompact_buffer_tokens)})</div>`);
          }
        }
        const treeHtml = (title, items, approx) => {
          if (!items || !items.length) return '';
          const rows = items.map((it, idx) =>
            `<div><span style="color:var(--muted)">${idx + 1 === items.length ? '└' : '├'}</span> ${esc(it.name)}: <span style="color:var(--muted)">${approx ? '~' : ''}${fmtK(it.tokens)} tokens</span></div>`
          ).join('');
          return `<div style="margin-top:8px"><strong>${esc(title)}</strong><div style="font-family:var(--mono);font-size:12px;margin-top:2px">${rows}</div></div>`;
        };
        d.html =
          `<div style="font-weight:600;margin-bottom:6px">Context usage</div>` +
          `<div style="display:flex;gap:18px;align-items:flex-start;flex-wrap:wrap;font-family:var(--mono);font-size:12px;line-height:1.45">` +
          `<div style="white-space:pre">${gridRows.join('\n')}</div>` +
          `<div>${legendRows.join('')}</div>` +
          `</div>` +
          `<div style="margin-top:8px;font-size:12px"><strong>Auto-compact window:</strong> <span style="color:var(--muted)">${c.auto_compact_enabled && c.budget_tokens > 0 ? `auto (${fmtK(c.budget_tokens)} tokens)` : 'disabled'}</span></div>` +
          treeHtml(`System tools (${(c.system_tool_items || []).length})`, c.system_tool_items, true) +
          treeHtml('MCP tools', c.mcp_tool_items, false) +
          treeHtml('Memory files', c.memory_file_items, true) +
          treeHtml('Skills', c.skill_items, true);
      } else {
        d.text = '✕ Failed to read context breakdown';
      }
      chatAdd({ type: 'card', cls: '', html: d.html, text: d.text });
    }
    return true;
  }
  if (txt.startsWith('/model ')) {
    const model = txt.slice(7).trim();
    if (model) {
      const ok = await pickModel(model, '');
      if (ok && state.sid) chatNote(`✓ Switched this session to ${modelSig.value}`);
    }
    return true;
  }
  if (txt === '/plugins') {
    openPluginsDrawer();
    return true;
  }
  if (txt === '/export') {
    await exportSession();
    return true;
  }
  if (txt === '/clear' || txt === '/new') {
    await newSession();
    return true;
  }
  if (txt.startsWith('/rewind')) {
    const t = parseInt(txt.slice(7).trim(), 10);
    if (!(t > 0)) { chatNote('Usage: /rewind <turn> (hover a message for its rewind button)'); return true; }
    await rewindTurn(t);
    return true;
  }
  if (txt === '/help') {
    const html = WEB_SLASH_CMDS.map((c) => `<div style="padding:4px 0;"><code>${esc(c.name)}</code> — ${esc(c.desc)}</div>`).join('');
    if (!state.sid) {
      el('drawer').classList.add('open');
      el('drawer-body').innerHTML = html;
      return true;
    }
    chatNoteHtml(html);
    return true;
  }
  // Fall back to unified Ambient `cmd:*` dispatch (covers `/diff`, `/status`, and any plugin `/command`).
  const sid = await ensureSession(false);
  if (sid) {
    const r = await api(`/sessions/${encodeURIComponent(sid)}/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: txt }),
    });
    if (r.ok && r.data && r.data.handled) {
      const res = r.data.result || {};
      if (res.output) {
        chatNoteHtml(`<pre style="margin:0;white-space:pre-wrap;">${esc(res.output)}</pre>`, res.ok === false ? 'card-err' : '');
      }
      if (res.mode) setModeBadge(res.mode);
      if (res.clear_chat) chatClear();
      if (txt.startsWith('/project')) loadProjects();
      await refreshHealth();
      return true;
    }
  }
  return false;
}

function scrollChatToBottom() {
  const chat = el('chat');
  if (!chat) return;
  chatPinned = true;
  chat.scrollTop = chat.scrollHeight;
  requestAnimationFrame(() => {
    chat.scrollTop = chat.scrollHeight;
  });
}

async function sendPrompt() {
  quickRepliesSig.value = [];
  const ta = el('prompt-input');
  const typed = ta.value.trim();
  const imgs = pendingImages.slice();
  const hasCtx = ctx.comments.length || ctx.quotes.length;
  if (!typed && !imgs.length && !hasCtx) return;
  const extra = typed.startsWith('/') && !hasCtx ? '' : takeCtxText();
  const txt = [typed, extra].filter(Boolean).join('\n\n');
  ta.value = '';
  autoGrow();
  pendingImages = [];
  renderAttachBar();
  updateSlashMenu();

  if (txt.startsWith('/') && !imgs.length && (await handleWebSlash(txt))) {
    scrollChatToBottom();
    return;
  }
  const sid = await ensureSession(true);
  if (!sid) {
    // Nothing was sent: what was typed goes back, before anything typed since.
    ta.value = [txt, ta.value].filter(Boolean).join('\n');
    autoGrow();
    pendingImages = imgs.concat(pendingImages);
    renderAttachBar();
    return;
  }
  try {
    sessionStorage.removeItem(draftKey('new'));
    sessionStorage.removeItem(draftKey(sid));
  } catch (_) {}

  const imgTags = imgs.map((_, i) => `[Image #${i + 1}]`).join(' ');
  const userText = [imgTags, txt].filter(Boolean).join(' ');
  const userId = chatAdd({ type: 'user', text: imgs.length ? txt : userText, imgs: imgs.length ? imgs.map((im) => im.preview || `data:${im.media_type};base64,${im.data}`) : null, ts: Date.now(), bar: { kind: 'sending' } });
  state.pendingUser = userText;
  state.pendingId = userId;
  showThinking();

  const payload = {
    prompt: txt,
    images: imgs.map((im) => ({ media_type: im.media_type, data: im.data })),
  };
  const res = await api(`/sessions/${encodeURIComponent(sid)}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    hideThinking();
    setTurnRunning(false);
    const errMsg = (res.data && res.data.error) || '';
    chatUpdate(userId, (i) => ({ ...i, bar: { kind: 'failed', error: errMsg } }));
    state.pendingUser = null;
    state.pendingId = null;
  }
}

async function cancelRun() {
  const sid = state.sid;
  if (!sid) return;
  await api(`/sessions/${encodeURIComponent(sid)}/cancel`, { method: 'POST' });
  // Stop always ends the spinner: if the server has no turn running (it
  // restarted, or the turn already ended), this page was out of date.
  setTimeout(async () => {
    if (state.sid !== sid) return;
    const r = await api(`/sessions/${encodeURIComponent(sid)}`);
    if (state.sid === sid && r.ok && r.data.status !== 'running') {
      hideThinking();
      setTurnRunning(false);
      resyncSession(sid);
    }
  }, 1500);
}

// Settings: a large dialog with a page list on the left and, on the right,
// the page's settings in grouped cards. Values come from the server
// (GET /web/settings: the "Web UI" tab of /config) and are saved to
// ~/.hxo/config.json.
const SETTINGS_PAGES = [
  { id: 'general', label: 'General', sub: 'How conversations are shown, and where terminals publish their sessions.' },
  { id: 'profile', label: 'Profile', sub: 'Your first name and time zone, saved on this server.' },
  { id: 'appearance', label: 'Appearance', sub: 'Colors of the Web UI.' },
  { id: 'plugins', label: 'Plugins', sub: 'Ambient plugins of this server. A change applies at once, with no restart.' },
  { id: 'access', label: 'Access', sub: 'How this browser is signed in to the server.' },
  { id: 'mcp', label: 'MCP servers', sub: 'The MCP servers the hub\'s catalog gives every connected computer, and their versions.' },
  { id: 'notifications', label: 'Notifications', sub: 'Alerts on this device when a conversation finishes or waits for you, and the count on the app icon.' },
  { id: 'updates', label: 'Updates', sub: 'The hxo this server runs, and newer builds from GitHub releases.' },
  { id: 'conversation', label: 'This conversation', sub: 'Actions for the open conversation.', needsSession: true },
];
// Words for the stored values, per setting.
const SETTING_CHOICE_LABELS = {
  web_collapse: { true: 'Grouped', false: 'Inline' },
  file_links: { true: 'On', false: 'Off' },
  archive_closes_terminals: { true: 'On', false: 'Off' },
  allow_remote_terminal: { true: 'On', false: 'Off' },
  remote_control: { off: 'Off', local: 'This computer' },
};
const SETTING_TITLES = { remote_control: 'Publish to', mcp_update: 'MCP catalog', archive_closes_terminals: 'Archive closes terminals', allow_remote_terminal: 'Remote terminal' };
const SETTING_HELP = {
  mcp_update: 'Auto: starts, swaps and stops servers as the hub\'s catalog says. Notify: only says what would change (Apply below applies it). Off: ignores the catalog.',
  file_links: 'File names in replies link to their files: a click opens them here, and in the terminal a Cmd or Ctrl click opens them. Shared with the terminal (/config). Reload to relink the open conversation.',
  archive_closes_terminals: 'On: archiving a session cleanly exits attached hxo terminals. Off: attached terminals stay open with a notice. Shared with the terminal (/config).',
  allow_remote_terminal: 'On: allow opening interactive shell terminals on this computer from the Web UI / hub. Off: block remote terminal creation. Shared with /terminal on|off and --allow-terminal / --no-terminal.',
  web_collapse: 'Grouped folds thinking and tool calls under one "Worked" line per turn; Inline shows each one. Reload to regroup the open conversation.',
  remote_control: 'Off: each terminal serves its own Web UI. This computer: terminals publish their sessions to the daemon here, so one Web UI shows them all. Applies to terminals started after the change.',
};
let settingsPage = 'general';
let settingsData = null;

function ensureSettingsModal() {
  let m = el('settings-modal');
  if (m) return m;
  m = document.createElement('div');
  m.id = 'settings-modal';
  m.className = 'settings-modal';
  m.addEventListener('click', (e) => { if (e.target === m) closeSettings(); });
  m.innerHTML = '<div class="settings-card" role="dialog" aria-modal="true" aria-label="Settings">' +
    '<nav class="settings-nav" id="settings-nav"></nav>' +
    '<section class="settings-main"><button class="icon-btn settings-x" title="Close (Esc)" aria-label="Close" onclick="closeSettings()"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg></button><div id="settings-page"></div></section></div>';
  document.body.appendChild(m);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && m.classList.contains('open')) closeSettings(); });
  return m;
}

function closeSettings() { const m = el('settings-modal'); if (m) m.classList.remove('open'); }

async function openSettings(page) {
  const m = ensureSettingsModal();
  if (page) settingsPage = page;
  m.classList.add('open');
  const r = await api('/web/settings');
  settingsData = r.ok ? r.data : null;
  renderSettings();
}

// Settings, Profile: the first name and time zone from the first setup
// (GET/POST /user), with this server's clock beside yours.
async function loadSettingsProfile() {
  const r = await api('/user');
  const host = el('set-profile');
  if (!host || settingsPage !== 'profile') return;
  if (!r.ok || !r.data) { host.innerHTML = '<p class="set-sub">Could not load your profile from the server.</p>'; return; }
  const info = r.data;
  const sys = info.system || {};
  let zoneVal = info.time_zone || browserTimeZone();
  const zones = timeZoneNames();
  if (!zones.includes(zoneVal)) zones.unshift(zoneVal);
  host.innerHTML = settingsGroup('You',
    settingsRow('First name', 'Hxo greets you with it.', `<input id="prof-name" class="set-input set-input-wide" maxlength="40" autocomplete="given-name" spellcheck="false"/>`) +
    settingsRow('Time zone', 'Times are read in this zone.', '<div id="prof-zone" class="ui-select-host set-select"></div>') +
    settingsRow('Clocks', '', '<div class="setup-clocks set-clocks">' +
      `<div><span class="setup-k">System time</span><span class="setup-v">${esc(clock12(sys.time))} ${esc(sys.abbreviation || '')}</span><span class="setup-z">${esc(sys.zone || 'UTC')}</span></div>` +
      '<div><span class="setup-k">Your time</span><span class="setup-v" id="prof-user-time"></span><span class="setup-z" id="prof-user-zone"></span></div></div>') +
    settingsRow('', '', '<span id="prof-msg" class="set-muted"></span><button class="btn btn-sm btn-accent" id="prof-save">Save</button>'));
  const nameIn = el('prof-name');
  nameIn.value = info.first_name || '';
  const showUser = () => {
    let t = '';
    let abbr = '';
    try {
      t = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: zoneVal });
      abbr = (new Intl.DateTimeFormat([], { timeZone: zoneVal, timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName') || {}).value || '';
    } catch (_) {}
    el('prof-user-time').textContent = `${t} ${abbr}`.trim();
    el('prof-user-zone').textContent = zoneVal;
  };
  uiSelect(el('prof-zone'), {
    options: zones.map((z) => ({ value: z, label: z.replace(/_/g, ' ') })),
    value: zoneVal, search: true, label: 'Time zone',
    onChange: (v) => { zoneVal = v; showUser(); },
  });
  showUser();
  el('prof-save').addEventListener('click', async () => {
    const msg = el('prof-msg');
    const res = await api('/user', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ first_name: nameIn.value.trim(), time_zone: zoneVal }),
    });
    if (!res.ok) {
      msg.textContent = (res.data && res.data.error) || 'Saving failed.';
      msg.classList.add('set-err');
      return;
    }
    msg.classList.remove('set-err');
    msg.textContent = 'Saved';
    userInfo = res.data;
    updateNewChatView();
  });
}

async function openSettingsDrawer() { await openSettings('general'); }
async function openPluginsDrawer() { await openSettings('plugins'); }

function settingsSeg(key, choices, value, disabled) {
  const labels = SETTING_CHOICE_LABELS[key] || {};
  const opts = choices.slice();
  if (value && !opts.includes(value)) opts.push(value);
  const seg = uiSeg(opts.map((c) => ({ label: labels[c] || c, on: c === value, onclick: disabled ? '' : `setWebSetting(${jsArg(key)},${jsArg(c)})` })));
  return disabled ? seg.replace('<div class="seg"', '<div class="seg seg-disabled" aria-disabled="true"').replace(/<button /g, '<button disabled ') : seg;
}

// What serves this Web UI (GET /web/settings role), shown in the corner of
// Settings: a hub only receives sessions, a daemon runs this computer's.
const SERVER_ROLES = {
  hub: { label: 'Hub mode', tip: 'This is a hub (hxo hub): computers publish their sessions here. Settings saved here apply to the hub, and daemon settings are set on each computer.' },
  daemon: { label: 'Daemon mode', tip: "This is a computer's daemon (hxo daemon): its terminals run their sessions here." },
  terminal: { label: 'Terminal', tip: "This is one terminal's own Web UI." },
};

function settingsRow(title, help, control) {
  return `<div class="set-row"><div class="set-text"><div class="set-title">${title}</div>${help ? `<div class="set-help">${help}</div>` : ''}</div><div class="set-ctl">${control}</div></div>`;
}

function settingsGroup(title, rows, note) {
  return `<h3 class="set-group-title">${title}</h3>${note ? `<p class="set-group-note">${note}</p>` : ''}<div class="set-group">${rows}</div>`;
}

// The bottom of the page list: what serves this Web UI (hub, daemon or
// terminal), and where settings are saved, with a button that copies the path.
function settingsNavFoot() {
  const d = settingsData || {};
  const role = SERVER_ROLES[d.role];
  const full = d.config_path || '';
  const shown = d.config_path_short || '~/.hxo/config.json';
  return '<div class="settings-nav-foot">' +
    (role ? `<span class="settings-role settings-role-${esc(d.role)}" title="${esc(role.tip)}">${esc(role.label)}</span>` : '') +
    `<div class="settings-saved"><span>Saved to</span><span class="settings-saved-file"><span class="settings-path" title="${esc(full || shown)}">${esc(shown)}</span>` +
    `<button class="icon-btn settings-copy" onclick="copyText(${esc(JSON.stringify(full || shown))}, this)" data-tip="Copy path" aria-label="Copy path">${ICONS.copy}</button></span></div>` +
    '</div>';
}

function renderSettings() {
  const pages = SETTINGS_PAGES.filter((p) => !p.needsSession || state.sid);
  if (!pages.find((p) => p.id === settingsPage)) settingsPage = 'general';
  el('settings-nav').innerHTML = '<div class="settings-nav-label">Settings</div>' +
    pages.map((p) => `<button class="${p.id === settingsPage ? 'on' : ''}" onclick="openSettings(${jsArg(p.id)})">${esc(p.label)}</button>`).join('') +
    settingsNavFoot();
  const pg = pages.find((p) => p.id === settingsPage);
  let body = `<h2 class="set-h">${esc(pg.label)}</h2><p class="set-sub">${esc(pg.sub)}</p>`;
  const byKey = {};
  for (const s of (settingsData && settingsData.settings) || []) byKey[s.key] = s;
  const row = (key) => {
    const s = byKey[key];
    if (!s) return '';
    const title = esc(SETTING_TITLES[key] || s.label) + (s.daemon_only ? ' <span class="set-badge">Daemon only</span>' : '');
    const help = s.disabled
      ? 'A hub publishes nowhere, so this does nothing here. Each computer sets its own: <code>hxo setup</code> or <code>/config</code> in a terminal there, or Settings in that computer\'s Web UI.'
      : esc(SETTING_HELP[key] || s.help);
    const r = settingsRow(title, help, settingsSeg(key, s.choices, s.value, s.disabled));
    return s.disabled ? r.replace('<div class="set-row">', '<div class="set-row set-row-disabled">') : r;
  };
  if (!settingsData && settingsPage !== 'appearance') body += '<p class="set-sub">Could not load settings from the server.</p>';
  if (settingsPage === 'general') {
    body += settingsGroup('Conversation display', row('web_collapse') + (byKey.file_links ? row('file_links') : '') + (byKey.archive_closes_terminals ? row('archive_closes_terminals') : '') + (byKey.allow_remote_terminal ? row('allow_remote_terminal') : ''));
    const rc = byKey.remote_control;
    if (rc) {
      const cur = rc.value && rc.value !== 'off' && rc.value !== 'local' ? rc.value : '';
      body += settingsGroup('Remote Control', row('remote_control') +
        settingsRow('A saved remote', 'Publish to a hub elsewhere instead, by the name you gave it with <code>hxo remote add</code>.',
          `<form class="set-inline" onsubmit="event.preventDefault(); const v=this.elements.rc.value.trim(); if (v) setWebSetting('remote_control', v);">` +
          `<input name="rc" class="set-input" placeholder="name" value="${esc(cur)}"/><button class="btn btn-sm">Use</button></form>`),
        'Each terminal runs its own sessions; with Remote Control on it also shows them in a hub\'s Web UI.');
    }
    // Any other Web UI setting the server adds.
    const rest = Object.keys(byKey).filter((k) => k !== 'web_collapse' && k !== 'file_links' && k !== 'archive_closes_terminals' && k !== 'allow_remote_terminal' && k !== 'remote_control' && k !== 'web_palette' && k !== 'mcp_update');
    if (rest.length) body += settingsGroup('Other', rest.map(row).join(''));
  } else if (settingsPage === 'appearance') {
    const pal = state.palette === 'light' ? 'light' : 'dark';
    body += settingsGroup('Palette', settingsRow('Light or dark', 'Saved for every window of this Web UI.',
      uiSeg([{ label: 'Light', on: pal === 'light', onclick: "setPalette('light')" }, { label: 'Dark', on: pal === 'dark', onclick: "setPalette('dark')" }])));
    body += settingsGroup('Theme', settingsRow('Theme plugin', 'The theme comes from a theme plugin; turn one on under Plugins.',
      '<button class="btn btn-sm" onclick="openSettings(\'plugins\')">Plugins</button>'));
  } else if (settingsPage === 'profile') {
    body += '<div id="set-profile"><p class="set-sub">Loading…</p></div>';
    loadSettingsProfile();
  } else if (settingsPage === 'plugins') {
    body += '<div id="set-plugins"><p class="set-sub">Loading…</p></div>';
    loadSettingsPlugins();
  } else if (settingsPage === 'access') {
    body += '<div id="set-passkeys"></div><div id="set-devices"></div>';
    loadPasskeys();
    loadDevices();
    body += settingsGroup('This browser', settingsRow('Sign out', 'Forget the access token in this browser. To come back, sign in with the token again (hxo daemon token on the machine running the server).',
      '<button class="btn btn-sm btn-danger" onclick="signOut()">Sign out</button>'));
  } else if (settingsPage === 'mcp') {
    // A hub runs no catalog server itself: each computer sets mcp_update.
    if (byKey.mcp_update && !byKey.mcp_update.disabled) body += settingsGroup('This computer', row('mcp_update'));
    body += '<div id="set-mcp"><p class="set-sub">Loading…</p></div>';
    loadMcpCatalog();
  } else if (settingsPage === 'notifications') {
    body += '<div id="set-push"><p class="set-sub">Loading…</p></div>';
    loadPushSettings();
  } else if (settingsPage === 'updates') {
    body += '<div id="set-updates"><p class="set-sub">Loading…</p></div>';
    loadUpdates();
  } else if (settingsPage === 'conversation') {
    body += settingsGroup('Export', settingsRow('Markdown', 'Download this conversation as a .md file.',
      '<button class="btn btn-sm" onclick="exportSession()">Export .md</button>'));
  }
  el('settings-page').innerHTML = body;
}

async function loadSettingsPlugins() {
  const [pr, st] = await Promise.all([api(`/profile${machineQuery()}`), api(`/plugins${machineQuery()}`)]);
  const host = el('set-plugins');
  if (!host || settingsPage !== 'plugins') return;
  const rows = (pr.ok && pr.data.plugins) || [];
  const mounted = (st.ok && st.data) || [];
  const on = rows.filter((r) => r.enabled).length;
  let html = settingsGroup(`Ambient plugins <span class="set-count">${on} of ${rows.length} on</span>`, rows.map((r) =>
    settingsRow(esc(r.name), '',
      uiSeg([{ label: 'On', on: r.enabled, onclick: `togglePlugin(${jsArg(r.name)},true)` }, { label: 'Off', on: !r.enabled, onclick: `togglePlugin(${jsArg(r.name)},false)` }]))
  ).join('') || settingsRow('No plugins', '', ''));
  html += `<details class="set-details"><summary>Runtime status (${mounted.length} mounted)</summary><div class="set-group">` +
    mounted.map((p) => settingsRow(`#${p.id} ${esc(p.name)}`, '', `<span class="set-muted">${esc(p.state)} · ${p.active_effects} fx</span>`)).join('') +
    '</div></details>';
  host.innerHTML = html;
}

// Passkeys (passkey.xo): sign in with Face ID, Touch ID or a security key
// instead of the token. Browsers offer them on HTTPS (a Fly.io hub) or localhost.
const pkB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const pkU64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function passkeyWord() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua)) return 'Face ID';
  if (/Macintosh/.test(ua)) return 'Touch ID';
  return 'a passkey';
}
async function loadPasskeys() {
  const r = await api('/passkey/list');
  const host = el('set-passkeys');
  if (!host || settingsPage !== 'access') return;
  if (!r.ok) { host.innerHTML = ''; return; }
  const d = r.data;
  const usable = d.available && window.PublicKeyCredential && window.isSecureContext;
  const when = (ms) => ms ? new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'never';
  let rows = (d.passkeys || []).map((k) => settingsRow(esc(k.name),
    `Added ${esc(when(k.created_ms))} · last used ${esc(when(k.last_used_ms))}`,
    `<button class="btn btn-sm btn-danger" onclick="deletePasskey(${jsArg(k.id)},${jsArg(k.name)})">Remove</button>`)).join('');
  rows += usable
    ? settingsRow(`Sign in with ${esc(passkeyWord())}`, `Save a passkey on this device for ${esc(d.site)}. The sign-in page then offers it instead of the token.`,
      '<button class="btn btn-sm btn-accent" onclick="addPasskey()">Set up</button>')
    : settingsRow('Not available here', 'Browsers offer passkeys only on a secure page: open this server over HTTPS on its domain name (a Fly.io hub at its .fly.dev address), or on localhost.', '');
  host.innerHTML = settingsGroup('Passkeys', rows, 'The access token keeps working either way.');
}
// Updates (update.xo): this server's version, what the last check found,
// and buttons to check, install, and restart on the installed build.
async function loadUpdates(msg) {
  const r = await api('/update');
  const host = el('set-updates');
  if (!host || settingsPage !== 'updates') return;
  if (!r.ok) { host.innerHTML = '<p class="set-sub">This server has no update support (an older hxo).</p>'; return; }
  const u = r.data;
  const when = (ms) => ms ? new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never';
  const modeHelp = { notify: 'Notify: says when a newer build is out; installs nothing.', auto: 'Auto: installs newer builds and restarts when no turn runs.', off: 'Off: never checks.' };
  let rows = settingsRow('Running', `${esc(u.version)} · ${esc(u.platform)}`, '');
  rows += settingsRow('Channel and mode', `${esc(u.channel || 'stable')} · ${esc(modeHelp[u.mode] || u.mode)} Set "update" and "update_channel" in ~/.hxo/config.json.`, '');
  let status = `Last checked ${esc(when(u.checked_ms))}.`;
  if (u.error) status += ` ${esc(u.error)}`;
  else if (u.available && u.waiting_for_hub) status += ` ${esc(u.latest_version)} is available; it installs once the hub runs it (hubs update first).`;
  else if (u.available) status += ` ${esc(u.latest_version)} is available.`;
  else if (u.latest_version) status += ` The newest is ${esc(u.latest_version)}.`;
  rows += settingsRow('Latest', status, '<button class="btn btn-sm" onclick="updateAction(\'check\')">Check now</button>');
  if (u.available) rows += settingsRow(`Install ${esc(u.latest_version)}`, 'Downloads it, checks its signature and checksum, and installs it. Running conversations keep going.', '<button class="btn btn-sm btn-accent" onclick="updateAction(\'apply\')">Install</button>');
  if (u.installed_version && u.installed_version !== u.version.replace(/^hxo /, '')) rows += settingsRow(`Restart on ${esc(u.installed_version)}`, 'Installed and waiting for a restart. It happens now if no turn runs, else when the running turns end. This page reconnects by itself.', '<button class="btn btn-sm btn-accent" onclick="updateAction(\'restart\')">Restart</button>');
  host.innerHTML = (msg ? `<p class="set-sub">${esc(msg)}</p>` : '') + settingsGroup('This server', rows, '');
}
async function updateAction(kind) {
  const host = el('set-updates');
  if (host) host.insertAdjacentHTML('afterbegin', `<p class="set-sub">${kind === 'check' ? 'Checking…' : kind === 'apply' ? 'Downloading and installing…' : 'Restarting…'}</p>`);
  const r = await api(`/update/${kind}`, { method: 'POST' });
  if (kind === 'restart' && r.ok) {
    if (!r.data.now) return loadUpdates('It restarts when the running turns end.');
    // Wait for the new build to answer, then show it.
    for (let i = 0; i < 60; i++) {
      await new Promise((res) => setTimeout(res, 2000));
      const h = await api('/update').catch(() => null);
      if (h && h.ok) return loadUpdates(`Restarted on ${h.data.version}.`);
    }
    return loadUpdates('The server has not come back yet; reload this page in a moment.');
  }
  loadUpdates(r.ok ? '' : ((r.data && r.data.error) || 'The server refused.'));
}
// Notifications (push.xo, web/sw.js): this device subscribes to the
// server's Web Push messages; a conversation that finishes, stops on an
// error, or waits for an approval or an answer sends one, and the Home
// Screen icon counts the conversations waiting. iOS and iPadOS send them
// only to the Home Screen app (16.4 and later).
async function pushRegistration() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return null;
  const timeout = new Promise((res) => setTimeout(() => res(null), 5000));
  try { return await Promise.race([navigator.serviceWorker.register('/sw.js', { scope: '/' }), timeout]); } catch (_) { return null; }
}
function pushDeviceName() {
  const ua = navigator.userAgent;
  const kind = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 'iPad'
    : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Browser';
  const app = isHomeScreenApp() ? 'Home Screen app' : /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'browser';
  return `${kind} · ${app}`;
}
async function currentPushSub() {
  const reg = await pushRegistration();
  if (!reg || !reg.pushManager) return null;
  return reg.pushManager.getSubscription().catch(() => null);
}
async function loadPushSettings(msg) {
  try {
    await renderPushSettings(msg);
  } catch (e) {
    const host = el('set-push');
    if (host) host.innerHTML = `<p class="set-sub">${esc(`Notifications: ${e && e.message ? e.message : e}`)}</p>`;
  }
}
async function renderPushSettings(msg) {
  // The page puts this card in after this starts: wait, then look for it.
  const st = await api('/push/state');
  const host = el('set-push');
  if (!host || settingsPage !== 'notifications') return;
  if (!st.ok) { host.innerHTML = '<p class="set-sub">This server has no notification support (an older hxo).</p>'; return; }
  const d = st.data;
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;
  let rows = '';
  if (!d.available) {
    rows = settingsRow('Not sent by this server', 'Notifications come from hxo daemon or hxo hub; open the Web UI of one of those.', '');
  } else if (!supported && isIOS() && !isHomeScreenApp()) {
    rows = settingsRow('Add Hxo to your Home Screen first', 'On iPhone and iPad, notifications and the icon badge work in the Home Screen app (iOS 16.4 or later). Add it, open it from the Home Screen, sign in, then turn them on here.',
      '<button class="btn btn-sm btn-accent" onclick="showInstallHelp()">How</button>');
  } else if (!supported) {
    rows = settingsRow('Not available here', window.isSecureContext ? 'This browser has no Web Push.' : 'Browsers allow notifications only on a secure page: open this server over HTTPS (a Fly.io hub at its .fly.dev address) or on localhost.', '');
  } else {
    const sub = await currentPushSub();
    const mine = sub && (d.subscriptions || []).some((x) => x.endpoint === sub.endpoint);
    if (Notification.permission === 'denied') {
      rows = settingsRow('Blocked', isIOS() ? 'Turn them on in the Settings app: Notifications, then Hxo.' : 'This browser blocks notifications for this site; allow them in its site settings.', '');
    } else if (mine) {
      rows = settingsRow('On for this device', 'Alerts when a conversation finishes a turn of 15 seconds or more, stops on an error, or waits for your approval or answer; none for a conversation you have open.',
        '<button class="btn btn-sm" onclick="pushTest()">Send a test</button> <button class="btn btn-sm" onclick="pushTest(10)">Test in 10 s</button> <button class="btn btn-sm btn-danger" onclick="pushOff()">Turn off</button>');
    } else {
      rows = settingsRow('Off for this device', 'Alerts when a conversation finishes, stops on an error, or waits for your approval or answer, and the number of those on the app icon.',
        '<button class="btn btn-sm btn-accent" onclick="pushOn()">Turn on</button>');
    }
  }
  let html = (msg ? `<p class="set-sub">${esc(msg)}</p>` : '') + settingsGroup('This device', rows, '');
  const subs = d.subscriptions || [];
  if (subs.length) {
    const when = (ms) => ms ? new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
    html += settingsGroup(`Devices <span class="set-count">${subs.length}</span>`, subs.map((x, i) => settingsRow(esc(x.name || 'Device'),
      `Since ${esc(when(x.created_ms))} · ${esc(x.service)}`,
      `<button class="btn btn-sm btn-danger" onclick="pushRemove(${i})">Remove</button>`)).join(''), '');
    window._pushSubs = subs;
  }
  host.innerHTML = html;
}
async function pushOn() {
  try {
    // iOS asks only from a tap, and before anything else awaits.
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return loadPushSettings('Notifications were not allowed.');
    const reg = await pushRegistration();
    if (!reg) return loadPushSettings('The service worker did not start.');
    await navigator.serviceWorker.ready;
    const k = await api('/push/key');
    if (!k.ok) return loadPushSettings((k.data && k.data.error) || 'The server has no push key.');
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pkB64(k.data.key) });
    const j = sub.toJSON();
    const r = await api('/push/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, name: pushDeviceName() }) });
    loadPushSettings(r.ok ? 'Notifications are on.' : ((r.data && r.data.error) || 'The server refused the subscription.'));
    syncBadge();
  } catch (e) {
    loadPushSettings(`Could not turn them on: ${e && e.message ? e.message : e}`);
  }
}
async function pushOff() {
  const sub = await currentPushSub();
  if (sub) {
    await api('/push/unsubscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) });
    await sub.unsubscribe().catch(() => null);
  }
  loadPushSettings('Notifications are off for this device.');
}
// With a delay: time to go to the Home Screen and see the banner and the
// icon's badge (3 for the test; opening the app sets the real count).
async function pushTest(delay) {
  const sub = await currentPushSub();
  if (!sub) return loadPushSettings('This device has no subscription; turn notifications on.');
  if (delay) loadPushSettings(`Sending in ${delay} seconds: go to the Home Screen now.`);
  const r = await api('/push/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(delay ? { endpoint: sub.endpoint, delay_s: delay, badge: 3 } : { endpoint: sub.endpoint }) });
  loadPushSettings(r.ok ? 'Sent. It shows when this app is in the background or closed, as well.' : ((r.data && r.data.error) || 'The test was not sent.'));
}
async function pushRemove(i) {
  const x = (window._pushSubs || [])[i];
  if (!x) return;
  await api('/push/unsubscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: x.endpoint }) });
  const sub = await currentPushSub();
  if (sub && sub.endpoint === x.endpoint) await sub.unsubscribe().catch(() => null);
  loadPushSettings();
}
// The app icon's badge: conversations that finished or wait for the person.
function setBadge(n) {
  if (!navigator.setAppBadge) return;
  (n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}
async function syncBadge() {
  const r = await api('/push/state').catch(() => null);
  if (r && r.ok) setBadge(r.data.badge || 0);
}
// A session shown in a visible, focused page: the server sends no push for
// it, clears its badge count, and its notifications go away.
function pageShowsSession() {
  return !!state.sid && document.visibilityState === 'visible' && (document.hasFocus() || isHomeScreenApp());
}
async function pushWatch(kind) {
  if (!pageShowsSession()) return;
  const sid = state.sid;
  const r = await api(`/push/${kind}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sid }) }).catch(() => null);
  if (r && r.ok && typeof r.data.badge === 'number') setBadge(r.data.badge);
  const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration().catch(() => null);
  if (reg && reg.getNotifications) {
    const ns = await reg.getNotifications({ tag: sid }).catch(() => []);
    for (const n of ns) n.close();
  }
}
setInterval(() => pushWatch('watch'), 20000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { pushWatch('watch'); syncBadge(); } });
window.addEventListener('focus', () => pushWatch('watch'));
if ('serviceWorker' in navigator && window.isSecureContext) {
  pushRegistration();
  // A tapped notification opens its conversation in this window.
  navigator.serviceWorker.addEventListener('message', (e) => {
    const d = e.data || {};
    if (d.type === 'open' && d.sid) selectSession(d.sid, true);
  });
}
syncBadge();

// Computers connected with `hxo daemon --hub URL` (device.xo): each may
// publish its sessions here; removing one refuses it at once.
async function loadDevices() {
  const host = el('set-devices');
  if (!host || settingsPage !== 'access') return;
  if (!isHubSig.value) {
    host.innerHTML = settingsGroup('Connected computers <span class="set-badge">Hub only</span>',
      settingsRow('Local computer daemon', 'Connected computers are managed on a hub (for example on Fly.io). This server is a local computer daemon.', ''), '');
    return;
  }
  const r = await api('/device/list');
  if (!r.ok) { host.innerHTML = ''; return; }
  const when = (ms) => ms ? new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never';
  const list = r.data.devices || [];
  labelMachines(list);
  const rows = list.map((d) => settingsRow(esc(d.label),
    `Connected ${esc(when(d.created_ms))} · last seen ${esc(when(d.last_ms))}${d.version ? ` · ${esc(d.version)}` : ''}`,
    `<span class="set-inline"><button class="btn btn-sm" onclick="renameDevice(${jsArg(d.id)},${jsArg(d.name)})">Rename</button><button class="btn btn-sm btn-danger" onclick="removeDevice(${jsArg(d.id)},${jsArg(d.label)})">Remove</button></span>`)).join('') ||
    settingsRow('None yet', `On a computer, run <code>hxo daemon --hub ${esc(location.origin)}</code> and approve it here.`, '');
  host.innerHTML = settingsGroup('Connected computers', rows, 'Computers that publish their sessions to this server. They can do nothing else here.');
}
// The hub's MCP catalog (mcp_catalog.xo): which MCP servers every
// connected computer's daemon runs, and their versions. On a hub it is
// edited here; a computer's daemon shows what it runs from it.
let mcpCatalog = null;
async function loadMcpCatalog(msg) {
  const r = await api('/mcp-catalog');
  const host = el('set-mcp');
  if (!host || settingsPage !== 'mcp') return;
  const note = msg ? `<p class="set-sub">${esc(msg)}</p>` : '';
  if (!r.ok) {
    host.innerHTML = note + '<p class="set-sub">This server keeps no MCP catalog: a terminal\'s own Web UI, or an older hxo. The hub keeps it, and each computer\'s daemon runs it.</p>';
    return;
  }
  if (r.data.role === 'hub') return renderMcpHub(host, note, r.data.catalog || {});
  renderMcpComputer(host, note, r.data);
}
function mcpHow(it) {
  const dl = it.download && Object.keys(it.download).length ? `download for ${Object.keys(it.download).join(', ')}` : '';
  const how = it.url || [it.command || ''].concat(it.args || []).join(' ').trim();
  return [how, dl].filter(Boolean).join(' · ');
}
function renderMcpHub(host, note, cat) {
  mcpCatalog = cat;
  const servers = Object.entries(cat.mcpServers || {});
  const rows = servers.map(([name, it]) => settingsRow(
    esc(name) + (it.version ? ` <span class="set-badge">${esc(it.version)}</span>` : ''),
    `<code>${esc(mcpHow(it))}</code>` + ((it.computers || []).length ? ` · only ${esc(it.computers.join(', '))}` : ' · every computer'),
    `<span class="set-inline"><button class="btn btn-sm" onclick="editMcpServer(${esc(JSON.stringify(name))})">Edit</button>` +
    `<button class="btn btn-sm btn-danger" onclick="removeMcpServer(${esc(JSON.stringify(name))})">Remove</button></span>`)).join('') ||
    settingsRow('No servers yet', 'Add one, and every connected computer\'s daemon starts it. A computer\'s own config wins over a server of the same name.', '');
  host.innerHTML = note + settingsGroup(`Catalog <span class="set-count">revision ${esc(String(cat.revision || 0))}</span>`,
    rows + settingsRow('Add a server', 'A command each computer runs (it must be installed there, or give a download), or an HTTP server.',
      '<span class="set-inline"><button class="btn btn-sm btn-accent" onclick="editMcpServer(\'\')">Add</button><button class="btn btn-sm" onclick="editMcpJson()">Edit JSON</button></span>'),
    'A changed server replaces the running one on each computer once no call to it has run for 15 seconds. Write secrets as ${VAR}: each computer fills them in from its own environment.') +
    '<div id="set-mcp-computers"><p class="set-sub">Asking the connected computers…</p></div>';
  loadMcpComputers();
}
async function loadMcpComputers() {
  const r = await api('/mcp-catalog/computers');
  const host = el('set-mcp-computers');
  if (!host) return;
  if (!r.ok) { host.innerHTML = ''; return; }
  const list = r.data.computers || [];
  const rows = list.map((c) => {
    if (c.error) return settingsRow(esc(c.name), `<span class="set-err">${esc(c.error)}</span>`, '');
    const s = c.status || {};
    const run = (s.servers || []).map((x) => esc(x.name) + (x.version ? ' ' + esc(x.version) : '') + (x.pending ? ` (${esc(x.pending)} waits for an idle moment)` : '')).join(', ') || 'nothing from the catalog';
    const behind = (s.revision || 0) < ((mcpCatalog && mcpCatalog.revision) || 0) ? ` · <span class="set-err">has revision ${esc(String(s.revision || 0))}</span>` : '';
    return settingsRow(esc(c.name), `Runs ${run} · mcp_update: ${esc(s.mcp_update || 'auto')}${behind}`, '');
  }).join('') || settingsRow('None connected', `On a computer, run <code>hxo daemon --hub ${esc(location.origin)}</code>.`, '');
  host.innerHTML = settingsGroup(`Connected computers <span class="set-count">${list.length}</span>`, rows, '');
}
function renderMcpComputer(host, note, s) {
  const rows = (s.servers || []).map((x) => settingsRow(esc(x.name) + (x.version ? ` <span class="set-badge">${esc(x.version)}</span>` : ''),
    `<code>${esc(x.url || x.command || '')}</code>` + (x.pending ? ` · ${esc(x.pending)} replaces it once no call has run for 15 seconds` : ''), '')).join('') ||
    settingsRow('None', 'This computer runs no server from its hub\'s catalog.', '');
  const notes = (s.notes || []).map((n) => `<div class="set-muted">${esc(n.replace(/^\[mcp\] /, ''))}</div>`).join('');
  host.innerHTML = note + settingsGroup(`From the hub's catalog <span class="set-count">revision ${esc(String(s.revision || 0))}</span>`,
    rows + (notes ? settingsRow('Recent', notes, '') : '') +
    settingsRow('Apply now', 'Applies the catalog this computer last received, also when MCP catalog is Notify.', '<button class="btn btn-sm" onclick="applyMcpCatalog()">Apply</button>'),
    'The hub decides these servers; edit them in the hub\'s Web UI or with <code>hxo mcp catalog</code>.');
}
async function applyMcpCatalog() {
  const r = await api('/mcp-catalog/apply', { method: 'POST' });
  setTimeout(() => loadMcpCatalog(r.ok ? 'Applied.' : (r.data && r.data.error) || 'The daemon refused.'), 1200);
}
// Splits a command line into words, keeping quoted parts together.
function splitWords(s) {
  const out = []; let cur = ''; let q = ''; let any = false;
  for (const ch of s) {
    if (q) { if (ch === q) q = ''; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; any = true; continue; }
    if (/\s/.test(ch)) { if (cur || any) out.push(cur); cur = ''; any = false; continue; }
    cur += ch;
  }
  if (cur || any) out.push(cur);
  return out;
}
function quoteWord(w) { return /^[\w@%+=:,./-]+$/.test(w) ? w : `"${w.replace(/"/g, '')}"`; }
async function saveMcpCatalog(servers, what) {
  const body = Object.assign({}, mcpCatalog, { revision: mcpCatalog.revision || 0, mcpServers: servers });
  const r = await api('/mcp-catalog', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) { await uiAlert('Not saved', (r.data && r.data.error) || `HTTP ${r.status}`); return false; }
  loadMcpCatalog(`${what}: revision ${r.data.revision}, on its way to every connected computer.`);
  return true;
}
async function removeMcpServer(name) {
  if (!(await uiConfirm(`Remove ${name}?`, 'Every computer that runs it from the catalog stops it.', { okLabel: 'Remove', danger: true }))) return;
  const servers = Object.assign({}, mcpCatalog.mcpServers || {});
  delete servers[name];
  saveMcpCatalog(servers, `Removed ${name}`);
}
// A form for one catalog server; keys it does not show (downloads, headers)
// are kept as they are.
function mcpForm(title, fields, onSave) {
  const wrap = document.createElement('div');
  wrap.className = 'ui-dialog-wrap';
  wrap.innerHTML = '<form class="ui-dialog ui-dialog-wide" role="dialog" aria-modal="true">' +
    `<h3 class="ui-dialog-title">${esc(title)}</h3>` +
    fields.map((f) => `<label class="ui-dialog-label">${esc(f.label)}${f.help ? ` <span class="set-muted">${esc(f.help)}</span>` : ''}</label>` +
      (f.lines ? `<textarea class="ui-dialog-input ui-dialog-text" name="${f.name}" rows="${f.lines}" spellcheck="false" placeholder="${esc(f.placeholder || '')}"></textarea>`
        : `<input class="ui-dialog-input" name="${f.name}" autocomplete="off" spellcheck="false" placeholder="${esc(f.placeholder || '')}"/>`)).join('') +
    '<p class="ui-dialog-msg set-err" hidden></p>' +
    '<div class="ui-dialog-btns"><button type="button" class="btn ui-dialog-cancel">Cancel</button><button type="submit" class="btn btn-accent">Save</button></div></form>';
  const form = wrap.querySelector('form');
  for (const f of fields) form.elements[f.name].value = f.value || '';
  const close = () => { document.removeEventListener('keydown', onKey, true); wrap.remove(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });
  form.querySelector('.ui-dialog-cancel').addEventListener('click', close);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = {};
    for (const f of fields) v[f.name] = form.elements[f.name].value;
    const err = await onSave(v);
    const p = form.querySelector('.set-err');
    if (err) { p.textContent = err; p.hidden = false; return; }
    close();
  });
  document.body.appendChild(wrap);
  form.elements[fields[0].name].focus();
}
function editMcpServer(name) {
  const it = name ? Object.assign({}, (mcpCatalog.mcpServers || {})[name]) : {};
  const env = Object.entries(it.env || {}).map(([k, v]) => `${k}=${v}`).join('\n');
  mcpForm(name ? `Edit ${name}` : 'Add an MCP server', [
    { name: 'name', label: 'Name', value: name, placeholder: 'xo' },
    { name: 'version', label: 'Version', help: 'needed with a download; a new one swaps the server on every computer', value: it.version || '', placeholder: '0.64.1' },
    { name: 'cmd', label: 'Command', help: 'or a URL for an HTTP server', value: it.url || [it.command || ''].concat(it.args || []).filter((w, i) => i > 0 || w).map(quoteWord).join(' '), placeholder: 'xo mcp' },
    { name: 'computers', label: 'Only these computers', help: 'comma separated; empty for every computer', value: (it.computers || []).join(', ') },
    { name: 'env', label: 'Environment', help: 'KEY=value per line; ${VAR} is filled in on each computer', value: env, lines: 3 },
  ], async (v) => {
    const n = v.name.trim();
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(n)) return 'A name is letters, digits, ".", "_" and "-".';
    const servers = Object.assign({}, mcpCatalog.mcpServers || {});
    if (n !== name && servers[n]) return `The catalog already has ${n}.`;
    const next = Object.assign({}, it);
    delete next.command; delete next.args; delete next.url; delete next.env; delete next.computers; delete next.version;
    const cmd = v.cmd.trim();
    if (/^https?:\/\//.test(cmd)) next.url = cmd;
    else if (cmd) { const w = splitWords(cmd); next.command = w[0]; if (w.length > 1) next.args = w.slice(1); }
    else if (!next.download) return 'Give a command, a URL, or a download (Edit JSON).';
    if (v.version.trim()) next.version = v.version.trim();
    const comps = v.computers.split(',').map((x) => x.trim()).filter(Boolean);
    if (comps.length) next.computers = comps;
    const envObj = {};
    for (const line of v.env.split('\n')) {
      if (!line.trim()) continue;
      const i = line.indexOf('=');
      if (i <= 0) return `"${line}" is not KEY=value.`;
      envObj[line.slice(0, i).trim()] = line.slice(i + 1);
    }
    if (Object.keys(envObj).length) next.env = envObj;
    if (name && n !== name) delete servers[name];
    servers[n] = next;
    const ok = await saveMcpCatalog(servers, `Saved ${n}`);
    return ok ? '' : 'Not saved.';
  });
}
function editMcpJson() {
  const servers = mcpCatalog.mcpServers || {};
  mcpForm('Edit the catalog as JSON', [
    { name: 'json', label: 'mcpServers', help: 'downloads: {"PLATFORM": {"url", "sha256", "path"}}', value: JSON.stringify(servers, null, 2), lines: 16 },
  ], async (v) => {
    let parsed;
    try { parsed = JSON.parse(v.json); } catch (e) { return `Not JSON: ${e.message}`; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'mcpServers is an object of servers by name.';
    const ok = await saveMcpCatalog(parsed, 'Saved the catalog');
    return ok ? '' : 'Not saved.';
  });
}
async function renameDevice(id, name) {
  const next = await uiPrompt('Rename computer', name, { okLabel: 'Rename', placeholder: 'Computer name' });
  if (!next || !next.trim()) return;
  const r = await api('/device/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, name: next.trim() }) });
  if (!r.ok) { uiAlert('Could not rename computer', (r.data && r.data.error) || ''); return; }
  loadDevices();
  refreshHealth();
  loadSessions();
}
async function removeDevice(id, name) {
  if (!(await uiConfirm(`Remove ${name}?`, 'It can no longer publish its sessions here. To connect it again, run hxo daemon --hub on it and approve it.', { okLabel: 'Remove', danger: true }))) return;
  await api('/device/remove', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
  loadDevices();
}
async function addPasskey() {
  // The challenge first: Safari starts Face ID only straight from a tap, so
  // nothing slow may come between the dialog's button and create().
  const o = await api('/passkey/register/options', { method: 'POST' });
  if (!o.ok) return uiDialog({ title: 'Passkey not set up', message: (o.data && o.data.error) || 'The server refused.', okLabel: 'OK', cancelLabel: '' });
  const name = await uiDialog({ title: 'Name this passkey', message: 'So you can tell it apart in this list later.', input: { value: /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Macintosh/.test(navigator.userAgent) ? 'Mac' : 'This device' }, okLabel: 'Continue' });
  if (name == null) return;
  let cred;
  try {
    cred = await navigator.credentials.create({ publicKey: {
      challenge: pkB64(o.data.challenge),
      rp: { id: o.data.rpId, name: o.data.rpName },
      user: { id: pkB64(o.data.userId), name: o.data.userName, displayName: o.data.userDisplayName },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
      excludeCredentials: (o.data.exclude || []).map((id) => ({ type: 'public-key', id: pkB64(id) })),
      attestation: 'none',
      timeout: 60000,
    } });
  } catch (e) {
    if (e && e.name === 'InvalidStateError') return uiDialog({ title: 'Already set up', message: 'This device already has a passkey for this server.', okLabel: 'OK', cancelLabel: '' });
    if (e && e.name === 'NotAllowedError') return;
    return uiDialog({ title: 'Passkey not set up', message: String((e && e.message) || e), okLabel: 'OK', cancelLabel: '' });
  }
  const resp = cred.response;
  const pub = resp.getPublicKey && resp.getPublicKey();
  if (!pub) return uiDialog({ title: 'Passkey not set up', message: 'This browser does not share the new key (it needs Safari 16, Chrome 85 or later).', okLabel: 'OK', cancelLabel: '' });
  const r = await api('/passkey/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    id: pkU64(cred.rawId), name: name.trim(),
    clientDataJSON: pkU64(resp.clientDataJSON), authenticatorData: pkU64(resp.getAuthenticatorData()),
    publicKey: pkU64(pub), publicKeyAlgorithm: resp.getPublicKeyAlgorithm(),
  }) });
  if (!r.ok) return uiDialog({ title: 'Passkey not set up', message: (r.data && r.data.error) || 'The server refused it.', okLabel: 'OK', cancelLabel: '' });
  loadPasskeys();
}
async function deletePasskey(id, name) {
  if (!(await uiConfirm(`Remove ${name}?`, 'That device can no longer sign in with it. Remove it from the device too (Settings › Passwords) to tidy up.', { okLabel: 'Remove', danger: true }))) return;
  await api('/passkey/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
  loadPasskeys();
}

async function signOut() {
  if (!(await uiConfirm('Sign out of this browser?', 'You will need the access token to sign in again.', { okLabel: 'Sign out', danger: true }))) return;
  const f = document.createElement('form');
  f.method = 'POST';
  f.action = '/signout';
  document.body.appendChild(f);
  f.submit();
}

// A link to a session this server does not have: say so on the new-chat page.
function showMissingSessionNotice(sid) {
  const hero = el('landing-hero');
  if (!hero) return;
  const old = el('missing-sess');
  if (old) old.remove();
  const n = document.createElement('div');
  n.id = 'missing-sess';
  n.className = 'notice';
  n.innerHTML = `<div><strong>Session ${esc(sid)} is not on this server.</strong><br>` +
    'It may have belonged to a terminal that has closed (its sessions live on that computer), or it was deleted.</div>' +
    '<button class="icon-btn" title="Dismiss" aria-label="Dismiss">✕</button>';
  n.querySelector('button').addEventListener('click', () => n.remove());
  hero.prepend(n);
}

// Saved (web_palette in ~/.hxo/config.json), so every page load uses it.
async function setPalette(p) {
  if (state.palette !== p) togglePalette();
  await setWebSetting('web_palette', p);
}

async function loadWebSettings() {
  const r = await api('/web/settings');
  if (r.ok) {
    state.collapse = !!r.data.collapse;
    state.fileLinks = r.data.file_links !== false;
  }
}

async function setWebSetting(key, value) {
  const r = await api('/web/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, value }),
  });
  if (!r.ok) await uiAlert('Could not save the setting', (r.data && r.data.error) || '');
  await loadWebSettings();
  await openSettings();
}

async function togglePlugin(name, enabled) {
  await api(`/profile${machineQuery()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, enabled }),
  });
  await refreshManifest();
  await refreshHealth();
  await openSettings('plugins');
}

function closeDrawer() {
  el('drawer').classList.remove('open');
}
document.addEventListener('keydown', (e) => {
  if (e.altKey && (e.metaKey || e.ctrlKey) && (e.code === 'KeyO')) { e.preventDefault(); toggleOverview(); return; }
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'f' && state.pane && (document.querySelector('.right:hover') || (document.activeElement && document.activeElement.closest && document.activeElement.closest('.right')))) {
    const t = activeTab();
    if (t && t.kind === 'file' && t.path && !t.editing && !t.err) { e.preventDefault(); openFind(); return; }
  }
  if (e.key === 'Escape' && el('app-root').classList.contains('pane-max') && !document.querySelector('.ui-dialog-wrap, .cm-pop, #sel-bar') && !el('fv-find-in')) { toggleMaxPane(false); return; }
  if (e.key === 'Escape' && state.pane && !(activeTab() && activeTab().editing) && !el('fv-find-in') && !document.querySelector('.ui-dialog-wrap, .settings-modal.open, .drawer.open')) { closePane(); return; }
  if (e.key === 'Escape' && el('drawer') && el('drawer').classList.contains('open') && !document.querySelector('.ui-dialog-wrap')) closeDrawer();
});

window.addEventListener('popstate', () => {
  const sid = readSidFromUrl();
  if (sid && sid !== state.sid) {
    selectSession(sid, false, false);
  } else if (!sid && state.sid) {
    newSession(false);
  }
});

window.addEventListener('DOMContentLoaded', () => { setTimeout(checkFirstSetup, 0); });

window.addEventListener('DOMContentLoaded', async () => {
  const ta = el('prompt-input');
  const box = el('composer-box');
  const fileInp = el('img-file-input');
  ta.addEventListener('keydown', (e) => {
    if (slashMatches.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        slashSel = (slashSel + 1) % slashMatches.length;
        updateSlashMenu();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        slashSel = (slashSel - 1 + slashMatches.length) % slashMatches.length;
        updateSlashMenu();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        slashMatches = [];
        el('slash-menu').hidden = true;
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        pickSlashCmd(slashSel);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendPrompt();
    }
  });
  // Keep session creation deferred until options are chosen and the user submits.
  ta.addEventListener('input', () => {
    autoGrow();
    updateSlashMenu();
    saveDraft();
  });
  ta.addEventListener('paste', (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    const files = [];
    for (const it of Array.from(items)) {
      if (it.kind === 'file' && String(it.type || '').startsWith('image/')) {
        const f = it.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) {
      e.preventDefault();
      addImageFiles(files);
    }
  });
  if (fileInp) {
    fileInp.addEventListener('change', () => {
      addImageFiles(fileInp.files);
      fileInp.value = '';
    });
  }
  if (box) {
    box.addEventListener('dragover', (e) => {
      e.preventDefault();
      box.classList.add('drag-over');
    });
    box.addEventListener('dragleave', () => box.classList.remove('drag-over'));
    box.addEventListener('drop', (e) => {
      e.preventDefault();
      box.classList.remove('drag-over');
      if (e.dataTransfer && e.dataTransfer.files) {
        addImageFiles(e.dataTransfer.files);
      }
    });
  }

  await refreshManifest();
  await loadWebSettings();
  const health = await refreshHealth();
  await loadSessions();
  await loadTerminals();
  setInterval(() => { if (document.visibilityState === 'visible') refreshHealth(); }, 30000);
  setInterval(() => { if (document.visibilityState === 'visible') loadSessions(); }, 30000);
  setInterval(() => { if (document.visibilityState === 'visible') loadTerminals(); }, 15000);
  setInterval(livePoll, 20000);

  const urlSid = readSidFromUrl();
  if (urlSid) {
    const check = await api(`/sessions/${encodeURIComponent(urlSid)}`);
    if (check.ok) {
      selectSession(urlSid, false, false);
      return;
    }
    syncUrl(null, false);
    if (check.status === 404) showMissingSessionNotice(urlSid);
  }
  // When hosted by a live `hxo` CLI session, open that session directly at `/`.
  if (health && health.active_sid) {
    const check = await api(`/sessions/${encodeURIComponent(health.active_sid)}`);
    if (check.ok) {
      selectSession(health.active_sid, false, false);
      return;
    }
  }
  updateNewChatView();
  restoreDraft('new');
  autoGrow();
  ta.focus();
});

// Tooltips for elements inside scrolling rows (the pane's tabs): a fixed
// element below them, since a CSS tooltip there would be clipped.
document.addEventListener('mouseover', (e) => {
  const t = e.target.closest && e.target.closest('.ptabs [data-tip]');
  let tip = el('pane-tip');
  if (!t) { if (tip) tip.remove(); return; }
  if (!tip) { tip = document.createElement('div'); tip.id = 'pane-tip'; document.body.appendChild(tip); }
  tip.textContent = t.getAttribute('data-tip');
  const r = t.getBoundingClientRect();
  tip.style.top = `${r.bottom + 6}px`;
  tip.style.left = `${Math.max(8, Math.min(window.innerWidth - tip.offsetWidth - 8, r.left))}px`;
});

syncMaxBtn();
document.addEventListener('keydown', (e) => {
  if (e.target && e.target.id === 'pane-ask-in' && e.key === 'Enter') { e.preventDefault(); paneAsk(); }
});

// Narrow screens: a tap on the dimmed chat closes the drawer or card over it;
// crossing the breakpoint (a rotated tablet) re-lays them out.
// (The dimmed layer is the grid's ::after, so taps on it reach the grid.)
el('main-pane').parentElement.addEventListener('click', (e) => {
  if (e.target.closest('.left')) return;
  if (!isNarrow()) return;
  const app = el('app-root');
  if (state.pane && !e.target.closest('.right') && e.target.classList.contains('app-grid')) { e.preventDefault(); e.stopPropagation(); closePane(); return; }
  const ovOpen = narrowOvOpen && app.classList.contains('overview-open');
  if (!app.classList.contains('show-left') && !ovOpen) return;
  if (ovOpen && e.target.closest('#overview-card')) return;
  e.preventDefault();
  e.stopPropagation();
  closeNarrowOverlays();
}, true);
narrowMQ.addEventListener('change', () => { el('app-root').classList.remove('show-left'); narrowOvOpen = false; syncOverview(); });

// Bottom sheet (narrow screens): drag the grip or the tab row down to close it.
(function sheetDrag() {
  const pane = document.querySelector('.right');
  if (!pane) return;
  let y0 = null, dy = 0;
  const start = (e) => {
    if (!isNarrow() || !state.pane) return;
    const grip = e.target.closest('#sheet-grip');
    const head = e.target.closest('.pane-head');
    if (!grip && !(head && !e.target.closest('button, input, .ptab'))) return;
    y0 = e.touches ? e.touches[0].clientY : e.clientY; dy = 0;
    pane.classList.add('dragging');
  };
  const move = (e) => {
    if (y0 === null) return;
    dy = Math.max(0, (e.touches ? e.touches[0].clientY : e.clientY) - y0);
    pane.style.transform = dy ? `translateY(${dy}px)` : '';
  };
  const end = () => {
    if (y0 === null) return;
    y0 = null;
    pane.classList.remove('dragging');
    if (dy > Math.min(140, pane.clientHeight * 0.25)) {
      pane.style.transform = 'translateY(100%)';
      setTimeout(() => { pane.style.transform = ''; closePane(); }, 180);
    } else {
      pane.style.transform = '';
    }
  };
  pane.addEventListener('touchstart', start, { passive: true });
  pane.addEventListener('mousedown', start);
  window.addEventListener('touchmove', move, { passive: true });
  window.addEventListener('mousemove', move);
  window.addEventListener('touchend', end);
  window.addEventListener('mouseup', end);
})();

// Phones: the app is as tall as the visible area, so the composer sits on the
// keyboard instead of being scrolled off with the page.
if (window.visualViewport) {
  const fitVV = () => {
    const root = document.documentElement;
    if (!isNarrow()) { root.style.removeProperty('--vvh'); return; }
    // Keyboard up: it covers the home bar, so the composer drops that inset.
    const kb = root.clientHeight - visualViewport.height > 120;
    root.classList.toggle('kb-open', kb);
    // A Home Screen app owns the whole screen, but iOS reports a visible
    // height short by the status bar there (a band was left under the
    // composer). With no keyboard up, use the screen's own height.
    const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
    root.classList.toggle('standalone', standalone);
    // (Only when the page runs under the status bar, i.e. a safe-area top;
    // with an opaque status bar the page starts below it and its own height
    // is right.)
    const app = document.querySelector('.app');
    const underBar = !!app && parseFloat(getComputedStyle(app).paddingTop) > 0;
    if (standalone && underBar && !kb) {
      const portrait = matchMedia('(orientation: portrait)').matches;
      const sh = portrait ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
      root.style.setProperty('--vvh', `${Math.max(sh, Math.round(visualViewport.height))}px`);
      root.style.setProperty('--vvt', '0px');
      return;
    }
    root.style.setProperty('--vvh', `${Math.round(visualViewport.height)}px`);
    root.style.setProperty('--vvt', `${Math.round(visualViewport.offsetTop)}px`);
  };
  visualViewport.addEventListener('resize', fitVV);
  window.addEventListener('orientationchange', () => setTimeout(fitVV, 300));
  visualViewport.addEventListener('scroll', fitVV);
  // The keyboard slides in over ~half a second and iOS reports the visible
  // area along the way (and moves it again to show the caret), so measure
  // every frame for a moment after a field gains or loses focus.
  let until = 0;
  const follow = () => { fitVV(); if (performance.now() < until) requestAnimationFrame(follow); };
  const settle = () => { const run = performance.now() >= until; until = performance.now() + 900; if (run) requestAnimationFrame(follow); };
  document.addEventListener('focusin', settle);
  document.addEventListener('focusout', settle);
  narrowMQ.addEventListener('change', fitVV);
  fitVV();
  // The page itself never scrolls on a phone; iOS can still nudge it at the
  // end of a drag, which moves the app bar out of view. Put it back (not while
  // the keyboard is up, when iOS moves it on purpose to show the field).
  // Boxes that only hold others never scroll on a phone, but scrollIntoView
  // and iOS drags past a list's end can still shift them, which hid the app
  // bar or slid the file view aside. Put any such shift back at once.
  const FIXED_BOX = '.app, .app-grid, .main, .right, .pane-body, .fv, .ft, .appbar';
  document.addEventListener('scroll', (e) => {
    const t = e.target;
    if (!isNarrow() || !(t instanceof Element) || !t.matches(FIXED_BOX)) return;
    if (t.scrollTop) t.scrollTop = 0;
    if (t.scrollLeft) t.scrollLeft = 0;
  }, { capture: true, passive: true });
  window.addEventListener('scroll', () => {
    if (isNarrow() && !document.documentElement.classList.contains('kb-open') && (window.scrollY || window.scrollX)) window.scrollTo(0, 0);
  }, { passive: true });
}

// Phones: a placeholder short enough for one line.
(function phonePlaceholder() {
  const ta = el('prompt-input');
  if (!ta) return;
  const long = ta.getAttribute('placeholder') || '';
  const fit = () => { ta.setAttribute('placeholder', isNarrow() ? 'Ask anything, / for commands' : long); };
  narrowMQ.addEventListener('change', fit);
  fit();
})();

// Phones: the page never scrolls, only things inside it that can (the chat,
// lists, code and tables); a tap outside a text field puts the keyboard away.
(function phoneTouch() {
  const canScroll = (n, dx, dy) => {
    for (; n && n !== document.body && n.nodeType === 1; n = n.parentElement) {
      const cs = getComputedStyle(n);
      const y = /(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1;
      const x = /(auto|scroll)/.test(cs.overflowX) && n.scrollWidth > n.clientWidth + 1;
      if ((Math.abs(dy) >= Math.abs(dx) && y) || (Math.abs(dx) > Math.abs(dy) && x)) return true;
    }
    return false;
  };
  let x0 = 0, y0 = 0;
  document.addEventListener('touchstart', (e) => {
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
    if (!isNarrow()) return;
    const a = document.activeElement;
    const field = (n) => n && n.closest && n.closest('input, textarea, select, [contenteditable="true"]');
    if (a && field(a) && !field(e.target) && !e.target.closest('.composer-box, .ui-dialog, .fp')) a.blur();
  }, { passive: true });
  // Decided once per gesture (on its first move), not on every move.
  let verdict = null;
  document.addEventListener('touchstart', () => { verdict = null; }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!isNarrow() || e.touches.length > 1) return;
    if (verdict === null) {
      const dx = e.touches[0].clientX - x0, dy = e.touches[0].clientY - y0;
      if (!dx && !dy) return;
      verdict = canScroll(e.target, dx, dy);
    }
    if (!verdict) e.preventDefault();
  }, { passive: false });
})();

// Touch screens have no hover, but a tapped element keeps :hover until the
// next tap elsewhere, so it looks stuck highlighted. Drop the :hover rules.
(function dropStickyHover() {
  if (!matchMedia('(hover: none)').matches) return;
  const strip = (rules) => {
    for (let i = rules.length - 1; i >= 0; i--) {
      const r = rules[i];
      if (r.cssRules && !r.selectorText) { strip(r.cssRules); continue; }
      if (!r.selectorText || !r.selectorText.includes(':hover')) continue;
      const keep = r.selectorText.split(',').filter((sel) => !sel.includes(':hover'));
      if (keep.length) r.selectorText = keep.join(','); else r.parentRule ? r.parentRule.deleteRule(i) : r.parentStyleSheet.deleteRule(i);
    }
  };
  for (const sh of document.styleSheets) { try { strip(sh.cssRules); } catch (_) {} }
})();

// Off-screen messages are laid out at an estimated height (content-visibility),
// so the last ones grow as they are first drawn: keep a just-opened
// conversation pinned to its end for a moment, until a scroll of yours.
function stickToBottom(sid) {
  const c = el('chat');
  if (!c) return;
  let frames = 0, last = -1, quiet = 0, mine = false;
  const stop = () => { mine = true; };
  c.addEventListener('wheel', stop, { once: true, passive: true });
  c.addEventListener('touchstart', stop, { once: true, passive: true });
  const step = () => {
    if (mine || state.sid !== sid || ++frames > 90) return;
    c.scrollTop = c.scrollHeight;
    quiet = c.scrollHeight === last ? quiet + 1 : 0;
    last = c.scrollHeight;
    if (quiet < 3) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// Phones: the files (or tasks) list is a drawer from the right over the file,
// opened by the list button in the pane's header; picking a file closes it.
function setPaneTree(on) {
  const body = el('pane-body');
  if (body) body.classList.toggle('tree-open', !!on);
}
function togglePaneTree() {
  const body = el('pane-body');
  if (body) setPaneTree(!body.classList.contains('tree-open'));
}
el('pane-body').addEventListener('click', (e) => {
  const body = el('pane-body');
  if (!isNarrow() || !body.classList.contains('tree-open')) return;
  if (e.target.closest('.ft')) {
    // A task picked in the list: show its output.
    if (e.target.closest('#task-list [data-tid], #task-list .ft-row')) setTimeout(() => setPaneTree(false), 0);
    return;
  }
  e.preventDefault(); e.stopPropagation();
  setPaneTree(false);
}, true);

// Scrolling the chat shows an up arrow near the top and a down arrow above the
// composer (each only when there is a way to go); they fade out 0.9 s after you stop.
(function jumpArrows() {
  const c = el('chat');
  const up = el('jump-top'), down = el('jump-bottom');
  if (!c || !up || !down) return;
  let hideT = 0;
  const hide = () => { up.classList.remove('on'); down.classList.remove('on'); };
  c.addEventListener('scroll', () => {
    const far = c.clientHeight * 0.75;
    up.classList.toggle('on', c.scrollTop > far);
    down.classList.toggle('on', c.scrollHeight - c.clientHeight - c.scrollTop > far);
    clearTimeout(hideT);
    hideT = setTimeout(hide, 900);
  }, { passive: true });
  // Hovering or pressing an arrow keeps it up.
  for (const b of [up, down]) b.addEventListener('pointerenter', () => clearTimeout(hideT));
  window.jumpChat = (dir) => {
    clearTimeout(hideT);
    hide();
    // Straight there, no animated scroll: a brief fade hides the cut.
    c.classList.add('beam');
    requestAnimationFrame(() => {
      c.scrollTop = dir < 0 ? 0 : c.scrollHeight;
      requestAnimationFrame(() => c.classList.remove('beam'));
    });
  };
})();
// The down arrow sits just above the composer, however tall it grows.
(function trackComposer() {
  const w = document.querySelector('.composer-wrap');
  if (!w || !window.ResizeObserver) return;
  new ResizeObserver(() => el('main-pane').style.setProperty('--composer-h', `${w.offsetHeight}px`)).observe(w);
})();


// Add to Home Screen. iOS lets no page add itself, so the header button (shown
// on an iPhone or iPad browser, never inside the Home Screen app itself)
// explains the two taps for the browser in use; where the browser offers its
// own install prompt (Android, desktop Chrome), the button opens that.
let installPrompt = null;
function isHomeScreenApp() {
  return navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
}
function isIOS() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
function updateInstallBtn() {
  const b = el('install-btn');
  if (b) b.hidden = isHomeScreenApp() || !(isIOS() || installPrompt);
}
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; updateInstallBtn(); });
window.addEventListener('appinstalled', () => { installPrompt = null; updateInstallBtn(); });
updateInstallBtn();
async function showInstallHelp() {
  if (installPrompt) {
    installPrompt.prompt();
    await installPrompt.userChoice.catch(() => null);
    installPrompt = null;
    updateInstallBtn();
    return;
  }
  const ua = navigator.userAgent;
  const steps = /CriOS/.test(ua)
    ? '1. Tap the Share button at the right end of the address bar (or ⋯, then Share).\n2. Choose Add to Home Screen.\n3. Tap Add.'
    : /FxiOS|EdgiOS/.test(ua)
      ? '1. Open the browser menu and tap Share.\n2. Choose Add to Home Screen.\n3. Tap Add.'
      : '1. Tap the Share button (the square with an arrow) in the toolbar.\n2. Scroll down and choose Add to Home Screen.\n3. Tap Add.';
  await uiDialog({
    title: 'Add Hxo to your Home Screen',
    message: steps + '\n\nIt then opens full screen like an app, without the browser bars. Sign in once there: it keeps its own sign-in.',
    okLabel: 'Got it',
    cancelLabel: '',
  });
}

// ---- Machines sidebar & zero-CDN VT100/ANSI interactive remote terminals ----
const ANSI_16 = [
  '#0d1017', '#f85149', '#3fb950', '#d29922', '#58a6ff', '#bc8cff', '#39c5cf', '#b1bac4',
  '#6e7681', '#ff7b72', '#56d364', '#e3b341', '#79c0ff', '#d2a8ff', '#56d4dd', '#f0f6fc',
];

function ansi256Color(n) {
  if (n < 0 || n > 255) return '';
  if (n < 16) return ANSI_16[n];
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    return `rgb(${v},${v},${v})`;
  }
  const idx = n - 16;
  const r = Math.floor(idx / 36);
  const g = Math.floor((idx % 36) / 6);
  const b = idx % 6;
  const lv = [0, 95, 135, 175, 215, 255];
  return `rgb(${lv[r]},${lv[g]},${lv[b]})`;
}

class MiniTerm {
  constructor(cols, rows) {
    this.cols = Math.max(10, cols || 80);
    this.rows = Math.max(4, rows || 24);
    this.scrollback = [];
    this.maxScrollback = 800;
    this.grid = this._makeGrid(this.cols, this.rows);
    this.altSaved = null;
    this.r = 0;
    this.c = 0;
    this.savedCursor = [0, 0];
    this.showCursor = true;
    this.attr = { fg: '', bg: '', bold: false, dim: false, italic: false, ul: false, inv: false };
    this.state = 0; // 0=text, 1=ESC, 2=CSI, 3=OSC, 4=OSC_ESC
    this.csi = '';
    this.decoder = new TextDecoder('utf-8', { fatal: false });
  }
  _blankCell() { return { ch: ' ', fg: '', bg: '', bold: false, dim: false, italic: false, ul: false, inv: false }; }
  _makeRow(cols) { const row = new Array(cols); for (let i = 0; i < cols; i++) row[i] = this._blankCell(); return row; }
  _makeGrid(cols, rows) { const g = new Array(rows); for (let i = 0; i < rows; i++) g[i] = this._makeRow(cols); return g; }
  resize(cols, rows) {
    const nc = Math.max(10, cols || 80);
    const nr = Math.max(4, rows || 24);
    if (nc === this.cols && nr === this.rows) return;
    const ng = this._makeGrid(nc, nr);
    const mr = Math.min(this.rows, nr);
    const mc = Math.min(this.cols, nc);
    for (let r = 0; r < mr; r++) {
      for (let c = 0; c < mc; c++) ng[r][c] = this.grid[r][c];
    }
    this.grid = ng;
    this.cols = nc;
    this.rows = nr;
    if (this.r >= nr) this.r = nr - 1;
    if (this.c >= nc) this.c = nc - 1;
  }
  _scrollUp() {
    const top = this.grid.shift();
    if (!this.altSaved) {
      this.scrollback.push(top);
      if (this.scrollback.length > this.maxScrollback) this.scrollback.shift();
    }
    this.grid.push(this._makeRow(this.cols));
  }
  _newline() {
    if (this.r + 1 >= this.rows) this._scrollUp();
    else this.r++;
  }
  _putChar(ch) {
    if (this.c >= this.cols) {
      this.c = 0;
      this._newline();
    }
    const a = this.attr;
    this.grid[this.r][this.c] = { ch, fg: a.fg, bg: a.bg, bold: a.bold, dim: a.dim, italic: a.italic, ul: a.ul, inv: a.inv };
    this.c++;
  }
  writeBytes(bytes) {
    const text = this.decoder.decode(bytes, { stream: true });
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const code = text.charCodeAt(i);
      if (this.state === 0) {
        if (code === 0x1b) { this.state = 1; continue; }
        if (code === 0x0d) { this.c = 0; continue; }
        if (code === 0x0a || code === 0x0b || code === 0x0c) { this._newline(); continue; }
        if (code === 0x08) { if (this.c > 0) this.c--; continue; }
        if (code === 0x09) { const next = (Math.floor(this.c / 8) + 1) * 8; this.c = Math.min(this.cols - 1, next); continue; }
        if (code < 0x20 || code === 0x7f) continue;
        this._putChar(ch);
      } else if (this.state === 1) {
        if (ch === '[') { this.state = 2; this.csi = ''; }
        else if (ch === ']') { this.state = 3; }
        else if (ch === '7') { this.savedCursor = [this.r, this.c]; this.state = 0; }
        else if (ch === '8') { this.r = Math.min(this.rows - 1, this.savedCursor[0]); this.c = Math.min(this.cols - 1, this.savedCursor[1]); this.state = 0; }
        else if (ch === 'c') { this.grid = this._makeGrid(this.cols, this.rows); this.r = 0; this.c = 0; this.state = 0; }
        else { this.state = 0; }
      } else if (this.state === 2) {
        if (code >= 0x40 && code <= 0x7e) {
          this._execCsi(this.csi, ch);
          this.state = 0;
        } else {
          this.csi += ch;
        }
      } else if (this.state === 3) {
        if (code === 0x07) this.state = 0;
        else if (code === 0x1b) this.state = 4;
      } else if (this.state === 4) {
        this.state = 0;
      }
    }
  }
  _execCsi(raw, cmd) {
    const priv = raw.startsWith('?');
    const clean = priv ? raw.slice(1) : raw;
    const nums = clean === '' ? [] : clean.split(';').map((x) => parseInt(x, 10) || 0);
    const n1 = nums[0] || 1;
    if (priv) {
      if (cmd === 'h' || cmd === 'l') {
        const on = cmd === 'h';
        for (const p of nums) {
          if (p === 25) this.showCursor = on;
          else if (p === 1049 || p === 47) {
            if (on && !this.altSaved) {
              this.altSaved = { grid: this.grid, r: this.r, c: this.c };
              this.grid = this._makeGrid(this.cols, this.rows);
              this.r = 0; this.c = 0;
            } else if (!on && this.altSaved) {
              this.grid = this.altSaved.grid;
              this.r = Math.min(this.rows - 1, this.altSaved.r);
              this.c = Math.min(this.cols - 1, this.altSaved.c);
              this.altSaved = null;
            }
          }
        }
      }
      return;
    }
    if (cmd === 'A') this.r = Math.max(0, this.r - n1);
    else if (cmd === 'B') this.r = Math.min(this.rows - 1, this.r + n1);
    else if (cmd === 'C') this.c = Math.min(this.cols - 1, this.c + n1);
    else if (cmd === 'D') this.c = Math.max(0, this.c - n1);
    else if (cmd === 'G') this.c = Math.max(0, Math.min(this.cols - 1, (nums[0] || 1) - 1));
    else if (cmd === 'd') this.r = Math.max(0, Math.min(this.rows - 1, (nums[0] || 1) - 1));
    else if (cmd === 'H' || cmd === 'f') {
      this.r = Math.max(0, Math.min(this.rows - 1, (nums[0] || 1) - 1));
      this.c = Math.max(0, Math.min(this.cols - 1, (nums[1] || 1) - 1));
    } else if (cmd === 'J') {
      const m = nums[0] || 0;
      if (m === 2 || m === 3) {
        this.grid = this._makeGrid(this.cols, this.rows);
        if (m === 3) this.scrollback = [];
      } else if (m === 0) {
        for (let c = this.c; c < this.cols; c++) this.grid[this.r][c] = this._blankCell();
        for (let r = this.r + 1; r < this.rows; r++) this.grid[r] = this._makeRow(this.cols);
      } else if (m === 1) {
        for (let r = 0; r < this.r; r++) this.grid[r] = this._makeRow(this.cols);
        for (let c = 0; c <= this.c; c++) this.grid[this.r][c] = this._blankCell();
      }
    } else if (cmd === 'K') {
      const m = nums[0] || 0;
      if (m === 0) { for (let c = this.c; c < this.cols; c++) this.grid[this.r][c] = this._blankCell(); }
      else if (m === 1) { for (let c = 0; c <= this.c; c++) this.grid[this.r][c] = this._blankCell(); }
      else if (m === 2) { this.grid[this.r] = this._makeRow(this.cols); }
    } else if (cmd === 'P') {
      const row = this.grid[this.r];
      row.splice(this.c, n1);
      while (row.length < this.cols) row.push(this._blankCell());
    } else if (cmd === '@') {
      const row = this.grid[this.r];
      for (let i = 0; i < n1; i++) row.splice(this.c, 0, this._blankCell());
      if (row.length > this.cols) row.length = this.cols;
    } else if (cmd === 's') {
      this.savedCursor = [this.r, this.c];
    } else if (cmd === 'u') {
      this.r = Math.min(this.rows - 1, this.savedCursor[0]);
      this.c = Math.min(this.cols - 1, this.savedCursor[1]);
    } else if (cmd === 'm') {
      const ps = nums.length ? nums : [0];
      for (let i = 0; i < ps.length; i++) {
        const p = ps[i];
        if (p === 0) this.attr = { fg: '', bg: '', bold: false, dim: false, italic: false, ul: false, inv: false };
        else if (p === 1) this.attr.bold = true;
        else if (p === 2) this.attr.dim = true;
        else if (p === 3) this.attr.italic = true;
        else if (p === 4) this.attr.ul = true;
        else if (p === 7) this.attr.inv = true;
        else if (p === 22) { this.attr.bold = false; this.attr.dim = false; }
        else if (p === 23) this.attr.italic = false;
        else if (p === 24) this.attr.ul = false;
        else if (p === 27) this.attr.inv = false;
        else if (p >= 30 && p <= 37) this.attr.fg = ANSI_16[p - 30];
        else if (p === 39) this.attr.fg = '';
        else if (p >= 40 && p <= 47) this.attr.bg = ANSI_16[p - 40];
        else if (p === 49) this.attr.bg = '';
        else if (p >= 90 && p <= 97) this.attr.fg = ANSI_16[p - 90 + 8];
        else if (p >= 100 && p <= 107) this.attr.bg = ANSI_16[p - 100 + 8];
        else if ((p === 38 || p === 48) && i + 1 < ps.length) {
          const isFg = p === 38;
          if (ps[i + 1] === 5 && i + 2 < ps.length) {
            const col = ansi256Color(ps[i + 2]);
            if (isFg) this.attr.fg = col; else this.attr.bg = col;
            i += 2;
          } else if (ps[i + 1] === 2 && i + 4 < ps.length) {
            const col = `rgb(${ps[i + 2]},${ps[i + 3]},${ps[i + 4]})`;
            if (isFg) this.attr.fg = col; else this.attr.bg = col;
            i += 4;
          }
        }
      }
    }
  }
  _rowHtml(row, cursorCol) {
    let end = row.length - 1;
    while (end >= 0 && end !== cursorCol && row[end].ch === ' ' && !row[end].bg && !row[end].inv) end--;
    let out = '';
    for (let c = 0; c <= end; c++) {
      const cell = row[c];
      const ch = esc(cell.ch);
      const isCur = c === cursorCol;
      let st = '';
      const fg = cell.inv ? (cell.bg || '#0d1017') : cell.fg;
      const bg = cell.inv ? (cell.fg || '#e6edf3') : cell.bg;
      if (fg && !isCur) st += `color:${fg};`;
      if (bg && !isCur) st += `background:${bg};`;
      if (cell.bold) st += 'font-weight:700;';
      if (cell.dim) st += 'opacity:0.65;';
      if (cell.italic) st += 'font-style:italic;';
      if (cell.ul) st += 'text-decoration:underline;';
      if (isCur) out += `<span class="term-cursor">${ch}</span>`;
      else if (st) out += `<span style="${st}">${ch}</span>`;
      else out += ch;
    }
    return out;
  }
  renderHtml() {
    const lines = [];
    if (!this.altSaved) {
      for (const row of this.scrollback) lines.push(this._rowHtml(row, -1));
    }
    for (let r = 0; r < this.rows; r++) {
      const curCol = (this.showCursor && r === this.r) ? this.c : -1;
      lines.push(this._rowHtml(this.grid[r], curCol));
    }
    return lines.join('\n');
  }
}

let termES = null;
let termEmu = null;
let termRO = null;
let termRaf = 0;
let termResizeTimer = null;
let termCleanupVV = null;
let termCleanupSel = null;

function MachinesSection() {
  const isHub = isHubSig.value;
  const onlineMs = isHub
    ? machinesSig.value.map((m) => ({ ...m, online: m.online !== false }))
    : [{ id: '', device_id: '', name: localMachineNameSig.value || 'This computer', online: true }];
  const offlineMs = isHub ? offlineMachinesSig.value.map((m) => ({ ...m, online: false })) : [];
  const ms = [...onlineMs, ...offlineMs];
  const terms = terminalsSig.value;
  const active = activeTermSig.value;
  const activeMach = activeMachineSig.value;
  const machKey = (m) => (m && (m.id || m.device_id)) || '__local__';
  return html`
    <div class="sess-section-label">Machines</div>
    ${ms.length ? ms.map((m) => {
      const mTerms = m.online !== false ? terms.filter((t) => (t.machine_id || '') === (m.id || '')) : [];
      const isSelected = activeMach && machKey(activeMach) === machKey(m);
      return html`
        <div key=${machKey(m)}>
          <div class=${'mach-row' + (isSelected ? ' active' : '') + (m.online === false ? ' offline' : '')} onClick=${() => openMachineView(m)}>
            <span class="mach-label" title=${m.label || m.name || m.id}><span class=${'mach-dot' + (m.online === false ? ' offline' : '')}></span><span>${m.label || m.name || m.id}</span></span>
            ${m.online !== false ? html`<button class="mach-add" title=${`Open terminal on ${m.label || m.name || m.id}`} aria-label=${`Open terminal on ${m.label || m.name || m.id}`} onClick=${(e) => { e.stopPropagation(); openNewTerminal(m); }}>+</button>` : null}
          </div>
          ${mTerms.length ? html`<div class="mach-terms">
            ${mTerms.map((t) => html`
              <div key=${`${t.machine_id || ''}:${t.id}`} class=${'mach-term-row' + (active && active.id === t.id && (active.machine_id || '') === (t.machine_id || '') ? ' active' : '')} onClick=${() => openTerminalView(t)}>
                <span class="mach-term-name"><span>$_</span><span>${t.shell || 'shell'} · ${t.id}${t.alive === false ? ' (exited)' : ''}</span></span>
                <button class="mach-term-close" title="Close terminal" aria-label="Close terminal" onClick=${(e) => closeTerminal(t, e)} dangerouslySetInnerHTML=${{ __html: ICONS.rowDel }}></button>
              </div>`)}
          </div>` : null}
        </div>`;
    }) : html`<div class="mach-empty">No machines connected.</div>`}
  `;
}

let machinesMounted = false;
async function loadTerminals() {
  const host = el('machines-section');
  if (host && !machinesMounted) {
    renderUI(html`<${MachinesSection}/>`, host);
    machinesMounted = true;
  }
  const r = await api('/terminals');
  if (r.ok && r.data && Array.isArray(r.data.terminals)) {
    terminalsSig.value = r.data.terminals;
  }
}

function termQueryFor(t) {
  return t && t.machine_id ? `?machine=${encodeURIComponent(t.machine_id)}` : '';
}

async function openNewTerminal(m) {
  const qs = m && m.id ? `?machine=${encodeURIComponent(m.id)}` : '';
  const r = await api(`/terminals${qs}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(termLastSize || { cols: 100, rows: 30 }),
  });
  if (!r.ok || !r.data || !r.data.id) {
    uiAlert('Could not open terminal', (r.data && r.data.error) || 'Remote terminal request failed.');
    return;
  }
  const t = r.data;
  if (!t.machine) t.machine = (m && m.name) || localMachineNameSig.value || 'This computer';
  if (!t.machine_id && m && m.id) t.machine_id = m.id;
  await loadTerminals();
  openTerminalView(t);
}

async function closeTerminal(t, ev) {
  if (ev) ev.stopPropagation();
  await api(`/terminals/${encodeURIComponent(t.id)}${termQueryFor(t)}`, { method: 'DELETE' });
  const cur = activeTermSig.value;
  const wasActive = !!(cur && cur.id === t.id && (cur.machine_id || '') === (t.machine_id || ''));
  await loadTerminals();
  if (wasActive) {
    const mid = t.machine_id || '';
    const found = isHubSig.value
      ? machinesSig.value.find((m) => (m.id || '') === mid)
      : null;
    const mach = found || {
      id: mid,
      device_id: (found && found.device_id) || '',
      name: t.machine || localMachineNameSig.value || 'This computer',
      online: true,
    };
    openMachineView(mach);
  }
}

function hideTerminalView(restoreChat = false) {
  closeXterm();
  if (termES) { termES.close(); termES = null; }
  if (termRO) { termRO.disconnect(); termRO = null; }
  if (termCleanupVV) { termCleanupVV(); termCleanupVV = null; }
  if (termCleanupSel) { termCleanupSel(); termCleanupSel = null; }
  if (termRaf) { cancelAnimationFrame(termRaf); termRaf = 0; }
  clearTimeout(termResizeTimer);
  activeTermSig.value = null;
  const tv = el('term-view');
  if (tv) { tv.hidden = true; tv.innerHTML = ''; }
  const mp = el('main-pane');
  if (mp) {
    mp.classList.remove('is-terminal');
    if (restoreChat && !state.sid) mp.classList.add('is-new-chat');
  }
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Input by POST (phones, and computers without the WebSocket): one request at
// a time for each terminal, with what was typed meanwhile in the next, so keys
// arrive in the order they were pressed.
const termPosts = new Map();
async function postTermInput(t, bytes) {
  const key = `${t.machine_id || ''}:${t.id}:${t.created_ms || 0}`;
  const waiting = termPosts.get(key);
  if (waiting) { waiting.push(bytes); return; }
  const queue = [bytes];
  termPosts.set(key, queue);
  while (queue.length) {
    let bin = '';
    for (const b of queue.splice(0)) for (let i = 0; i < b.length; i += 8192) bin += String.fromCharCode.apply(null, b.subarray(i, i + 8192));
    await api(`/terminals/${encodeURIComponent(t.id)}/input${termQueryFor(t)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ b64: btoa(bin) }),
    });
  }
  termPosts.delete(key);
}

function sendTermInput(t, str) {
  if (str) postTermInput(t, new TextEncoder().encode(str));
}

function postTermSize(t, cols, rows) {
  return api(`/terminals/${encodeURIComponent(t.id)}/resize${termQueryFor(t)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cols, rows }),
  });
}

function mapTermSpecialKey(e) {
  if (e.metaKey) return null;
  if (e.ctrlKey && !e.altKey) {
    const k = e.key.toLowerCase();
    // Let Ctrl+V / Ctrl+Shift+V paste via the native paste event.
    if (k === 'v') return null;
    // Let Ctrl+C copy when text is selected; otherwise send ETX (\x03).
    if (k === 'c') {
      const sel = window.getSelection ? window.getSelection().toString() : '';
      if (sel) return null;
      return '\x03';
    }
    if (e.shiftKey) return null;
    if (k.length === 1 && k >= 'a' && k <= 'z') {
      return String.fromCharCode(k.charCodeAt(0) - 96);
    }
    if (k === '[') return '\x1b';
    if (k === '\\') return '\x1c';
    if (k === ']') return '\x1d';
    return null;
  }
  if (e.key === 'Enter') return '\r';
  if (e.key === 'Backspace') return '\x7f';
  if (e.key === 'Tab') return '\t';
  if (e.key === 'Escape') return '\x1b';
  if (e.key === 'ArrowUp') return '\x1b[A';
  if (e.key === 'ArrowDown') return '\x1b[B';
  if (e.key === 'ArrowRight') return '\x1b[C';
  if (e.key === 'ArrowLeft') return '\x1b[D';
  if (e.key === 'Home') return '\x1b[H';
  if (e.key === 'End') return '\x1b[F';
  if (e.key === 'Delete') return '\x1b[3~';
  if (e.key === 'PageUp') return '\x1b[5~';
  if (e.key === 'PageDown') return '\x1b[6~';
  return null;
}

function normalizePastedTermText(txt) {
  return String(txt || '').replace(/\r\n/g, '\r').replace(/\n/g, '\r');
}

async function copyTextWithFallback(txt) {
  if (!txt) return false;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(txt);
      return true;
    } catch (_) {}
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = txt;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;font-size:16px;';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return !!ok;
  } catch (_) {
    return false;
  }
}

// Desktop browsers draw terminals with xterm.js (web/term.js). Touch screens
// keep MiniTerm, whose text the phone can select. For trying the other one:
// localStorage hxo-term = 'xterm' or 'mini'.
let termAssetsFailed = false;
function useXterm() {
  let want = '';
  try { want = localStorage.getItem('hxo-term') || ''; } catch (_) {}
  if (termAssetsFailed || want === 'mini') return false;
  return want === 'xterm' || !matchMedia('(pointer: coarse)').matches;
}

let termAssets = null;
function loadTermAssets() {
  if (termAssets) return termAssets;
  const { css, xterm, term } = el('term-view').dataset;
  const add = (tag, props) => new Promise((ok, fail) => {
    const n = Object.assign(document.createElement(tag), props, { onload: ok, onerror: () => fail(new Error(`could not load ${props.src || props.href}`)) });
    document.head.appendChild(n);
  });
  termAssets = Promise.all([
    add('link', { rel: 'stylesheet', href: css }),
    add('script', { src: xterm }).then(() => add('script', { src: term })),
  ]);
  return termAssets;
}

let xtermView = null; // the open terminal (HxoTerm.open), or null
let termLastSize = null; // the size a new terminal starts at

function closeXterm() {
  if (xtermView) xtermView.dispose();
  xtermView = null;
}

async function openXterm(t) {
  const shown = activeTermSig.value;
  const host = el('term-body');
  host.className = 'term-body xt-host';
  host.innerHTML = '';
  el('term-bar').remove();
  el('term-input').remove();
  try {
    await loadTermAssets();
  } catch (_) {
    // A page older than the server asks for files it no longer has.
    termAssetsFailed = true;
    if (activeTermSig.value === shown) openTerminalView(t);
    return;
  }
  if (activeTermSig.value !== shown) return; // another view was opened meanwhile
  const base = `/terminals/${encodeURIComponent(t.id)}`;
  const q = (seqName, seq) => `?created=${t.created_ms || 0}&${seqName}=${seq}${t.machine_id ? `&machine=${encodeURIComponent(t.machine_id)}` : ''}`;
  const state = (text, cls) => {
    const pill = el('term-status-pill');
    if (pill) { pill.className = `term-status ${cls}`; pill.textContent = text; }
  };
  xtermView = HxoTerm.open(host, {
    wsUrl: (seq) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${base}/ws${q('seq', seq)}`,
    streamUrl: (seq) => `${base}/stream${q('after', seq)}`,
    post: (what, body) => (what === 'input' ? postTermInput(t, body) : postTermSize(t, body.cols, body.rows)),
    copy: copyTextWithFallback,
    onSize: (cols, rows) => { termLastSize = { cols, rows }; },
    onState: (s) => state(s, s === 'running' ? 'alive' : 'waiting'),
    onExit: (code) => { state(`exited (${code})`, 'exited'); loadTerminals(); },
    onGone: () => { state('closed', 'exited'); loadTerminals(); },
  });
}

function openTerminalView(t) {
  hideMachineView();
  closeNarrowOverlays();
  if (termES) { termES.close(); termES = null; }
  if (termRO) { termRO.disconnect(); termRO = null; }
  if (termCleanupVV) { termCleanupVV(); termCleanupVV = null; }
  if (termCleanupSel) { termCleanupSel(); termCleanupSel = null; }
  closeXterm();
  activeTermSig.value = { ...t };
  const mp = el('main-pane');
  if (mp) { mp.classList.remove('is-new-chat'); mp.classList.add('is-terminal'); }
  const tv = el('term-view');
  if (!tv) return;
  tv.hidden = false;
  tv.innerHTML =
    `<textarea id="term-input" class="term-input" autocapitalize="off" autocorrect="off" autocomplete="off" spellcheck="false" enterkeyhint="send" aria-label="Terminal input"></textarea>` +
    `<div class="term-topbar">` +
      `<div class="term-topbar-left">` +
        `<span class="mach-dot"></span>` +
        `<span class="term-machine-pill">${esc(t.machine || localMachineNameSig.value || 'This computer')}</span>` +
        `<span class="term-shell-pill">${esc(t.shell || 'shell')} · ${esc(t.id)}</span>` +
        `<span id="term-status-pill" class="term-status ${t.alive === false ? 'exited' : 'alive'}">${t.alive === false ? 'exited' : 'running'}</span>` +
      `</div>` +
      `<div class="term-topbar-actions">` +
        `<button class="term-btn" id="term-back-btn">Back to Chat</button>` +
        `<button class="term-btn danger" id="term-close-btn">Close Terminal</button>` +
      `</div>` +
    `</div>` +
    `<div id="term-body" class="term-body"><pre id="term-screen" class="term-screen"></pre></div>` +
    `<div class="term-bar" id="term-bar">` +
      `<button type="button" class="term-key" id="tk-copy" title="Copy selection or visible output">Copy</button>` +
      `<button type="button" class="term-key" id="tk-paste" title="Paste from clipboard">Paste</button>` +
      `<span class="term-bar-sep"></span>` +
      `<button type="button" class="term-key" data-seq="ctrl-c" title="Send Ctrl+C">Ctrl+C</button>` +
      `<button type="button" class="term-key" data-seq="esc" title="Send Escape">Esc</button>` +
      `<button type="button" class="term-key" data-seq="tab" title="Send Tab">Tab</button>` +
      `<span class="term-bar-sep"></span>` +
      `<button type="button" class="term-key" data-seq="up" aria-label="Up arrow">↑</button>` +
      `<button type="button" class="term-key" data-seq="down" aria-label="Down arrow">↓</button>` +
      `<button type="button" class="term-key" data-seq="left" aria-label="Left arrow">←</button>` +
      `<button type="button" class="term-key" data-seq="right" aria-label="Right arrow">→</button>` +
      `<span class="term-bar-sep"></span>` +
      `<button type="button" class="term-key" id="tk-kbd" title="Open keyboard">⌨</button>` +
    `</div>`;

  el('term-back-btn').onclick = () => hideTerminalView(true);
  el('term-close-btn').onclick = () => closeTerminal(t);

  if (useXterm()) { openXterm(t); return; }

  const inputEl = el('term-input');
  const body = el('term-body');
  const screen = el('term-screen');
  termEmu = new MiniTerm(t.cols || 100, t.rows || 30);

  // Keep a single sentinel space in the textarea so mobile Backspace always
  // triggers beforeinput/input even when no characters were typed yet.
  const SENTINEL = ' ';
  const resetInput = () => {
    if (!inputEl) return;
    inputEl.value = SENTINEL;
    try { inputEl.setSelectionRange(SENTINEL.length, SENTINEL.length); } catch (_) {}
  };
  const focusInput = () => {
    if (!inputEl) return;
    resetInput();
    try { inputEl.focus({ preventScroll: true }); } catch (_) { inputEl.focus(); }
  };
  resetInput();

  const isTermTextSelected = () => {
    if (!window.getSelection) return false;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString()) return false;
    return !!(body && (body.contains(sel.anchorNode) || body.contains(sel.focusNode)));
  };

  let dirtyWhileSelected = false;
  const flushRender = () => {
    termRaf = 0;
    if (!termEmu || !screen) return;
    // Do not replace DOM nodes while the user is selecting text (preserves iOS/Android copy menu).
    if (isTermTextSelected()) {
      dirtyWhileSelected = true;
      return;
    }
    dirtyWhileSelected = false;
    screen.innerHTML = termEmu.renderHtml();
    body.scrollTop = body.scrollHeight;
  };
  const scheduleRender = () => {
    if (!termRaf) termRaf = requestAnimationFrame(flushRender);
  };
  const onSelectionChange = () => {
    if (dirtyWhileSelected && !isTermTextSelected()) {
      dirtyWhileSelected = false;
      scheduleRender();
    }
  };
  document.addEventListener('selectionchange', onSelectionChange);
  termCleanupSel = () => document.removeEventListener('selectionchange', onSelectionChange);

  let composing = false;
  let handledBeforeInput = false;

  inputEl.addEventListener('compositionstart', () => { composing = true; });
  inputEl.addEventListener('compositionend', () => {
    composing = false;
    let val = inputEl.value;
    if (val.startsWith(SENTINEL)) val = val.slice(SENTINEL.length);
    if (val) sendTermInput(t, normalizePastedTermText(val));
    resetInput();
  });

  inputEl.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const seq = mapTermSpecialKey(e);
    if (seq !== null) {
      e.preventDefault();
      sendTermInput(t, seq);
      resetInput();
    }
  });

  inputEl.addEventListener('beforeinput', (e) => {
    handledBeforeInput = false;
    if (composing) return;
    if (e.inputType === 'deleteContentBackward') {
      e.preventDefault();
      handledBeforeInput = true;
      sendTermInput(t, '\x7f');
      resetInput();
      return;
    }
    if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') {
      e.preventDefault();
      handledBeforeInput = true;
      sendTermInput(t, '\r');
      resetInput();
      return;
    }
  });

  inputEl.addEventListener('input', () => {
    if (composing) return;
    if (handledBeforeInput) {
      handledBeforeInput = false;
      resetInput();
      return;
    }
    let val = inputEl.value;
    if (val === '') {
      // Backspace deleted the sentinel space on browsers that skip beforeinput.
      sendTermInput(t, '\x7f');
      resetInput();
      return;
    }
    if (val.startsWith(SENTINEL)) val = val.slice(SENTINEL.length);
    if (val) sendTermInput(t, normalizePastedTermText(val));
    resetInput();
  });

  inputEl.addEventListener('paste', (e) => {
    const txt = (e.clipboardData || window.clipboardData).getData('text');
    if (txt) {
      e.preventDefault();
      sendTermInput(t, normalizePastedTermText(txt));
      resetInput();
    }
  });

  // Focus the real textarea on a short tap/click unless the user is selecting text
  // or long-pressing (iOS/Android long-press opens the native selection/Copy menu).
  let downX = 0;
  let downY = 0;
  let downAt = 0;
  body.addEventListener('pointerdown', (e) => {
    downX = e.clientX;
    downY = e.clientY;
    downAt = Date.now();
  });
  body.addEventListener('click', (e) => {
    const dx = Math.abs(e.clientX - downX);
    const dy = Math.abs(e.clientY - downY);
    const dt = Date.now() - downAt;
    if (!isTermTextSelected() && dx < 8 && dy < 8 && dt < 350) {
      focusInput();
    }
  });

  // Accessory bar: prevent focus loss on BOTH touchstart and mousedown so the
  // iOS virtual keyboard stays up when tapping keys like Ctrl+C, Copy, Paste.
  const bar = el('term-bar');
  const seqMap = {
    'ctrl-c': '\x03',
    'esc': '\x1b',
    'tab': '\t',
    'up': '\x1b[A',
    'down': '\x1b[B',
    'left': '\x1b[D',
    'right': '\x1b[C',
  };
  const bindTermKey = (btn, handler) => {
    if (!btn) return;
    let tx = 0;
    let ty = 0;
    let lastTouchAt = 0;
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches[0]) {
        tx = e.touches[0].clientX;
        ty = e.touches[0].clientY;
      }
      e.preventDefault();
    }, { passive: false });
    btn.addEventListener('touchend', (e) => {
      e.preventDefault();
      const ct = e.changedTouches && e.changedTouches[0];
      if (ct && (Math.abs(ct.clientX - tx) > 12 || Math.abs(ct.clientY - ty) > 12)) return;
      lastTouchAt = Date.now();
      handler();
    }, { passive: false });
    btn.addEventListener('click', (e) => {
      if (Date.now() - lastTouchAt < 500) {
        e.preventDefault();
        return;
      }
      handler();
    });
  };
  bar.querySelectorAll('[data-seq]').forEach((btn) => {
    bindTermKey(btn, () => {
      const seq = seqMap[btn.getAttribute('data-seq')];
      if (seq) sendTermInput(t, seq);
      if (document.activeElement !== inputEl) focusInput();
    });
  });
  bindTermKey(el('tk-kbd'), () => focusInput());
  bindTermKey(el('tk-copy'), async () => {
    const sel = window.getSelection ? window.getSelection().toString() : '';
    const txt = sel || (screen ? screen.innerText.replace(/\n+$/, '') : '');
    const ok = await copyTextWithFallback(txt);
    const btn = el('tk-copy');
    if (btn && ok) {
      btn.textContent = 'Copied';
      setTimeout(() => { if (el('tk-copy')) el('tk-copy').textContent = 'Copy'; }, 1200);
    }
  });
  bindTermKey(el('tk-paste'), async () => {
    if (navigator.clipboard && navigator.clipboard.readText) {
      try {
        const txt = await navigator.clipboard.readText();
        if (txt) {
          sendTermInput(t, normalizePastedTermText(txt));
          return;
        }
      } catch (_) {}
    }
    if (document.activeElement !== inputEl) focusInput();
  });

  focusInput();

  // Measure monospace cell dimensions and sync PTY size via ResizeObserver.
  const measureAndResize = () => {
    const probe = document.createElement('span');
    probe.textContent = 'MMMMMMMMMM';
    probe.style.cssText = 'position:absolute;visibility:hidden;font:inherit;white-space:pre;';
    body.appendChild(probe);
    const rect = probe.getBoundingClientRect();
    probe.remove();
    const cw = (rect.width / 10) || 8;
    const ch = rect.height || 18;
    const cols = Math.max(20, Math.floor((body.clientWidth - 28) / cw));
    const rows = Math.max(8, Math.floor((body.clientHeight - 20) / ch));
    if (termEmu && (cols !== termEmu.cols || rows !== termEmu.rows)) {
      termEmu.resize(cols, rows);
      scheduleRender();
      clearTimeout(termResizeTimer);
      termResizeTimer = setTimeout(() => {
        postTermSize(t, cols, rows);
      }, 120);
    }
  };
  if (typeof ResizeObserver !== 'undefined') {
    termRO = new ResizeObserver(measureAndResize);
    termRO.observe(body);
  }
  if (window.visualViewport) {
    const onVV = () => {
      requestAnimationFrame(() => {
        if (!el('term-body')) return;
        measureAndResize();
        body.scrollTop = body.scrollHeight;
      });
    };
    window.visualViewport.addEventListener('resize', onVV);
    termCleanupVV = () => {
      window.visualViewport.removeEventListener('resize', onVV);
    };
  }
  setTimeout(measureAndResize, 40);

  // Connect SSE output stream (scrollback replay + live chunks + exit).
  const es = new EventSource(`/terminals/${encodeURIComponent(t.id)}/stream${termQueryFor(t)}`);
  termES = es;
  es.addEventListener('data', (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg && msg.b64 && termEmu) {
        termEmu.writeBytes(b64ToBytes(msg.b64));
        scheduleRender();
      }
    } catch (_) {}
  });
  es.addEventListener('exit', (ev) => {
    let code = 0;
    try { code = JSON.parse(ev.data).code || 0; } catch (_) {}
    const pill = el('term-status-pill');
    if (pill) { pill.className = 'term-status exited'; pill.textContent = `exited (${code})`; }
    es.close();
    if (termES === es) termES = null;
    loadTerminals();
  });
}

function fmtUptime(secs) {
  const s = Math.max(0, Number(secs || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

function hideMachineView(restoreChat = false) {
  activeMachineSig.value = null;
  const mv = el('machine-view');
  if (mv) { mv.hidden = true; mv.innerHTML = ''; }
  const mp = el('main-pane');
  if (mp) {
    mp.classList.remove('is-machine');
    if (restoreChat && !state.sid) mp.classList.add('is-new-chat');
  }
}

async function openMachineView(m) {
  hideTerminalView();
  closeNarrowOverlays();
  activeMachineSig.value = { ...m };
  const mp = el('main-pane');
  if (mp) { mp.classList.remove('is-new-chat'); mp.classList.add('is-machine'); }
  const mv = el('machine-view');
  if (!mv) return;
  mv.hidden = false;
  const fallbackName = (m && (m.name || m.id)) || localMachineNameSig.value || 'This computer';
  mv.innerHTML = `<div class="md-wrap"><div class="md-head"><div class="md-title-group"><h2 class="md-title">${esc(fallbackName)}</h2></div><div class="md-actions"><button class="btn btn-sm" id="md-back-btn">Back to Chat</button></div></div><div class="md-empty">Loading machine info...</div></div>`;
  const backInit = el('md-back-btn');
  if (backInit) backInit.onclick = () => hideMachineView(true);

  const targetId = (m && (m.id || m.device_id)) || '';
  const url = targetId ? `/machines/${encodeURIComponent(targetId)}/info` : '/machine/info';
  const [infoRes] = await Promise.all([api(url), loadTerminals()]);
  if (!activeMachineSig.value) return;
  const info = (infoRes.ok && infoRes.data) ? infoRes.data : {
    id: targetId,
    device_id: (m && m.device_id) || '',
    name: fallbackName,
    computer_name: fallbackName,
    online: m ? m.online !== false : true,
    created_ms: (m && m.created_ms) || 0,
    last_ms: (m && m.last_ms) || 0,
  };
  const isOnline = info.online !== false;
  const dispName = info.name || info.computer_name || fallbackName;
  const osArch = [info.os, info.arch].filter(Boolean).join(' / ') || '—';
  const modelText = [info.provider, info.model].filter(Boolean).join(' · ') || '—';
  const updText = info.update_mode ? `${info.update_mode}${info.update_channel ? ` (${info.update_channel})` : ''}` : '—';
  const machId = info.id || (m && m.id) || '';
  const devId = info.device_id || (m && m.device_id) || '';
  const mTerms = isOnline ? terminalsSig.value.filter((t) => (t.machine_id || '') === machId) : [];
  const allSess = Array.isArray(sessionsSig.value) ? sessionsSig.value : [];
  const mSessions = isHubSig.value
    ? allSess.filter((s) => !s.archived && (s.machine_id ? s.machine_id === machId : s.remote_control === dispName || (m && m.name && s.remote_control === m.name)))
    : allSess.filter((s) => !s.archived);
  const recentSessions = mSessions.slice(0, 12);

  mv.innerHTML =
    `<div class="md-wrap">` +
      `<div class="md-head">` +
        `<div class="md-title-group">` +
          `<h2 class="md-title">${esc(dispName)}</h2>` +
          `<span class="md-badge ${isOnline ? 'online' : 'offline'}"><span class="mach-dot${isOnline ? '' : ' offline'}"></span>${isOnline ? 'Online' : 'Offline'}</span>` +
        `</div>` +
        `<div class="md-actions">` +
          (isOnline ? `<button class="btn btn-sm btn-accent" id="md-new-term-btn">+ New Terminal</button>` : '') +
          (isOnline ? `<button class="btn btn-sm" id="md-new-chat-btn">+ New Chat</button>` : '') +
          (isHubSig.value && devId ? `<button class="btn btn-sm" id="md-rename-btn">Rename</button>` : '') +
          `<button class="btn btn-sm" id="md-refresh-btn">Refresh</button>` +
          `<button class="btn btn-sm" id="md-back-btn">Back to Chat</button>` +
        `</div>` +
      `</div>` +
      `<div class="md-grid">` +
        `<div class="md-card">` +
          `<div class="md-card-title">Version &amp; Build</div>` +
          `<div class="md-kv">` +
            `<div class="md-row"><span class="md-k">hxo version</span><span class="md-v" title="${esc(info.hxo_version || '—')}">${esc(info.hxo_version || '—')}</span></div>` +
            `<div class="md-row"><span class="md-k">Build ID</span><span class="md-v" title="${esc(info.build_id || '—')}">${esc(info.build_id || '—')}</span></div>` +
            (info.xo_version ? `<div class="md-row"><span class="md-k">xo version</span><span class="md-v" title="${esc(info.xo_version)}">${esc(info.xo_version)}</span></div>` : '') +
            `<div class="md-row"><span class="md-k">Update policy</span><span class="md-v">${esc(updText)}</span></div>` +
          `</div>` +
        `</div>` +
        `<div class="md-card">` +
          `<div class="md-card-title">System</div>` +
          `<div class="md-kv">` +
            `<div class="md-row"><span class="md-k">OS / Arch</span><span class="md-v">${esc(osArch)}</span></div>` +
            `<div class="md-row"><span class="md-k">Hostname</span><span class="md-v" title="${esc(info.computer_name || dispName)}">${esc(info.computer_name || dispName)}</span></div>` +
            `<div class="md-row"><span class="md-k">Uptime</span><span class="md-v">${isOnline && info.uptime_s != null ? esc(fmtUptime(info.uptime_s)) : '—'}</span></div>` +
          `</div>` +
        `</div>` +
        `<div class="md-card">` +
          `<div class="md-card-title">Environment</div>` +
          `<div class="md-kv">` +
            `<div class="md-row"><span class="md-k">Workspace</span><span class="md-v" title="${esc(info.workspace || '—')}">${esc(info.workspace || '—')}</span></div>` +
            `<div class="md-row"><span class="md-k">Provider / Model</span><span class="md-v" title="${esc(modelText)}">${esc(modelText)}</span></div>` +
            `<div class="md-row"><span class="md-k">Remote terminal</span><span class="md-v ${info.allow_remote_terminal === false ? 'off' : (isOnline ? 'ok' : 'off')}">${!isOnline ? '—' : (info.allow_remote_terminal === false ? 'Disabled' : 'Enabled')}</span></div>` +
          `</div>` +
        `</div>` +
        `<div class="md-card">` +
          `<div class="md-card-title">Connection</div>` +
          `<div class="md-kv">` +
            `<div class="md-row"><span class="md-k">Status</span><span class="md-v ${isOnline ? 'ok' : 'off'}">${isOnline ? 'Connected' : 'Disconnected'}</span></div>` +
            `<div class="md-row"><span class="md-k">Connected since</span><span class="md-v">${info.created_ms ? esc(fmtWhen(info.created_ms)) : '—'}</span></div>` +
            `<div class="md-row"><span class="md-k">Last seen</span><span class="md-v">${info.last_ms ? esc(fmtWhen(info.last_ms)) : (isOnline ? 'Now' : '—')}</span></div>` +
            `<div class="md-row"><span class="md-k">Terminals / Chats</span><span class="md-v">${Number(info.open_terminals_count || mTerms.length)} / ${Number(info.active_sessions_count || mSessions.length)}</span></div>` +
          `</div>` +
        `</div>` +
      `</div>` +
      `<div class="md-section">` +
        `<div class="md-section-head"><span class="md-card-title">Active Terminal Sessions (${mTerms.length})</span></div>` +
        `<div class="md-list" id="md-term-list">` +
          (mTerms.length
            ? mTerms.map((t, idx) =>
                `<div class="md-item" data-term-idx="${idx}">` +
                  `<span class="md-item-main"><span>$_</span><span>${esc(t.shell || 'shell')} · ${esc(t.id)}${t.alive === false ? ' (exited)' : ''}</span></span>` +
                  `<span class="md-item-meta">${esc(t.cwd || '')} <button class="mach-term-close" data-term-close="${idx}" title="Close terminal" aria-label="Close terminal">${ICONS.rowDel}</button></span>` +
                `</div>`).join('')
            : `<div class="md-empty">${isOnline ? 'No active terminals on this machine.' : 'Machine is offline.'}</div>`) +
        `</div>` +
      `</div>` +
      `<div class="md-section">` +
        `<div class="md-section-head"><span class="md-card-title">Recent Chat Sessions (${mSessions.length})</span></div>` +
        `<div class="md-list" id="md-sess-list">` +
          (recentSessions.length
            ? recentSessions.map((s) =>
                `<div class="md-item" data-sid="${esc(s.id)}">` +
                  `<span class="md-item-main"><span>${esc(s.name || s.id)}</span></span>` +
                  `<span class="md-item-meta">${esc(s.model || '')}${s.updated_ms ? ` · ${esc(fmtWhen(s.updated_ms))}` : ''}</span>` +
                `</div>`).join('')
            : `<div class="md-empty">No recent chats on this machine.</div>`) +
        `</div>` +
      `</div>` +
    `</div>`;

  el('md-back-btn').onclick = () => hideMachineView(true);
  el('md-refresh-btn').onclick = () => openMachineView({ id: machId, device_id: devId, name: dispName, online: isOnline });
  const ntBtn = el('md-new-term-btn');
  if (ntBtn) ntBtn.onclick = () => openNewTerminal({ id: machId, device_id: devId, name: dispName, online: isOnline });
  const ncBtn = el('md-new-chat-btn');
  if (ncBtn) ncBtn.onclick = () => {
    if (isHubSig.value && machId) setSelectedMachine(machId, true);
    newSession(true);
  };
  const rnBtn = el('md-rename-btn');
  if (rnBtn) rnBtn.onclick = async () => {
    await renameDevice(devId, dispName);
    openMachineView({ id: machId, device_id: devId, name: dispName, online: isOnline });
  };
  mv.querySelectorAll('[data-term-idx]').forEach((row) => {
    const idx = Number(row.getAttribute('data-term-idx'));
    row.onclick = () => { if (mTerms[idx]) openTerminalView(mTerms[idx]); };
  });
  mv.querySelectorAll('[data-term-close]').forEach((btn) => {
    const idx = Number(btn.getAttribute('data-term-close'));
    btn.onclick = async (e) => {
      e.stopPropagation();
      if (mTerms[idx]) {
        await closeTerminal(mTerms[idx], e);
        openMachineView({ id: machId, device_id: devId, name: dispName, online: isOnline });
      }
    };
  });
  mv.querySelectorAll('[data-sid]').forEach((row) => {
    const sid = row.getAttribute('data-sid');
    row.onclick = () => { if (sid) selectSession(sid, true); };
  });
}
