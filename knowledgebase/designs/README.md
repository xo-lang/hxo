# Designs

How a feature is or will be built: the shape, the reasons, and the
alternatives turned down. Each file starts with a `Status:` line: Proposed,
Accepted, Built, or Superseded by `<file>`. A reversed design is never
deleted; it is marked Superseded and points at the new one.

- [chatgpt-subscription-login.md](chatgpt-subscription-login.md): provider `chatgpt` signs in with a ChatGPT subscription (OpenAI token sharing, as opencode does it) and sends Responses requests with its token (Built).
- [model-switch-confirm.md](model-switch-confirm.md): in a conversation of 50K tokens or more, a model switch says what it will do (uncached re-read, compaction, lost thinking) and offers switch, compact then switch, or cancel; ChatGPT models compact at 90% of their own context window (Built).
- [markdown-showcase.md](markdown-showcase.md): every Markdown feature in one page, the formatting reference for docs (the CLI renderer's test reads it).
- [mcp-catalog.md](mcp-catalog.md): the hub keeps a catalog of which MCP servers every computer runs, and their versions, delivered over the tunnel and applied by each daemon, with downloads, idle swaps, rollback and a Web UI page (Built).
- [mcp-daemon-broker.md](mcp-daemon-broker.md): the daemon serves one copy of each MCP server to every terminal and harness on a computer, and the hub manages which servers run and their versions (the broker built as `mcp_servers: daemon`; the catalog built, see mcp-catalog.md).
- [web-ui-elements.md](web-ui-elements.md): the Web UI's building blocks (toggle, dropdown, dialogs, colours) and the rules for using them.
