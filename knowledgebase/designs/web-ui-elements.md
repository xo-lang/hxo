# Web UI elements

The Web UI (`web/index.html`, `web/app.js`, `web/app.css`) builds every
screen from the elements below. Use them as they are; don't add a one-off
control for something one of them covers. If you need something new, add it
here first, then build it once in `app.js` and `app.css`.

Rules that hold everywhere:

- **No native browser controls with their own look.** No `<select>`, no
  checkboxes, no `alert`, `confirm` or `prompt`. Use the dropdown, the toggle
  and the dialogs below, so every browser and both palettes show the same
  thing.
- **Colours come from the theme's variables** (below), never hex values in
  a component, so the dark and light palettes and other themes keep working.
- **One accent per job.** Cyan (`--accent`) for actions and the brand,
  violet (`--accent-2`) for the agent at work, amber (`--attn`) for what
  needs the person.

## Toggle

A choice between two to five options that applies at once: the markdown
file view's Preview / Raw, the Mermaid block's Diagram / Source, Settings'
choices, Light / Dark, a plugin's On / Off.

```js
uiSeg([
  { label: 'Preview', on: isPreview, onclick: "setMdView('preview')" },
  { label: 'Raw', on: !isPreview, onclick: "setMdView('raw')" },
])
```

- Markup: `<div class="seg" role="group">` with one `<button>` per choice.
  The chosen one has `.on` and `aria-pressed="true"`.
- `segSelect(host, i)` marks choice `i` without redrawing, when the page
  changes the state itself (the Mermaid block does this after rendering).
- On / Off is a toggle too. There is no separate switch.
- More than five options, or a list that grows: use the dropdown.

## Dropdown

Picks one value from a list: a time zone, a session to message.

```js
uiSelect(el('setup-zone'), {
  options: zones.map((z) => ({ value: z, label: z.replace(/_/g, ' ') })),
  value: current,
  search: true,             // a filter box, for long lists
  label: 'Your time zone',  // for screen readers
  placeholder: 'None',      // shown when no value is chosen
  onChange: (v) => { ... },
});
```

- The host is any empty element, usually `<div class="ui-select-host">`.
  The chosen value is kept in `host.dataset.value`.
- The button looks like a text field, with the same chevron as the model
  and project pickers (`.dd-chev`). The list is a `.pop-menu` of
  `.pop-item` rows, with a check on the chosen row.
- Keys: Up and Down move, Enter picks, Escape closes, and typing filters
  when `search` is set. A click outside closes it.
- `.ui-select-sm` on the host gives the compact size for side panels.
- Menus that open from a chip (the model picker, the project picker) use
  the same `.pop-menu` and `.pop-item` classes, built in `app.js`.

## Dialogs

In-page dialogs, never the browser's own:

| Call | Use |
|---|---|
| `uiAlert(title, message)` | A notice with one OK button |
| `uiConfirm(title, message, {okLabel, danger})` | Yes or no. `danger` makes the OK button red, for deletes |
| `uiPrompt(title, value, {okLabel, placeholder, message})` | One line of text. Resolves to the text, or `null` on cancel |
| `uiDialog({...})` | The general form behind the three above. `extraLabel` adds a third button, which resolves to `'extra'` (the model switch's "Compact, then switch") |

A larger form (the first setup) builds its own `.ui-dialog` form inside a
`.ui-dialog-wrap`, with `.ui-dialog-title`, `.ui-dialog-msg`, labelled
`.ui-dialog-input` fields, dropdowns and a `.ui-dialog-btns` row.
A form with several labelled fields (the MCP catalog's server form,
`mcpForm` in `app.js`) adds `.ui-dialog-wide` to the form, a
`.ui-dialog-label` above each field, and `.ui-dialog-text` on a
`<textarea class="ui-dialog-input">` for several lines (monospace,
resizable). Its errors show in a `.ui-dialog-msg.set-err` line, and the form
stays open.

## Buttons

| Class | Use |
|---|---|
| `.btn` | A plain action |
| `.btn .btn-accent` | The main action of a dialog or form (one per form) |
| `.btn .btn-danger` | A destructive action, after a `uiConfirm` |
| `.btn .btn-sm` | Small, in rows, code block headers and side panels |
| `.icon-btn` | A square button with an icon in the app bar or a panel header. Give it `aria-label` and `title` |

## Text fields

- `.ui-dialog-input`: a full-width field in a dialog.
- `.set-input`: a short inline field in a Settings row.

## Settings rows

The Settings page is built from `settingsGroup(title, rows, note)` and
`settingsRow(title, help, control)`. The control is a toggle, a dropdown, a
button or a short inline form.

## Wordmark and icons

- The app bar shows the wordmark `web/wordmark.png`: "Hxo" set in Avenir
  Black, white on transparent. It's used as a CSS mask filled with
  `--accent`, so one file serves both palettes. It links to the home page.
- The favicon (`web/favicon.ico`, `web/icon-32.png`) and the Home Screen
  icons (`web/icon-180.png`, `-192`, `-512`) are the cyan H.

## Theme variables

Set by the theme (`web/theme_hxo.css`; the light palette is also in
`plugins_ui.xo` and the sign-in page in `auth.xo`).

| Variable | Use |
|---|---|
| `--bg` | Page background |
| `--surface` | Cards, dialogs, menus |
| `--surface-2` | Fields, hovered rows, the chosen toggle choice |
| `--border` | Borders and dividers |
| `--text` / `--muted` | Body text / secondary text |
| `--accent`, `--accent-hover`, `--accent-soft`, `--on-accent` | Actions, links, focus rings, the wordmark |
| `--accent-2`, `--accent-2-soft` | The agent at work: thinking, plan mode, subagents |
| `--attn`, `--attn-soft` | Needs the person: approvals, questions |
| `--ok`, `--warn`, `--err` | Status colours |
| `--font-sans`, `--font-mono` | Type |
