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
  rightTab: 'files',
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

function copyCode(btn) {
  const pre = btn.closest('.md-code').querySelector('pre');
  if (!pre) return;
  if (navigator.clipboard) {
    navigator.clipboard.writeText(pre.textContent || '');
  }
  const old = btn.textContent;
  btn.textContent = 'Copied';
  setTimeout(() => { btn.textContent = old; }, 1200);
}

function renderInline(txt) {
  const codes = [];
  let s = esc(txt).replace(/`([^`\n]+)`/g, (_, c) => {
    codes.push(`<code>${c}</code>`);
    return `@@CODE_${codes.length - 1}@@`;
  });
  s = s.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
  );
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  s = s.replace(
    /(^|[^*\w])\*([^\s*][^*\n]*?[^\s*]|[^\s*])\*(?=[^*\w]|$)/g,
    '$1<em>$2</em>'
  );
  return s.replace(/@@CODE_(\d+)@@/g, (_, i) => codes[Number(i)] || '');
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
      out.push(`<table><thead><tr>${hdr}</tr></thead><tbody>${rows.join('')}</tbody></table>`);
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

function toggleMermaidSource(btn) {
  const card = btn.closest('.md-mermaid');
  if (!card) return;
  const svgBox = card.querySelector('.mermaid-svg');
  const srcBox = card.querySelector('.mermaid-src');
  if (!svgBox || !srcBox) return;
  const showingSrc = !srcBox.hidden;
  srcBox.hidden = showingSrc;
  svgBox.hidden = !showingSrc;
  btn.textContent = showingSrc ? 'Source' : 'Diagram';
}

function copyMermaid(btn) {
  const card = btn.closest('.md-mermaid');
  const pre = card && card.querySelector('.mermaid-src code');
  if (!pre) return;
  if (navigator.clipboard) navigator.clipboard.writeText(pre.textContent || '');
  const old = btn.textContent;
  btn.textContent = 'Copied';
  setTimeout(() => { btn.textContent = old; }, 1200);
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
      if (tog) { tog.hidden = false; tog.textContent = 'Source'; }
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
          `<button class="btn btn-sm mermaid-toggle" hidden onclick="toggleMermaidSource(this)">Source</button>` +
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
  return `${prefix} ${esc(name)}${brief ? ` · <span style="font-weight:400;opacity:0.85;">${esc(brief)}</span>` : ''}`;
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
function setTurnRunning(on) { document.body.classList.toggle('turn-running', !!on); }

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
  document.title = title;
  document.documentElement.setAttribute('data-palette', state.palette);
  setModeBadge((m && m.mode) || 'edit');
  renderRightPanels((m && m.panels) || []);
}

function greetingForHour() {
  const hr = new Date().getHours();
  if (hr >= 5 && hr < 12) return 'Morning thoughts';
  if (hr >= 12 && hr < 17) return 'Afternoon thoughts';
  if (hr >= 17 && hr < 22) return 'Evening thoughts';
  return 'Late-night thoughts';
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
    if (gr) gr.textContent = greetingForHour();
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
    setServerModel(health.model, health.effort);
    modelsSig.value = state.availableModels.slice();
    choicesSig.value = Array.isArray(health.model_choices) && health.model_choices.length
      ? health.model_choices
      : state.availableModels.map((m) => ({ provider: health.provider || '', model: m }));
  }
  if (resetDrafts || !state.draftTouched) {
    state.draftModel = state.serverModel || state.draftModel || '';
    state.draftEffort = state.serverEffort || 'high';
    state.draftMode = state.serverMode || 'edit';
    state.draftWorkspace = state.serverWorkspace || '.';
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
  renderMermaidBlocks(el('chat'));
}

async function refreshHealth() {
  const r = await api('/health');
  if (r.ok) {
    usageSig.value = { ...usageSig.value, tools: Number(r.data.active_tools || 0), plugins: Number(r.data.plugins || 0) };
    state.serverMode = r.data.mode;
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

function renderRightPanels(panels) {
  const app = el('app-root');
  const tabs = el('right-tabs');
  if (!panels || panels.length === 0) {
    app.classList.remove('has-right');
    tabs.innerHTML = '';
    el('right-body').innerHTML = '';
    return;
  }
  app.classList.add('has-right');
  if (!panels.some((p) => p.id === state.rightTab)) {
    state.rightTab = panels[0].id;
  }
  tabs.innerHTML = panels
    .map(
      (p) =>
        `<button class="btn btn-sm ${p.id === state.rightTab ? 'btn-accent' : ''}" onclick="selectRightTab('${esc(p.id)}')">${esc(p.title || p.id)}</button>`
    )
    .join('');
  const cur = panels.find((p) => p.id === state.rightTab) || panels[0];
  if (cur.kind === 'workspace_files') {
    loadWorkspaceFiles();
  } else if (cur.kind === 'team_bus') {
    loadTeamPanel();
  } else {
    el('right-body').innerHTML =
      cur.html || `<div style="color:var(--muted)">Plugin panel: ${esc(cur.title || cur.id)}</div>`;
  }
}

async function loadTeamPanel() {
  const rb = el('right-body');
  if (!rb) return;
  const [sr, mr] = await Promise.all([api('/sessions'), api('/team/messages')]);
  const sessions = (sr.ok && Array.isArray(sr.data)) ? sr.data : [];
  const msgs = (mr.ok && Array.isArray(mr.data)) ? mr.data : [];
  const opts = [
    `<option value="*">* (Broadcast all)</option>`,
    ...sessions.map((s) => `<option value="${esc(s.name || s.id)}">${esc(s.name ? `${s.name} (${s.id})` : s.id)}</option>`),
  ].join('');
  let html =
    `<div class="files-head"><span style="color:var(--muted)">${sessions.length} peer sessions</span>` +
    `<button class="btn btn-sm" onclick="loadTeamPanel()">Refresh</button></div>`;
  html += `<div style="display:flex;flex-direction:column;gap:4px;margin-bottom:10px;">` +
    sessions.map((s) => {
      const label = s.name ? `<strong>${esc(s.name)}</strong> <span style="color:var(--muted);font-size:11px;">${esc(s.id)}</span>` : `<span>${esc(s.id)}</span>`;
      const active = s.id === state.sid ? ' style="border-color:var(--accent);"' : '';
      return `<div class="file-row"${active} onclick="selectSession('${esc(s.id)}', true)">` +
        `<div style="display:flex;justify-content:space-between;gap:6px;"><span>${label}</span>` +
        `<span style="color:var(--muted);font-size:11px;">${esc(s.status)} · ${esc(s.mode)}</span></div></div>`;
    }).join('') +
    `</div>`;
  html +=
    `<div style="border-top:1px solid var(--border);padding-top:8px;margin-bottom:10px;">` +
    `<div style="font-size:11.5px;color:var(--muted);margin-bottom:4px;">Send message from current session:</div>` +
    `<select id="team-to" style="width:100%;margin-bottom:4px;padding:4px 6px;background:var(--surface-2);color:var(--text);border:1px solid var(--border);border-radius:6px;font-size:12px;">${opts}</select>` +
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
}

async function sendTeamPanelMsg() {
  const sid = await ensureSession(false);
  const toEl = el('team-to');
  const msgEl = el('team-msg');
  if (!sid || !toEl || !msgEl) return;
  const to = toEl.value.trim();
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

function selectRightTab(id) {
  state.rightTab = id;
  renderRightPanels((state.manifest && state.manifest.panels) || []);
}

async function loadWorkspaceFiles() {
  const rb = el('right-body');
  rb.innerHTML = '<div style="color:var(--muted);margin-bottom:6px;">Loading workspace...</div>';
  const r = await api('/workspace/files');
  if (!r.ok) {
    rb.innerHTML = '<div style="color:var(--err)">Failed to list files</div>';
    return;
  }
  const fs = (r.data && r.data.files) || [];
  let html =
    `<div class="files-head"><span style="color:var(--muted)">${fs.length} files</span>` +
    `<button class="btn btn-sm" onclick="loadWorkspaceFiles()">Refresh</button></div>`;
  html +=
    `<div id="file-list">` +
    fs.map((f) => `<div class="file-row" onclick="openWorkspaceFile('${encodeURIComponent(f)}')">${esc(f)}</div>`).join('') +
    `</div><div id="file-preview"></div>`;
  rb.innerHTML = html;
}

let openFilePath = '';
let openFileContent = '';

function renderFilePreview(editing, note) {
  const pv = el('file-preview');
  if (!pv || !openFilePath) return;
  const noteHtml = note ? `<span style="color:var(--ok);font-size:11px;">${esc(note)}</span>` : '';
  if (editing) {
    pv.innerHTML =
      `<div class="file-actions">` +
      `<span style="font-weight:600;font-size:11.5px;color:var(--accent);overflow:hidden;text-overflow:ellipsis;">${esc(openFilePath)}</span>` +
      `<div style="display:flex;gap:4px;">` +
      `<button class="btn btn-sm btn-accent" onclick="saveOpenFile()">Save</button>` +
      `<button class="btn btn-sm" onclick="renderFilePreview(false)">Cancel</button>` +
      `</div></div>` +
      `<textarea id="file-editor-ta" class="file-edit"></textarea>`;
    const ta = el('file-editor-ta');
    if (ta) {
      ta.value = openFileContent;
      ta.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          saveOpenFile();
        }
      });
    }
    return;
  }
  pv.innerHTML =
    `<div class="file-actions">` +
    `<span style="font-weight:600;font-size:11.5px;color:var(--accent);overflow:hidden;text-overflow:ellipsis;">${esc(openFilePath)}</span>` +
    `<div style="display:flex;align-items:center;gap:6px;">${noteHtml}` +
    `<button class="btn btn-sm" onclick="renderFilePreview(true)">Edit</button></div></div>` +
    `<pre class="file-view">${esc(openFileContent)}</pre>`;
}

async function openWorkspaceFile(encPath) {
  const p = decodeURIComponent(encPath);
  const r = await api(`/workspace/file?path=${encPath}`);
  const pv = el('file-preview');
  if (!pv) return;
  if (!r.ok) {
    pv.innerHTML = `<div style="color:var(--err);margin-top:8px;">${esc((r.data && r.data.error) || 'Read failed')}</div>`;
    return;
  }
  openFilePath = p;
  openFileContent = r.data.content || '';
  renderFilePreview(false);
}

async function saveOpenFile() {
  const ta = el('file-editor-ta');
  if (!ta || !openFilePath) return;
  const nextContent = ta.value;
  const r = await api('/workspace/file', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: openFilePath, content: nextContent }),
  });
  if (!r.ok) {
    const pv = el('file-preview');
    if (pv) {
      const err = document.createElement('div');
      err.style.color = 'var(--err)';
      err.style.marginTop = '6px';
      err.textContent = (r.data && r.data.error) || 'Save failed';
      pv.appendChild(err);
    }
    return;
  }
  openFileContent = nextContent;
  renderFilePreview(false, 'Saved');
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

function ModelPicker() {
  const [open, setOpen] = useState(false);
  const [usage, setUsage] = useState(false);
  const ref = HxoUI.useRef(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) { setOpen(false); setUsage(false); } };
    const onKey = (e) => { if (e.key === 'Escape') { setOpen(false); setUsage(false); } };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);
  const cur = modelSig.value;
  const eff = effortSig.value;
  const curProv = providerSig.value;
  // Group the choices by provider, keeping server order; make sure the
  // current model shows even if the list does not have it.
  const groups = [];
  const byProv = {};
  const choices = choicesSig.value.length ? choicesSig.value : modelsSig.value.map((m) => ({ provider: '', model: m }));
  const all = choices.some((c) => c.model === cur) || !cur ? choices : [{ provider: curProv, model: cur }, ...choices];
  for (const c of all) {
    const k = c.provider || '';
    if (!byProv[k]) { byProv[k] = { provider: k, models: [] }; groups.push(byProv[k]); }
    if (!byProv[k].models.includes(c.model)) byProv[k].models.push(c.model);
  }
  const u = usageSig.value;
  const effLabel = eff ? eff[0].toUpperCase() + eff.slice(1) : '';
  return html`<span class="model-picker" ref=${ref}>
    <button class="composer-chip" title="Model, effort and usage" onClick=${() => { setOpen(!open); setUsage(false); }}>
      <span>${cur || 'model'}</span>${effLabel ? html`<span class="chip-sub">${effLabel}</span>` : null}<span class="chip-sub">▾</span>
    </button>
    ${open ? html`<div class="pop-menu">
      <div class="pop-head"><span>Model</span><span>${state.sid ? 'this session' : 'new session'}</span></div>
      <div class="pop-list">${groups.map((g) => html`<div key=${g.provider}>
        ${groups.length > 1 ? html`<div class="pop-group">${g.provider || 'default'}</div>` : null}
        ${g.models.map((m) => {
          const on = m === cur && (!curProv || !g.provider || g.provider === curProv);
          return html`<button key=${m} class="pop-item" onClick=${() => { pickModel(m, '', g.provider); setOpen(false); }}>
            <span>${m}${on && effLabel ? html` <span class="pop-sub-label">${effLabel}</span>` : null}</span>${on ? html`<span class="pop-check">✓</span>` : null}
          </button>`;
        })}
      </div>`)}</div>
      <div class="pop-head"><span>Effort</span></div>
      <div class="pop-row">${['low', 'medium', 'high'].map((e) => html`<button key=${e} class=${'btn btn-sm' + (e === eff ? ' btn-accent' : '')} onClick=${() => pickModel('', e)}>${e}</button>`)}</div>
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
  if (window.matchMedia('(max-width: 860px)').matches) {
    app.classList.toggle('show-left');
    return;
  }
  const hidden = app.classList.toggle('left-hidden');
  try { localStorage.setItem('hxo_left_hidden', hidden ? '1' : '0'); } catch (_) {}
}
try { if (localStorage.getItem('hxo_left_hidden') === '1') el('app-root').classList.add('left-hidden'); } catch (_) {}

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
  if (rc) {
    const b = document.createElement('span');
    b.className = 'sess-rc';
    b.textContent = ` ▣ ${rcShort(rc)}`;
    b.title = `Running in the terminal ${rc} (Remote Control)`;
    p.appendChild(b);
  }
}
const activeSidSig = signal(null);

function SessionList() {
  const active = activeSidSig.value;
  const filter = projectFilterSig.value;
  const visible = sessionsSig.value.filter((s) => {
    if (filter) return s.project_id === filter;
    const p = projectById(s.project_id);
    return !p || !p.archived;
  });
  if (!visible.length) return html`<div class="sess-empty">No sessions${filter ? ' in this project' : ''} yet.</div>`;
  return visible.map((s) => html`
    <div key=${s.id} class=${'sess-item' + (s.id === active ? ' active' : '')} onClick=${() => selectSession(s.id, true)}>
      <span class="sess-title-cell" title=${s.worktree ? `${s.id} (worktree ${s.worktree})` : s.id}>${s.name || s.id}${s.worktree ? html` <span class="sess-wt" title=${'Worktree: ' + s.worktree}>⑂ ${s.worktree}</span>` : null}${s.remote_control ? html` <span class="sess-rc" title=${'Running in the terminal ' + s.remote_control + ' (Remote Control)'}>▣ ${rcShort(s.remote_control)}</span>` : null}</span>
      <span class="sess-meta">
        <span class="sess-age">${fmtAge(s.updated_ms)}</span>
        <span class="sess-actions">
          <button class="sess-del" title="Rename session" onClick=${(e) => renameSessionPrompt(s.id, s.name || '', e)}>✎</button>
          <button class="sess-del" title="Delete session" onClick=${(e) => deleteSession(s.id, e)}>×</button>
        </span>
      </span>
    </div>`);
}


// ---- Projects ---------------------------------------------------------------
// One project per folder (server: projects.xo). The sidebar dropdown filters
// the session list; the new chat's chip picks the folder a new session uses.
const projectsSig = signal([]);
const projectFilterSig = signal((() => { try { return localStorage.getItem('hxo_project') || ''; } catch (_) { return ''; } })());
const draftProjectSig = signal(projectFilterSig.value);
const serverWsSig = signal('');

async function loadProjects() {
  const r = await api('/projects');
  if (!r.ok || !r.data) return;
  projectsSig.value = (r.data.projects || []).slice().sort((a, b) => (b.updated_ms || 0) - (a.updated_ms || 0));
  if (projectFilterSig.value && !projectsSig.value.some((p) => p.id === projectFilterSig.value)) setProjectFilter('');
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
function uiDialog({ title, message = '', input = null, okLabel = 'OK', cancelLabel = 'Cancel', danger = false }) {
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
  await api(`/projects/${encodeURIComponent(p.id)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: next.trim() }),
  });
  await loadProjects();
}

async function archiveProject(p, archived) {
  await api(`/projects/${encodeURIComponent(p.id)}`, {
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
  const r = await api(`/projects/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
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
      ${selected ? html`<span class="pop-check">✓</span>` : html`<span class="proj-count">${p.sessions || ''}</span>`}
      ${actions ? html`<span class="proj-actions">
        <button class="sess-del" title="Rename project" onClick=${(e) => { e.stopPropagation(); renameProject(p); }}>✎</button>
        <button class="sess-del" title="More" onClick=${(e) => { e.stopPropagation(); setMenu(!menu); }}>⋯</button>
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
  const total = sessionsSig.value.filter((s) => { const p = projectById(s.project_id); return !p || !p.archived; }).length;
  const pick = (p) => { setProjectFilter(p ? p.id : ''); setOpen(false); };
  return html`<div class="proj-picker" ref=${ref}>
    <button class="proj-btn" onClick=${() => setOpen(!open)} title=${cur ? cur.path : 'Sessions from every project'}>
      <span class="proj-icon">${FOLDER_ICON}</span>
      <span class="proj-name">${cur ? projectLabel(cur, all) : 'All projects'}</span>
      <span class="chip-sub">▾</span>
    </button>
    ${open ? html`<div class="pop-menu proj-menu">
      <div class=${'proj-row' + (!cur ? ' selected' : '')} onClick=${() => pick(null)}>
        <span class="proj-name">All projects</span>
        <span class="proj-meta">${!cur ? html`<span class="pop-check">✓</span>` : html`<span class="proj-count">${total}</span>`}</span>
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

const FOLDER_ICON = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/></svg>`;

// The new chat's project: where the next session starts.
function ProjectChip() {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const all = projectsSig.value;
  const live = all.filter((p) => !p.archived && !p.missing);
  const cur = projectById(draftProjectSig.value);
  const label = cur ? projectLabel(cur, all) : workspaceDisplayLabel(serverWsSig.value);
  return html`<span class="model-picker" ref=${ref}>
    <button class="composer-chip" onClick=${() => setOpen(!open)} title=${cur ? cur.path : serverWsSig.value}>
      <span class="opt-icon">${FOLDER_ICON}</span><span>${label}</span><span class="chip-sub">▾</span>
    </button>
    ${open ? html`<div class="pop-menu pop-down">
      <div class="pop-head"><span>Start in project</span></div>
      <div class="pop-list">
        <button class=${'pop-item'} onClick=${() => { draftProjectSig.value = ''; setOpen(false); }}>
          <span>${workspaceDisplayLabel(serverWsSig.value)} <span class="proj-parent">· server folder</span></span>${!cur ? html`<span class="pop-check">✓</span>` : null}
        </button>
        ${live.map((p) => html`<button key=${p.id} class="pop-item" title=${p.path} onClick=${() => { draftProjectSig.value = p.id; setOpen(false); }}>
          <span>${projectLabel(p, all)}</span>${cur && cur.id === p.id ? html`<span class="pop-check">✓</span>` : null}
        </button>`)}
      </div>
      <div class="pop-sep"></div>
      <button class="pop-item" onClick=${() => { setOpen(false); openNewProjectDrawer(); }}><span>+ New project from folder…</span></button>
    </div>` : null}
  </span>`;
}

// Built-in folder browser: walk folders on the server's disk and pick one.
function FolderBrowser({ value, onChange }) {
  const [view, setView] = useState(null);
  const [hidden, setHidden] = useState(false);
  const [err, setErr] = useState('');
  async function go(p, hid) {
    const h = hid === undefined ? hidden : hid;
    const r = await api(`/fs/browse?path=${encodeURIComponent(p || '')}${h ? '&hidden=1' : ''}`);
    if (!r.ok || !r.data) { setErr((r.data && r.data.error) || 'Cannot open that folder'); return; }
    setErr('');
    setView(r.data);
    onChange(r.data.path);
  }
  useEffect(() => { go(value || ''); }, []);
  if (!view) return html`<div class="fb"><div class="fb-empty">${err || 'Loading…'}</div></div>`;
  const parts = view.path.split('/').filter(Boolean);
  const crumbs = [{ name: '/', path: '/' }, ...parts.map((nm, i) => ({ name: nm, path: '/' + parts.slice(0, i + 1).join('/') }))];
  return html`<div class="fb">
    <div class="fb-bar">
      <button class="icon-btn" title="Up one folder" disabled=${!view.parent} onClick=${() => go(view.parent)}>↑</button>
      <button class="icon-btn" title="Home folder" onClick=${() => go('~')}>⌂</button>
      <div class="fb-crumbs">${crumbs.map((c, i) => html`<span key=${c.path}>${i > 1 ? html`<span class="fb-sep">/</span>` : null}<button class="fb-crumb" onClick=${() => go(c.path)}>${c.name}</button></span>`)}</div>
      <label class="fb-hidden"><input type="checkbox" checked=${hidden} onChange=${(e) => { setHidden(e.currentTarget.checked); go(view.path, e.currentTarget.checked); }} /> hidden</label>
    </div>
    ${err ? html`<div class="fb-err">${err}</div>` : null}
    <div class="fb-list">
      ${view.dirs.length ? view.dirs.map((d) => html`<button key=${d.path} class="fb-item" onClick=${() => go(d.path)} title=${d.path}>
        <span class="proj-icon">${FOLDER_ICON}</span><span class="fb-name">${d.name}</span>${d.git ? html`<span class="fb-git">git</span>` : null}<span class="pop-arrow">›</span>
      </button>`) : html`<div class="fb-empty">No subfolders</div>`}
    </div>
  </div>`;
}

function NewProjectForm() {
  const [p, setP] = useState('');
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const [key, setKey] = useState(0);
  async function create() {
    setErr('');
    const r = await api('/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: p.trim(), name: name.trim() }),
    });
    if (!r.ok) { setErr((r.data && r.data.error) || 'Could not create the project'); return; }
    await loadProjects();
    setProjectFilter(r.data.id);
    draftProjectSig.value = r.data.id;
    closeDrawer();
  }
  const base = p.replace(/\/+$/, '').split('/').pop() || p;
  return html`<div class="np-form">
    <div style="color:var(--muted);font-size:12px;">A project is one folder. Sessions started in it belong to it; a subfolder is its own project.</div>
    <${FolderBrowser} key=${key} value=${p} onChange=${setP} />
    <label class="np-label">Folder</label>
    <input class="np-input" value=${p} placeholder="~/code/my-app" onInput=${(e) => setP(e.currentTarget.value)}
      onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); setKey(key + 1); } }} title="Type a path and press Enter to browse it" />
    <label class="np-label">Name <span class="proj-parent">(optional, defaults to "${base}")</span></label>
    <input class="np-input" value=${name} onInput=${(e) => setName(e.currentTarget.value)} onKeyDown=${(e) => { if (e.key === 'Enter') create(); }} />
    ${err ? html`<div style="color:var(--err);font-size:12px;">${err}</div>` : null}
    <div style="display:flex;justify-content:flex-end;gap:8px;">
      <button class="btn" onClick=${closeDrawer}>Cancel</button>
      <button class="btn btn-accent" onClick=${create} disabled=${!p.trim()}>Create project from this folder</button>
    </div>
  </div>`;
}

function openNewProjectDrawer() {
  el('drawer').classList.add('open');
  el('drawer-title').textContent = 'New project from folder';
  const body = el('drawer-body');
  body.innerHTML = '';
  const host = document.createElement('div');
  body.appendChild(host);
  renderUI(html`<${NewProjectForm} />`, host);
}

let sessionListMounted = false;
async function loadSessions() {
  const r = await api('/sessions');
  if (!r.ok) return [];
  const list = (r.data || []).slice().sort((a, b) => (b.updated_ms || 0) - (a.updated_ms || 0));
  if (!sessionListMounted) {
    sessionListMounted = true;
    renderUI(html`<${SessionList}/>`, el('sess-list'));
    renderUI(html`<${ProjectPicker}/>`, el('project-picker'));
    renderUI(html`<${ProjectChip}/>`, el('project-chip'));
  }
  loadProjects();
  activeSidSig.value = state.sid;
  sessionsSig.value = list;
  const cur = list.find((s) => s.id === state.sid);
  if (cur) {
    setSessPill(cur.name || cur.id, cur.remote_control);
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
    const dp = projectById(draftProjectSig.value);
    if (dp) {
      payload.workspace = dp.path;
    } else if (state.draftWorkspace && state.draftWorkspace !== '.') {
      payload.workspace = state.draftWorkspace;
    }
    const r = await api('/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    state.creatingSession = null;
    if (!r.ok) return null;
    const sid = r.data.id;
    selectSession(sid, !!pushUrl, true);
    await loadSessions();
    return sid;
  })();
  return state.creatingSession;
}

async function newSession(pushUrl) {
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

async function selectSession(sid, pushUrl, keepDraft) {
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
  setSessPill(known ? (known.name || sid) : sid, known && known.remote_control);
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
    if (snap.data.status !== 'running') hideThinking();
    renderMermaidBlocks(el('chat'));
  }
  connectStream(sid);
}

function connectStream(sid) {
  const es = new EventSource(`/sessions/${encodeURIComponent(sid)}/stream?after=${state.after}`);
  state.es = es;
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
  return html`<div class="pending-think"><span class="shimmer-text">${icon} ${thinkWordCur}...</span>${parts.length ? html` <span style="color:var(--muted)">(${parts.join(' · ')})</span>` : null}</div>`;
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
  return html`<details class=${'card ' + s.cls} open=${s.open}>
    <summary dangerouslySetInnerHTML=${{ __html: s.summary }}></summary>
    ${s.diff != null ? html`<div class="diff-box" dangerouslySetInnerHTML=${{ __html: s.diff }}></div>` : html`<pre>${s.pre}</pre>`}
  </details>`;
}

function fmtDur(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}

function Work({ item }) {
  const n = item.steps.length;
  const label = `Worked for ${fmtDur(item.t1 - item.t0)} (${n} step${n === 1 ? '' : 's'})`;
  return html`<details class="work-group">
    <summary>${label}</summary>
    <div class="work-body">${item.steps.map((s) => html`<${Step} key=${s.key} s=${s} />`)}</div>
  </details>`;
}

function Bar({ b }) {
  if (!b) return null;
  if (b.kind === 'sending') return html`<div class="turn-bar"><span>Sending…</span></div>`;
  if (b.kind === 'failed') return html`<div class="turn-bar"><span style="color:var(--err)">Send failed</span></div>`;
  if (b.kind === 'steer') return html`<div class="turn-bar"><span>↳ Steered at turn ${b.turn}</span></div>`;
  return html`<div class="turn-bar"><button class="btn btn-sm" onClick=${() => rewindTurn(b.turn)}>↺ Rewind</button></div>`;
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
      <div style="font-weight:600;margin-bottom:4px;">${q.header ? html`<span style="color:var(--accent);margin-right:6px;">[${q.header}]</span>` : null}${q.question || ''}</div>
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
  const cls = 'card' + (item.cls ? ' ' + item.cls : '');
  if (item.html != null) return html`<div class=${cls} dangerouslySetInnerHTML=${{ __html: item.html }}></div>`;
  return html`<div class=${cls}>${item.label ? html`<span style=${'color:' + (item.color || 'var(--accent)') + ';font-weight:600;'}>${item.label}</span>${' '}` : null}${item.text}</div>`;
}

function Todo({ item }) {
  const steps = item.steps;
  const doneN = steps.filter((s) => s.status === 'done').length;
  return html`<details class="card todo-live-card" style="padding:10px 14px;">
    <summary>⠿ ${doneN}/${steps.length} steps</summary>
    <div style="margin-top:4px;">${steps.map((s, i) => {
      const st = String(s.status || 'pending');
      let icon = html`<span style="color:var(--muted)">○</span>`;
      let label = html`<span style="color:var(--muted)">${s.title || ''}</span>`;
      if (st === 'in_progress') {
        icon = html`<${Braille} />`;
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
    case 'user': return html`<div class="msg msg-user">${item.text}</div><${Bar} b=${item.bar} />`;
    case 'assistant': return html`<div class="msg msg-assistant"><div class="msg-prose" dangerouslySetInnerHTML=${{ __html: item.html }}></div></div>`;
    case 'work': return html`<${Work} item=${item} />`;
    case 'step': return html`<${Step} s=${item.step} />`;
    case 'todo': return html`<${Todo} item=${item} />`;
    case 'approval': return html`<${Approval} item=${item} />`;
    case 'question': return html`<${Question} item=${item} />`;
    case 'bar': return html`<div class="turn-bar">${item.text}</div>`;
    case 'pending': return html`<${Pending} />`;
    default: return html`<${Card} item=${item} />`;
  }
}

function Chat() {
  const items = chatSig.value;
  useEffect(() => {
    const c = el('chat');
    c.scrollTop = c.scrollHeight;
    renderMermaidBlocks(c);
  });
  return items.map((item) => html`<${ChatItem} key=${item.id} item=${item} />`);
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
  const t = ts || Date.now();
  const cur = state.workId && chatSig.value.find((i) => i.id === state.workId);
  if (!cur) {
    state.workId = chatAdd({ type: 'work', steps: [step], t0: t, t1: t });
  } else {
    chatUpdate(cur.id, (i) => ({ ...i, steps: [...i.steps, step], t1: t }));
  }
}
function closeWork() {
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
      if (state.pendingId) chatUpdate(state.pendingId, (i) => ({ ...i, bar: { kind: 'rewind', turn: ev.turn } }));
      state.pendingUser = null;
      state.pendingId = null;
    } else {
      chatAdd({ type: 'user', text: ev.message, bar: { kind: 'rewind', turn: ev.turn } });
      // Prompt originated from CLI or another connected client: start live thinking indicator.
      showThinking();
    }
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
    const diff = renderEditDiff(ev.message);
    if (diff) {
      addWork({ cls: 'tool-card', open: true, summary: toolSummary(ev.message, '✎'), diff }, ev.ts_ms);
    } else {
      addWork({ cls: 'tool-card', open: false, summary: toolSummary(ev.message, '⚙'), pre: ev.message }, ev.ts_ms);
    }
  } else if (ev.kind === 'tool_done') {
    const rawMsg = String(ev.message || '');
    const isErr = rawMsg.includes('error:') || rawMsg.includes('exit ');
    const cls = `tool-card ${isErr ? 'tool-err' : 'tool-ok'}`;
    const summary = toolSummary(rawMsg, isErr ? '✕' : '✓');
    if (rawMsg.includes('\n--- a/') || rawMsg.includes('\n+++ b/')) {
      const idx = rawMsg.indexOf(' -> ');
      addWork({ cls, open: true, summary, diff: doneDiffHtml(idx >= 0 ? rawMsg.slice(idx + 4) : rawMsg) }, ev.ts_ms);
    } else {
      addWork({ cls, open: false, summary, pre: rawMsg }, ev.ts_ms);
    }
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
      chatAdd({ type: 'user', text: ev.message, bar: { kind: 'steer', turn: ev.turn } });
    }
  } else if (ev.kind === 'subagent_start' || ev.kind === 'subagent_done') {
    chatAdd({ type: 'card', label: '◎ Subagent:', text: ev.message });
  } else if (ev.kind === 'agent_msg') {
    chatAdd({ type: 'card', label: '⇄ Agent Message:', text: ev.message });
    if (state.rightTab === 'team') loadTeamPanel();
  } else if (ev.kind === 'bg_done') {
    chatAdd({ type: 'card', label: '⚙ Background Task:', text: ev.message });
  } else if (ev.kind === 'tool_progress') {
    showThinking();
  } else if (ev.kind === 'llm_retry') {
    chatAdd({ type: 'card', label: '↻ Retry:', color: '#f2cc60', text: ev.message });
    showThinking();
  } else if (ev.kind === 'todo_update') {
    let steps = [];
    try { steps = JSON.parse(ev.message || '[]'); } catch (_) {}
    const ex = chatSig.value.find((i) => i.type === 'todo');
    if (!Array.isArray(steps) || !steps.length) {
      if (ex) chatRemove((i) => i === ex);
    } else if (ex) {
      // Keep the card's id (and open state) and move it to the end.
      chatSig.value = [...chatSig.value.filter((i) => i !== ex), { ...ex, steps }];
    } else {
      chatAdd({ type: 'todo', steps });
    }
  } else if (ev.kind === 'turn_done' || ev.kind === 'canceled' || ev.kind === 'done') {
    hideThinking();
    setTurnRunning(false);
    if (ev.kind !== 'done' && thinkStartMs > 0) {
      const secs = Math.max(1, Math.floor((Date.now() - thinkStartMs) / 1000));
      const doneAt = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      const label = ev.kind === 'canceled' ? `Canceled after ${secs}s` : `${pastTenseWord(thinkWordCur)} for ${secs}s`;
      chatAdd({ type: 'bar', text: `✻ ${label} · done ${doneAt}` });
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
  if (!state.sid) return;
  const r = await api(`/sessions/${encodeURIComponent(state.sid)}/rewind`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target_turn: turn, restore_files: true }),
  });
  if (r.ok) {
    chatNote(`↺ Rewound to turn ${turn} (files restored: ${r.data.files_restored})`);
    loadWorkspaceFiles();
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
  if (q === '/') {
    slashMatches = WEB_SLASH_CMDS.slice();
  } else {
    // Prefer exact & prefix command-name matches so `/context` never matches `/compact` or `/clear` via description.
    const prefix = WEB_SLASH_CMDS.filter((c) => c.name.toLowerCase().startsWith(q));
    if (prefix.length) {
      prefix.sort((a, b) => (a.name.toLowerCase() === q ? -1 : b.name.toLowerCase() === q ? 1 : 0));
      slashMatches = prefix;
    } else {
      const needle = q.slice(1);
      slashMatches = WEB_SLASH_CMDS.filter(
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
    const t = parseInt(txt.slice(7).trim(), 10) || 1;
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
  chat.scrollTop = chat.scrollHeight;
  requestAnimationFrame(() => {
    chat.scrollTop = chat.scrollHeight;
  });
}

async function sendPrompt() {
  const ta = el('prompt-input');
  const txt = ta.value.trim();
  const imgs = pendingImages.slice();
  if (!txt && !imgs.length) return;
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
  if (!sid) return;
  try {
    sessionStorage.removeItem(draftKey('new'));
    sessionStorage.removeItem(draftKey(sid));
  } catch (_) {}

  const imgTags = imgs.map((_, i) => `[Image #${i + 1}]`).join(' ');
  const userText = [imgTags, txt].filter(Boolean).join(' ');
  const userId = chatAdd({ type: 'user', text: userText, bar: { kind: 'sending' } });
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
    chatUpdate(userId, (i) => ({ ...i, bar: { kind: 'failed' } }));
    state.pendingUser = null;
    state.pendingId = null;
  }
}

async function cancelRun() {
  if (state.sid) {
    await api(`/sessions/${encodeURIComponent(state.sid)}/cancel`, { method: 'POST' });
  }
}

// Settings: a large dialog with a page list on the left and, on the right,
// the page's settings in grouped cards. Values come from the server
// (GET /web/settings: the "Web UI" tab of /config) and are saved to
// ~/.hxo/config.json.
const SETTINGS_PAGES = [
  { id: 'general', label: 'General', sub: 'How conversations are shown, and where terminals publish their sessions.' },
  { id: 'appearance', label: 'Appearance', sub: 'Colors of the Web UI.' },
  { id: 'plugins', label: 'Plugins', sub: 'Ambient plugins of this server. A change applies at once, with no restart.' },
  { id: 'access', label: 'Access', sub: 'How this browser is signed in to the server.' },
  { id: 'conversation', label: 'This conversation', sub: 'Actions for the open conversation.', needsSession: true },
];
// Words for the stored values, per setting.
const SETTING_CHOICE_LABELS = {
  web_collapse: { true: 'Grouped', false: 'Inline' },
  remote_control: { off: 'Off', local: 'This computer' },
};
const SETTING_TITLES = { remote_control: 'Publish to' };
const SETTING_HELP = {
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

async function openSettingsDrawer() { await openSettings('general'); }
async function openPluginsDrawer() { await openSettings('plugins'); }

function settingsSeg(key, choices, value) {
  const labels = SETTING_CHOICE_LABELS[key] || {};
  const opts = choices.slice();
  if (value && !opts.includes(value)) opts.push(value);
  return '<div class="seg">' + opts.map((c) =>
    `<button class="${c === value ? 'on' : ''}" onclick="setWebSetting('${esc(key)}','${esc(c)}')">${esc(labels[c] || c)}</button>`
  ).join('') + '</div>';
}

function settingsRow(title, help, control) {
  return `<div class="set-row"><div class="set-text"><div class="set-title">${title}</div>${help ? `<div class="set-help">${help}</div>` : ''}</div><div class="set-ctl">${control}</div></div>`;
}

function settingsGroup(title, rows, note) {
  return `<h3 class="set-group-title">${title}</h3>${note ? `<p class="set-group-note">${note}</p>` : ''}<div class="set-group">${rows}</div>`;
}

function renderSettings() {
  const pages = SETTINGS_PAGES.filter((p) => !p.needsSession || state.sid);
  if (!pages.find((p) => p.id === settingsPage)) settingsPage = 'general';
  el('settings-nav').innerHTML = '<div class="settings-nav-label">Settings</div>' +
    pages.map((p) => `<button class="${p.id === settingsPage ? 'on' : ''}" onclick="openSettings('${p.id}')">${esc(p.label)}</button>`).join('') +
    '<div class="settings-nav-foot">Saved to ~/.hxo/config.json</div>';
  const pg = pages.find((p) => p.id === settingsPage);
  let body = `<h2 class="set-h">${esc(pg.label)}</h2><p class="set-sub">${esc(pg.sub)}</p>`;
  const byKey = {};
  for (const s of (settingsData && settingsData.settings) || []) byKey[s.key] = s;
  const row = (key) => {
    const s = byKey[key];
    if (!s) return '';
    return settingsRow(esc(SETTING_TITLES[key] || s.label), esc(SETTING_HELP[key] || s.help), settingsSeg(key, s.choices, s.value));
  };
  if (!settingsData && settingsPage !== 'appearance') body += '<p class="set-sub">Could not load settings from the server.</p>';
  if (settingsPage === 'general') {
    body += settingsGroup('Conversation display', row('web_collapse'));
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
    const rest = Object.keys(byKey).filter((k) => k !== 'web_collapse' && k !== 'remote_control' && k !== 'web_palette');
    if (rest.length) body += settingsGroup('Other', rest.map(row).join(''));
  } else if (settingsPage === 'appearance') {
    const pal = state.palette === 'light' ? 'light' : 'dark';
    body += settingsGroup('Palette', settingsRow('Light or dark', 'Saved for every window of this Web UI.',
      `<div class="seg"><button class="${pal === 'light' ? 'on' : ''}" onclick="setPalette('light')">Light</button><button class="${pal === 'dark' ? 'on' : ''}" onclick="setPalette('dark')">Dark</button></div>`));
    body += settingsGroup('Theme', settingsRow('Theme plugin', 'The theme comes from a theme plugin; turn one on under Plugins.',
      '<button class="btn btn-sm" onclick="openSettings(\'plugins\')">Plugins</button>'));
  } else if (settingsPage === 'plugins') {
    body += '<div id="set-plugins"><p class="set-sub">Loading…</p></div>';
    loadSettingsPlugins();
  } else if (settingsPage === 'access') {
    body += settingsGroup('This browser', settingsRow('Sign out', 'Forget the access token in this browser. To come back, sign in with the token again (hxo daemon token on the machine running the server).',
      '<button class="btn btn-sm btn-danger" onclick="signOut()">Sign out</button>'));
  } else if (settingsPage === 'conversation') {
    body += settingsGroup('Export', settingsRow('Markdown', 'Download this conversation as a .md file.',
      '<button class="btn btn-sm" onclick="exportSession()">Export .md</button>'));
  }
  el('settings-page').innerHTML = body;
}

async function loadSettingsPlugins() {
  const [pr, st] = await Promise.all([api('/profile'), api('/plugins')]);
  const host = el('set-plugins');
  if (!host || settingsPage !== 'plugins') return;
  const rows = (pr.ok && pr.data.plugins) || [];
  const mounted = (st.ok && st.data) || [];
  const on = rows.filter((r) => r.enabled).length;
  let html = settingsGroup(`Ambient plugins <span class="set-count">${on} of ${rows.length} on</span>`, rows.map((r) =>
    settingsRow(esc(r.name), '',
      `<button class="switch ${r.enabled ? 'on' : ''}" role="switch" aria-checked="${r.enabled}" title="${r.enabled ? 'Turn off' : 'Turn on'}" onclick="togglePlugin('${esc(r.name)}',${!r.enabled})"><span></span></button>`)
  ).join('') || settingsRow('No plugins', '', ''));
  html += `<details class="set-details"><summary>Runtime status (${mounted.length} mounted)</summary><div class="set-group">` +
    mounted.map((p) => settingsRow(`#${p.id} ${esc(p.name)}`, '', `<span class="set-muted">${esc(p.state)} · ${p.active_effects} fx</span>`)).join('') +
    '</div></details>';
  host.innerHTML = html;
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
  if (r.ok) state.collapse = !!r.data.collapse;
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
  await api('/profile', {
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
  setInterval(loadSessions, 60000);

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
