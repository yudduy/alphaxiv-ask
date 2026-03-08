#!/usr/bin/env node
/**
 * alphaXiv Ask — MCP server
 *
 * Tool: ask_alphaxiv
 *   Submit a research question, get a grounded answer with paper citations.
 *   Like DeepWiki's ask_question but for academic papers.
 *
 * Auth: Uses Clerk __client cookie to get session tokens.
 *   Run `npm run auth` to set up (opens browser, saves cookie).
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { readFileSync, existsSync } from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const AUTH_PATH = resolve(__dirname, 'auth.json');

// ── Auth ───────────────────────────────────────────────────────────
let _cachedToken = null;
let _tokenExpiry = 0;

function loadAuth() {
  if (!existsSync(AUTH_PATH)) {
    throw new Error(
      'No auth.json found. Run `cd ~/.claude/mcp-servers/alphaxiv-ask && npm run auth` first.'
    );
  }
  return JSON.parse(readFileSync(AUTH_PATH, 'utf-8'));
}

async function getSessionToken() {
  // Return cached token if still valid (Clerk tokens last ~60s)
  if (_cachedToken && Date.now() < _tokenExpiry) {
    return _cachedToken;
  }

  const auth = loadAuth();
  const { clientCookie, sessionId } = auth;

  if (!clientCookie || !sessionId) {
    throw new Error('Invalid auth.json. Re-run `npm run auth`.');
  }

  // Refresh token via Clerk API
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
    throw new Error(`Clerk token refresh failed (${resp.status}): ${text.slice(0, 200)}`);
  }

  const data = await resp.json();
  const jwt = data.jwt;

  if (!jwt) {
    throw new Error('No JWT in Clerk response. Session may have expired. Re-run `npm run auth`.');
  }

  // Cache for 50s (Clerk tokens last ~60s)
  _cachedToken = jwt;
  _tokenExpiry = Date.now() + 50_000;

  return jwt;
}

// ── Core: ask alphaXiv ─────────────────────────────────────────────
async function askAlphaXiv(question, style = 'skeptical', conversationId = null) {
  const token = await getSessionToken();

  const body = {
    message: question,
    files: [],
    llmChatId: conversationId,
    parentMessageId: null,
    thinking: false,
    webSearch: 'full',
    paperVersionId: null,
    selectionPageRange: null,
    style,
  };

  const resp = await fetch('https://api.alphaxiv.org/assistant/v2/chat', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      Origin: 'https://www.alphaxiv.org',
      Referer: 'https://www.alphaxiv.org/',
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`alphaXiv API error (${resp.status}): ${text.slice(0, 300)}`);
  }

  // Parse SSE stream
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let fullText = '';
  let citations = [];
  let conversationIdOut = conversationId;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    const chunk = decoder.decode(value, { stream: true });
    const lines = chunk.split('\n');

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const jsonStr = line.slice(6);
      if (!jsonStr || jsonStr === '[DONE]') continue;

      try {
        const event = JSON.parse(jsonStr);

        if (event.type === 'delta_output_text') {
          fullText += event.delta;
        } else if (event.type === 'tool_result') {
          // Paper search results — extract citations
          if (event.name === 'full_text_papers_search' || event.name === 'agentic_paper_retrieval') {
            const papers = event.result?.papers || [];
            for (const p of papers) {
              if (p.title && p.upid) {
                citations.push({
                  title: p.title,
                  url: `https://alphaxiv.org/abs/${p.upid}`,
                });
              }
            }
          }
        } else if (event.type === 'chat_id') {
          conversationIdOut = event.id;
        }
      } catch {
        // Skip unparseable lines
      }
    }
  }

  // Append citations if found
  if (citations.length > 0) {
    fullText += '\n\n## Cited Papers\n';
    const seen = new Set();
    for (const cite of citations) {
      if (!seen.has(cite.url)) {
        seen.add(cite.url);
        fullText += `- [${cite.title}](${cite.url})\n`;
      }
    }
  }

  // Append hallucination warning
  fullText +=
    '\n\n---\n⚠ **Verification required**: alphaXiv finds real papers but may hallucinate specific mechanisms to match your prompt. Paper titles/IDs are reliable. Claimed formulas, method names, and architectural details MUST be cross-verified against the actual paper (WebFetch arxiv.org/html/{id}) before use.';

  return { text: fullText, conversationId: conversationIdOut };
}

// ── MCP Server ─────────────────────────────────────────────────────
const server = new McpServer({
  name: 'alphaxiv-ask',
  version: '1.0.0',
});

server.tool(
  'ask_alphaxiv',
  'Ask a research question and get an AI-powered answer grounded in academic papers from alphaXiv. CRITICAL WARNING: alphaXiv finds real papers but may HALLUCINATE specific mechanisms, formulas, and architectural details to match your prompt (prompt sycophancy). Paper titles and arXiv IDs are reliable. Specific mathematical workarounds and method names may be fabricated. ALWAYS cross-verify claimed mechanisms against the actual paper via WebFetch on arxiv.org/html/{id} before trusting them.',
  {
    question: z
      .string()
      .describe(
        'The research question. Be specific — e.g., "What are current approaches for reward shaping in RLHF?" not "tell me about RLHF".'
      ),
    conversation_id: z
      .string()
      .optional()
      .describe(
        'Continue a previous conversation. Pass the conversation_id from a prior call to drill deeper into the same topic. alphaXiv retains context from previous messages in the same conversation.'
      ),
    style: z
      .enum(['skeptical', 'concise', 'detailed', 'creative'])
      .optional()
      .default('skeptical')
      .describe(
        'Response style. "skeptical" (default) flags assumptions. "concise" for brief. "detailed" for comprehensive. "creative" for novel connections.'
      ),
  },
  async ({ question, conversation_id, style }) => {
    console.error(`[alphaxiv] Q: ${question.slice(0, 80)}... ${conversation_id ? `(continuing ${conversation_id.slice(0, 8)}...)` : '(new)'}`);
    try {
      const { text, conversationId } = await askAlphaXiv(question, style || 'skeptical', conversation_id || null);
      console.error(`[alphaxiv] Response: ${text.length} chars, conversation: ${conversationId}`);
      // Prepend conversation ID so caller can continue the thread
      const output = conversationId
        ? `<!-- conversation_id: ${conversationId} -->\n\n${text}`
        : text;
      return { content: [{ type: 'text', text: output }] };
    } catch (err) {
      console.error(`[alphaxiv] Error: ${err.message}`);
      return {
        content: [
          {
            type: 'text',
            text: `alphaXiv error: ${err.message}`,
          },
        ],
        isError: true,
      };
    }
  }
);

// ── Start ──────────────────────────────────────────────────────────
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[alphaxiv] MCP server running on stdio');
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
