#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { logErr } from './config.js';
import { parseMcpProfile, registerTools } from './tools/register.js';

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
  logErr(
    `server ready (stdio) profile=${profile} version=2.0.0 build=${build}`,
  );
}

main().catch((err) => {
  logErr('fatal', err);
  process.exit(1);
});
