# Live panels: a plugin's own screen in the Web UI

Status: Built (2026-12-23)

A plugin can show a screen with tabs, cards, buttons and forms in the Web UI's
right pane, on this computer's daemon and, through it, on a hub. It sends plain
data. The Web UI draws it, so a plugin needs no HTML or script, looks like the
rest, and cannot run anything in the hub's page. That matters on a hub: the data
comes from another computer (see [hub-computers.md](hub-computers.md)).

## What a plugin provides

- The value `ui:panel:ID`: `{"id": "ID", "title": "...", "kind": "live"}`. It
  then shows in the overview card and in a new tab's list.
- The service `panel:ID`. Its input is `{"view": "..."}` ("" for the first
  one), plus `run` and `values` when a button was pressed. It answers a screen.

An outside program does both over standard input and output (`stdio_plugins` in
the configuration, Ambient's plugin protocol).

## A screen

| Field | What it is |
|---|---|
| `view` | The view shown: `TAB`, or `TAB/THING` (gets a Back button) |
| `tabs` | `{view, title, count}`: a count above 0 is highlighted |
| `cards` | See below |
| `said`, `error` | What the pressed button did, or why it failed |

A card has `title`, and if needed `text`, `note` (a small line), `tag` with
`tone` (`good`, `warn`, `bad`), `view` (opens on a click) and `acts`. A card
with `kind: "heading"` is only its title.

A button (`acts`) has `label`, `run` (any JSON: it comes back as it is when the
button is pressed), and if needed `main`, `confirm` (a question first) and
`fields`: `{name, label, kind, options, value}`, `kind` being `line`, `text`,
`choice` or `agent` (a choice too). Fields open as a form in the card, and come
back as `values`.

## Routes

- `GET /ui/panels`: the live panels of this computer.
- `GET /ui/panels/ID?view=`: a screen.
- `POST /ui/panels/ID`: `{view, run, values}`, a pressed button; answers the
  screen after it.

A hub has none itself: it passes these on to the chosen computer (`?machine=`).
So a panel is there while that computer is connected, and what the plugin needs
(a token, say) stays on that computer.

An open panel asks again every 20 seconds, but not while a form is open.
Whoever may use the Web UI may press the buttons: a plugin decides what a button
can do, and must refuse a `run` it did not offer.
