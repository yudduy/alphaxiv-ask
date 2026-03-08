#!/usr/bin/env node
/**
 * One-time auth: opens browser, you log in, saves Clerk credentials.
 * The MCP server uses these to get fresh tokens via API (no browser at runtime).
 *
 * Usage: node auth.js
 */
import { chromium } from 'playwright';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { writeFileSync } from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const AUTH_PATH = resolve(__dirname, 'auth.json');

async function main() {
  console.log('Opening browser — log into alphaXiv...\n');

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('https://www.alphaxiv.org/');

  // Wait for login
  console.log('Waiting for login...');
  for (let i = 0; i < 120; i++) {
    // Check for Clerk session — the only reliable signal
    const loggedIn = await page.evaluate(() => !!window.Clerk?.session?.id).catch(() => false);
    if (loggedIn) {
      console.log('Login detected!');
      break;
    }
    await page.waitForTimeout(2000);
    if (i > 0 && i % 15 === 0) console.log(`  Still waiting... (${i * 2}s)`);
    if (i === 119) {
      console.error('Timed out.');
      await browser.close();
      process.exit(1);
    }
  }

  // Wait for Clerk to fully hydrate
  console.log('Waiting for Clerk to initialize...');
  for (let i = 0; i < 15; i++) {
    const clerkState = await page.evaluate(() => ({
      hasClerk: !!window.Clerk,
      hasSession: !!window.Clerk?.session,
      sessionId: window.Clerk?.session?.id,
    })).catch(() => ({}));
    console.log(`  Clerk state: ${JSON.stringify(clerkState)}`);
    if (clerkState.hasSession) break;
    await page.waitForTimeout(2000);
  }

  // Extract Clerk session info
  const authData = await page.evaluate(async () => {
    const session = window.Clerk?.session;
    if (!session) return null;

    // Get a fresh token to verify auth works
    const token = await session.getToken();

    return {
      sessionId: session.id,
      userId: window.Clerk.user?.id,
      email: window.Clerk.user?.primaryEmailAddress?.emailAddress,
      tokenWorks: !!token,
    };
  });

  if (!authData?.sessionId) {
    console.error('Could not get Clerk session. Try again.');
    await browser.close();
    process.exit(1);
  }

  // Get __client cookie
  const cookies = await context.cookies('https://clerk.alphaxiv.org');
  const clientCookie = cookies.find((c) => c.name === '__client');

  if (!clientCookie) {
    console.error('No __client cookie found.');
    await browser.close();
    process.exit(1);
  }

  // Save auth
  const auth = {
    sessionId: authData.sessionId,
    clientCookie: clientCookie.value,
    userId: authData.userId,
    email: authData.email,
    savedAt: new Date().toISOString(),
  };

  writeFileSync(AUTH_PATH, JSON.stringify(auth, null, 2));
  console.log(`\nSaved to ${AUTH_PATH}`);
  console.log(`  Session: ${auth.sessionId}`);
  console.log(`  User: ${auth.email || auth.userId}`);
  console.log('\nThe MCP server will use this to get fresh tokens. No browser needed at runtime.');

  await browser.close();
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
