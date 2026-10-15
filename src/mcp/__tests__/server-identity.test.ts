import { createRequire } from 'node:module';
import { describe, it, expect, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createMastServer } from '../server.js';
import { registerSearchTool } from '../tools/search.js';
import type { AppContext } from '../context.js';

const require = createRequire(import.meta.url);
const manifest = require('../../../package.json') as { version: string };

// Drives the real `initialize` handshake: what a client is told is the contract,
// not the constant the server happens to hold.
describe('MCP server identity — initialize handshake', () => {
  const clients: Client[] = [];

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
  });

  async function connect(): Promise<Client> {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'identity-test', version: '0.0.0' }, { capabilities: {} });
    clients.push(client);
    await createMastServer().connect(serverSide);
    await client.connect(clientSide);
    return client;
  }

  it('reports the package.json version as the server version', async () => {
    const client = await connect();

    expect(client.getServerVersion()?.version).toBe(manifest.version);
  });

  it('sends instructions that point the agent at mast_search', async () => {
    const client = await connect();

    expect(client.getInstructions() ?? '').toContain('mast_search');
  });

  // A contract string the agent reads on every call: the only observable here is the
  // text, so this asserts substrings. It pins that the doc-control advice exists, not
  // its wording; the mechanisms themselves are pinned in search/__tests__/search-docs-scope.test.ts.
  it('tells the agent how to keep Markdown docs out of mast_search, in the instructions', async () => {
    const client = await connect();

    expect(client.getInstructions() ?? '').toContain("language: 'typescript'");
  });

  it('tells the agent how to exclude and how to ask for docs, in the mast_search description', () => {
    let description = '';
    // mast-assertion-rule-allow: registration only reads the tool's name, description and
    // schema; the handler (the only user of ctx) is never invoked, so the stand-ins are inert.
    const server = {
      tool(name: string, text: string) {
        if (name === 'mast_search') description = text;
      },
    } as unknown as McpServer;
    registerSearchTool(server, {} as unknown as AppContext);

    expect(description).toContain("language: 'typescript'");
    expect(description).toContain("language: 'markdown'");
  });
});
