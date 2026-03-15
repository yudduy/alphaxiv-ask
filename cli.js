#!/usr/bin/env node
/**
 * alphaxiv CLI — same API as the MCP server, zero MCP overhead.
 *
 * Usage:
 *   alphaxiv "question"                          # default: skeptical style
 *   alphaxiv "question" --style concise           # style: skeptical|concise|detailed|creative
 *   alphaxiv "question" --continue <conv_id>      # multi-turn
 *   alphaxiv "question" --style detailed -o out.md # write to file instead of stdout
 *
 * Auth: uses same auth.json as MCP server.
 *   Run `cd ~/.claude/mcp-servers/alphaxiv-ask && npm run auth` to set up.
 */
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { Agent, fetch as undiciFetch } from 'undici';

const __dirname = dirname(fileURLToPath(import.meta.url));
const AUTH_PATH = resolve(__dirname, 'auth.json');

const slowAgent = new Agent({
  headersTimeout: 300_000,
  bodyTimeout: 300_000,
  connectTimeout: 30_000,
});

// ── Auth ───────────────────────────────────────────────────────────
let _cachedToken = null;
let _tokenExpiry = 0;

function loadAuth() {
  if (!existsSync(AUTH_PATH)) {
    console.error('No auth.json found. Run: cd ~/.claude/mcp-servers/alphaxiv-ask && npm run auth');
    process.exit(1);
  }
  return JSON.parse(readFileSync(AUTH_PATH, 'utf-8'));
}

async function getSessionToken() {
  if (_cachedToken && Date.now() < _tokenExpiry) return _cachedToken;

  const { clientCookie, sessionId } = loadAuth();
  if (!clientCookie || !sessionId) {
    console.error('Invalid auth.json. Re-run: cd ~/.claude/mcp-servers/alphaxiv-ask && npm run auth');
    process.exit(1);
  }

  const resp = await fetch(
    `https://clerk.alphaxiv.org/v1/client/sessions/${sessionId}/tokens?__clerk_api_version=2025-11-10`,
    {
      method: 'POST',
      headers: {
        Cookie: `__client=${clientCookie}`,
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        Origin: 'https://www.alphaxiv.org',
        Referer: 'https://www.alphaxiv.org/',
      },
    }
  );

  if (!resp.ok) {
    const text = await resp.text();
    console.error(`Clerk token refresh failed (${resp.status}): ${text.slice(0, 200)}`);
    process.exit(1);
  }

  const { jwt } = await resp.json();
  if (!jwt) {
    console.error('No JWT in Clerk response. Session expired. Re-run: cd ~/.claude/mcp-servers/alphaxiv-ask && npm run auth');
    process.exit(1);
  }

  _cachedToken = jwt;
  _tokenExpiry = Date.now() + 50_000;
  return jwt;
}

// ── Core ───────────────────────────────────────────────────────────
async function askAlphaXiv(question, style, conversationId) {
  const token = await getSessionToken();

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 300_000);

  let resp;
  try {
    resp = await undiciFetch('https://api.alphaxiv.org/assistant/v2/chat', {
      method: 'POST',
      signal: controller.signal,
      dispatcher: slowAgent,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        Origin: 'https://www.alphaxiv.org',
        Referer: 'https://www.alphaxiv.org/',
      },
      body: JSON.stringify({
        message: question,
        files: [],
        llmChatId: conversationId,
        parentMessageId: null,
        thinking: false,
        webSearch: 'full',
        paperVersionId: null,
        selectionPageRange: null,
        style,
      }),
    });
  } catch (err) {
    clearTimeout(timeout);
    if (err.name === 'AbortError') {
      console.error('alphaXiv API timed out after 5 min.');
      process.exit(1);
    }
    throw err;
  }

  if (!resp.ok) {
    clearTimeout(timeout);
    const text = await resp.text();
    console.error(`alphaXiv API error (${resp.status}): ${text.slice(0, 300)}`);
    process.exit(1);
  }

  // Conversation ID is in response headers, not SSE stream
  const convIdOut = resp.headers.get('llm-chat-id') || conversationId;

  // Parse SSE stream
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let fullText = '';
  let citations = [];
  let buffer = '';

  try {
    while (true) {
      const idleTimeout = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Stream stalled — no data for 120s')), 120_000)
      );
      const { done, value } = await Promise.race([reader.read(), idleTimeout]);
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const jsonStr = line.slice(6);
        if (!jsonStr || jsonStr === '[DONE]') continue;

        try {
          const event = JSON.parse(jsonStr);
          if (event.type === 'delta_output_text') {
            fullText += event.delta;
          } else if (event.type === 'error') {
            const errMsg = typeof event.error === 'string' ? event.error : JSON.stringify(event.error);
            console.error(`alphaXiv backend error: ${errMsg.slice(0, 200)}`);
            process.exit(1);
          } else if (event.type === 'tool_result') {
            if (event.name === 'full_text_papers_search' || event.name === 'agentic_paper_retrieval') {
              for (const p of (event.result?.papers || [])) {
                if (p.title && p.upid) citations.push({ title: p.title, url: `https://alphaxiv.org/abs/${p.upid}` });
              }
            }
          }
        } catch { /* skip unparseable */ }
      }
    }
  } catch (err) {
    if (!fullText.length) { clearTimeout(timeout); throw err; }
    console.error(`Stream interrupted (${err.message}) — returning partial (${fullText.length} chars)`);
  } finally {
    clearTimeout(timeout);
  }

  if (!fullText.trim()) {
    console.error('alphaXiv returned empty response.');
    process.exit(1);
  }

  // Append citations
  if (citations.length > 0) {
    fullText += '\n\n## Cited Papers\n';
    const seen = new Set();
    for (const c of citations) {
      if (!seen.has(c.url)) { seen.add(c.url); fullText += `- [${c.title}](${c.url})\n`; }
    }
  }

  // Append hallucination warning
  fullText += '\n\n---\n⚠ **Verification required**: Paper titles/IDs are reliable. Claimed formulas and method names MUST be cross-verified against the actual paper.';

  return { text: fullText, conversationId: convIdOut };
}

// ── CLI arg parsing ────────────────────────────────────────────────
function parseArgs() {
  const args = process.argv.slice(2);
  const opts = { question: null, style: 'skeptical', conversationId: null, output: null };

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--style' && args[i + 1]) { opts.style = args[++i]; }
    else if (args[i] === '--continue' && args[i + 1]) { opts.conversationId = args[++i]; }
    else if ((args[i] === '-o' || args[i] === '--output') && args[i + 1]) { opts.output = args[++i]; }
    else if (!args[i].startsWith('-')) { opts.question = args[i]; }
  }

  if (!opts.question) {
    console.error('Usage: alphaxiv "question" [--style skeptical|concise|detailed|creative] [--continue <conv_id>] [-o file]');
    process.exit(1);
  }
  return opts;
}

// ── Main ───────────────────────────────────────────────────────────
const opts = parseArgs();
try {
  const { text, conversationId } = await askAlphaXiv(opts.question, opts.style, opts.conversationId);
  if (opts.output) {
    writeFileSync(opts.output, text);
    // stdout = just the conversation_id (for easy capture: CONV=$(alphaxiv "q" -o file))
    if (conversationId) process.stdout.write(conversationId);
    console.error(`Written to ${opts.output}`);
  } else {
    // No -o: full output to stdout, conv_id on last line for parseability
    process.stdout.write(text);
    if (conversationId) process.stdout.write(`\n\nCONVERSATION_ID: ${conversationId}\n`);
  }
  process.exit(0); // Force exit — undici Agent keeps event loop alive otherwise
} catch (err) {
  console.error(`Fatal: ${err.message}`);
  process.exit(1);
}
