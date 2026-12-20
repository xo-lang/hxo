# Gemini's parallel tool calls arrived as one call named ReadBashBashBash

Observed: 2026-12-19

**Symptom.** A session on gemini-4-neon (OpenAI-compatible endpoint) showed
tool calls named `ReadBashBashBash` and `ReadBashBash`, each failing with
`service not available: tool:ReadBashBashBash`. Single tool calls worked.

**Cause.** The OpenAI stream parser (`OaSseState.feed`, llm.xo) keyed each
tool-call delta by its `index` (falling back to its position in the chunk)
and appended `name` and `arguments` to that slot, as OpenAI streams one call
in pieces. Gemini sends each call whole, in its own chunk, with no `index`
or `index: 0` every time, so every parallel call landed in slot 0: the names
joined, the arguments joined into invalid JSON (read as `{}`), and only the
last thought signature was kept.

**Fix.** A chunk whose call `id` differs from the id already in its slot, or
a chunk with an id and no index, opens a new slot (`OaSseState.slot_of` maps
the wire index to the slot it now feeds). Pieces without an id still join
the call they continue. Tests in llm_gemini_test.xo cover both Gemini shapes
and OpenAI's split-by-index stream.

**Also found.** `/model` lists Gemini models as `models/gemini-4-neon` (the
prefix Google's /models list puts on every id), so `gemini_effort_for` never
matched `gemini-4-neon` and sent `high` instead of `xhigh`. It now drops the
prefix first (`gemini_model_name`).
