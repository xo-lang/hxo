# Hxo knowledgebase

What a person or an agent working on Hxo needs to know that the code does
not say at a glance: how the parts fit, why they are built the way they are,
and the traps found along the way.

One topic per file, named so a search by filename finds it: lowercase words
joined by dashes, the area first (`mcp-...`, `hub-...`, `web-ui-...`,
`update-...`). Every file has a line in its folder's `README.md`.

| Folder | Holds | Example |
| --- | --- | --- |
| [designs/](designs/README.md) | How a feature is or will be built: the shape, the reasons, the alternatives turned down. Each has a `Status:` line (Proposed, Accepted, Built, Superseded by ...). | `mcp-daemon-broker.md` |
| [gotchas/](gotchas/README.md) | A surprise that cost more than one attempt: symptom, cause, fix, and `Observed` or `Anticipated`. | `mcp-connected-terminals-run-their-own-servers.md` |
| [infrastructure/](infrastructure/README.md) | How things run today: processes, files, commands, hosts. Facts that go stale carry `Last verified: YYYY-MM-DD`. | `mcp-servers-how-they-run.md` |

Rules:

- Update the knowledgebase in the same change as the work it describes.
- Name the source of each fact: a file and function, a commit, or a test.
  Say "unverified" when there is none.
- Absolute dates (2026-12-17), never "yesterday" or "last week".
- Nothing private: no account ids, tokens, hostnames of private machines,
  or details of private projects. This repository is public.
