# alphaxiv-ask

MCP server for querying [alphaXiv](https://alphaxiv.org).

Like DeepWiki but for papers. Ask a research question, get a synthesized answer with real paper references. Ensure to fact check against your agent (alphaXiv can hallucinate but is great at certifying papers).

## Setup

```bash
git clone https://github.com/yudduy/alphaxiv-ask.git
cd alphaxiv-ask
npm install
```

### Authenticate

One-time setup — opens a browser, you log into alphaXiv, credentials are saved locally:

```bash
npm run auth
```

This saves a `auth.json` file (gitignored) with your Clerk session. The server refreshes tokens automatically at runtime — no browser needed after this.

### Add to Claude Code

```bash
claude mcp add -s user alphaxiv-ask -- node /path/to/alphaxiv-ask/index.js
```

Then restart Claude Code. Verify with `claude mcp list`.

## Tool: `ask_alphaxiv`

| Parameter | Type | Description |
|-----------|------|-------------|
| `question` | string | Research question. Be specific. |
| `conversation_id` | string? | Continue a previous conversation (multi-turn). |
| `style` | enum? | `skeptical` (default), `concise`, `detailed`, `creative` |

### Multi-turn conversations

The first call returns a `conversation_id` in the response. Pass it back to drill deeper into the same topic — alphaXiv retains context server-side.

**3-pass interrogation pattern:**
1. Landscape scan (new conversation): broad SOTA, key papers, known limits
2. Drill specifics (same `conversation_id`): mechanisms, pathologies, constraints
3. Adversarial pressure (same `conversation_id`): strongest arguments against, failures

### Hallucination warning

alphaXiv returns **real paper IDs** but may **fabricate specific mechanisms** to match your prompt (prompt sycophancy). Paper titles and arXiv IDs are reliable. Claimed formulas, method names, and architectural details should be cross-verified against the actual paper before trusting them.

## Requirements

- Node.js 18+
- An [alphaXiv](https://alphaxiv.org) account (free)
- Playwright (for one-time auth only)

## License

MIT
