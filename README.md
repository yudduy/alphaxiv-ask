# alphaxiv-ask

CLI and MCP server for querying [alphaXiv](https://alphaxiv.org).

Like DeepWiki but for papers. Ask a research question, get a synthesized answer with real paper references. Ensure to fact check against your agent (alphaXiv can hallucinate but is great at certifying papers).

## Install

```bash
git clone https://github.com/yudduy/alphaxiv-ask.git
cd alphaxiv-ask
npm install
npm link   # makes alphaxiv, alphaxiv-auth, alphaxiv-mcp available globally
```

## Auth

One-time setup — opens a browser, you log into alphaXiv, credentials are saved locally:

```bash
alphaxiv-auth    # or: npm run auth
```

This saves `auth.json` (gitignored) with your Clerk session. Tokens refresh automatically at runtime — no browser needed after this.

## CLI

```bash
# Ask a research question
alphaxiv "What are current approaches for reward shaping in RLHF?"

# Response styles: skeptical (default), concise, detailed, creative
alphaxiv "Compare DPO and PPO for alignment" --style concise

# Multi-turn conversation
CONV=$(alphaxiv "What is GRPO?" --style detailed -o /tmp/grpo.md)
alphaxiv "How does it compare to PPO?" --continue $CONV -o /tmp/grpo-vs-ppo.md

# Write to file (stdout returns conversation ID for chaining)
alphaxiv "Explain RLHF" -o output.md
```

## MCP Server

Add to Claude Code:

```bash
claude mcp add -s user alphaxiv-ask -- node /path/to/alphaxiv-ask/index.js
```

Or in MCP config:

```json
{
  "mcpServers": {
    "alphaxiv-ask": {
      "command": "alphaxiv-mcp"
    }
  }
}
```

### Tool: `ask_alphaxiv`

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
- Playwright (optional, for `alphaxiv-auth` only)

## License

MIT
