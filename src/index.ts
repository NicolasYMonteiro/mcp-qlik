#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { stopVirtualDisplay } from './auth/virtualDisplay.js';
import { logErr } from './config.js';
import { getQixClient } from './qix/session.js';
import { parseMcpProfile, registerTools } from './tools/register.js';

let shuttingDown = false;

async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  setTimeout(() => process.exit(0), 5000).unref();
  await Promise.allSettled([getQixClient().closeAll(), stopVirtualDisplay()]);
  process.exit(0);
}

async function main(): Promise<void> {
  const profile = parseMcpProfile(process.env.QLIK_MCP_PROFILE);
  const build = (process.env.QLIK_MCP_BUILD || 'dev').trim();
  const server = new McpServer({
    name: profile === 'all' ? 'mcp-qlik' : `mcp-qlik-${profile}`,
    version: '2.0.0',
  });

  registerTools(server, profile);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stdin.once('end', shutdown);
  process.stdin.once('close', shutdown);
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  logErr(
    `server ready (stdio) profile=${profile} version=2.0.0 build=${build}`,
  );
}

main().catch((err) => {
  logErr('fatal', err);
  process.exit(1);
});
