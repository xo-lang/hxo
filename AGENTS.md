# Working on Hxo

Rules for anyone working in this repository, person or agent.

## The knowledgebase (required)

[knowledgebase/](knowledgebase/README.md) holds what the code does not say
at a glance: designs, gotchas and how things run.

Before you start a task:

- Look for files on your area by name (`ls knowledgebase/*/`, or search for
  the area's word: `mcp`, `hub`, `update`, `web-ui`) and read them.
- Treat `Last verified` facts as true as of that date; check the code before
  relying on an old one.

As you work, in the same change as the code:

- **A design choice or a plan for a feature:** a file in
  `knowledgebase/designs/` with a `Status:` line. Building it changes the
  status to Built; reversing it marks it `Superseded by <file>`.
- **A surprise that cost more than one attempt:** a file in
  `knowledgebase/gotchas/` (symptom, cause, fix, `Observed` or
  `Anticipated`).
- **A change to how something runs** (processes, files, commands, settings,
  hosts): update or add the file in `knowledgebase/infrastructure/` and its
  `Last verified` date.
- **A fact you found wrong:** fix it, with the source that shows the truth.
- Every new file gets a line in its folder's `README.md`.

File names are lowercase words joined by dashes, area first
(`mcp-servers-how-they-run.md`), one topic per file, so a search by filename
finds it.

This repository is public: nothing private goes in the knowledgebase (account
ids, tokens, private hostnames, details of private projects).
