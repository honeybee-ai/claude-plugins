#!/usr/bin/env node
/**
 * Waggle MCP Server for Claude Code.
 *
 * Exposes a single "waggle" tool for ACP coordination:
 * publish, claim, release, get_state, set_state, wait.
 *
 * Env tools (read_file, shell, etc.) are injected as native tools
 * by Claudio/propolis — NOT through this MCP server.
 *
 * Config via env vars:
 *   INCUBATOR_URL  - incubator server URL
 *   ACP_NAMESPACE  - coordination namespace
 *   ACP_AGENT_ID   - this agent's ID
 *   ACP_ROLE       - agent's role
 */

import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { AcpHttpBackend } from './http-backend.js';
import { normalizeWait } from './wait.js';
import type { AcpBackend, WaitSpec, Operation, OpResult } from './types.js';

const ACP_ACTIONS = new Set(['publish', 'claim', 'release', 'get_state', 'set_state']);

/**
 * Execute a single ACP operation against the backend.
 */
async function executeOp(op: Operation, backend: AcpBackend): Promise<OpResult> {
  const action = op.do;

  if (!ACP_ACTIONS.has(action)) {
    return { op: action, ok: false, error: `Unknown waggle action "${action}". Available: publish, claim, release, get_state, set_state` };
  }

  try {
    switch (action) {
      case 'publish': {
        const result = await backend.publishEvent(
          op.type as string,
          (op.data as Record<string, unknown>) ?? {},
        );
        return { op: action, ok: true, data: result };
      }
      case 'claim': {
        const result = await backend.claimResource(
          op.resource as string,
          op.value as string | undefined,
        );
        return { op: action, ok: true, data: result };
      }
      case 'release': {
        const result = await backend.releaseResource(op.resource as string);
        return { op: action, ok: true, data: result };
      }
      case 'get_state': {
        const result = await backend.getState(op.key as string | undefined);
        return { op: action, ok: true, data: result };
      }
      case 'set_state': {
        const result = await backend.setState(
          op.key as string,
          op.value,
        );
        return { op: action, ok: true, data: result };
      }
      default:
        return { op: action, ok: false, error: `Unhandled action "${action}"` };
    }
  } catch (err) {
    return { op: action, ok: false, error: (err as Error).message };
  }
}

/**
 * Handle the compound waggle tool call.
 */
export async function handleWaggleTool(
  args: Record<string, unknown>,
  backend: AcpBackend,
): Promise<{ results: OpResult[]; wakeEvents?: string[] }> {
  // Parse dance
  let dance: Operation[];
  const rawDance = args.dance;
  if (typeof rawDance === 'string') {
    dance = JSON.parse(rawDance);
  } else if (Array.isArray(rawDance)) {
    dance = rawDance as Operation[];
  } else {
    dance = [];
  }

  // Execute operations sequentially
  const results: OpResult[] = [];
  for (const op of dance) {
    results.push(await executeOp(op, backend));
  }

  // Handle wait
  let wakeEvents: string[] | undefined;
  if (args.wait !== undefined && args.wait !== false) {
    let waitSpec: WaitSpec;
    if (typeof args.wait === 'string') {
      try {
        waitSpec = JSON.parse(args.wait);
      } catch {
        waitSpec = args.wait; // plain string event type
      }
    } else {
      waitSpec = args.wait as WaitSpec;
    }

    const normalized = normalizeWait(waitSpec);

    if (normalized.pureDelay) {
      // Just sleep
      await new Promise(r => setTimeout(r, normalized.timeout));
      wakeEvents = [];
    } else {
      // Wait for events via backend
      wakeEvents = await backend.waitForWake({
        types: normalized.types,
        timeout: normalized.timeout,
      });
    }
  }

  return { results, ...(wakeEvents !== undefined ? { wakeEvents } : {}) };
}

/**
 * Create and start the MCP server.
 */
export function createServer(backend: AcpBackend): Server {
  const server = new Server(
    { name: 'waggle', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );

  // List tools — one tool: "waggle"
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'waggle',
        description: [
          'Execute ACP coordination operations. Operations run sequentially.',
          'Actions: publish, claim, release, get_state, set_state.',
          'Wait: true (any event), "type" (specific), ["a","b"] (any of), number (sleep ms), {types,timeout}.',
        ].join(' '),
        inputSchema: {
          type: 'object' as const,
          properties: {
            dance: {
              type: 'string',
              description: 'JSON array of operations. Each op: { "do": "action", ...params }. Example: [{"do":"publish","type":"task.done","data":{"result":"ok"}}]',
            },
            wait: {
              type: 'string',
              description: 'Optional wait spec after ops. true, "event_type", ["a","b"], 30000, or {"types":["a"],"timeout":5000}. Omit for no wait.',
            },
          },
          required: ['dance'],
        },
      },
    ],
  }));

  // Call tool
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    if (request.params.name !== 'waggle') {
      return {
        content: [{ type: 'text', text: `Unknown tool: ${request.params.name}` }],
        isError: true,
      };
    }

    try {
      const result = await handleWaggleTool(
        request.params.arguments ?? {},
        backend,
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: `Waggle error: ${(err as Error).message}` }],
        isError: true,
      };
    }
  });

  return server;
}

// ─── Auto-detection ──────────────────────────────────────────────

interface BroodState {
  name: string;
  hives: Record<string, { pid: number; port: number }>;
  startedAt: string;
}

/**
 * Find .honeyb/brood.state.json by walking up from cwd.
 * Returns { url, namespace } or null.
 */
function detectFromBroodState(): { url: string; namespace: string } | null {
  let dir = process.cwd();
  for (let i = 0; i < 20; i++) {
    const stateFile = join(dir, '.honeyb', 'brood.state.json');
    if (existsSync(stateFile)) {
      try {
        const state: BroodState = JSON.parse(readFileSync(stateFile, 'utf-8'));
        const hiveNames = Object.keys(state.hives);
        if (hiveNames.length === 0) return null;
        const firstHive = state.hives[hiveNames[0]];
        // Verify process is still running
        try { process.kill(firstHive.pid, 0); } catch { return null; }
        return {
          url: `http://localhost:${firstHive.port}`,
          namespace: 'default',
        };
      } catch {
        return null;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

// ─── Auto-spawn incubator ────────────────────────────────────────

const DEFAULT_PORT = 3100;

/**
 * Check if something is listening on a port.
 */
async function isPortOpen(port: number): Promise<boolean> {
  const { request: httpReq } = await import('node:http');
  return new Promise((resolve) => {
    const req = httpReq(`http://localhost:${port}/api/state`, { timeout: 2000 }, (res) => {
      res.resume();
      resolve(res.statusCode !== undefined);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end();
  });
}

/**
 * Find the incubator binary. Checks:
 * 1. INCUBATOR_BIN env var
 * 2. Relative to CLAUDE_PLUGIN_ROOT (plugins/acp → incubator)
 * 3. Relative to this file via import.meta.url
 * 4. Relative to cwd (honeybee/incubator/dist/bin.js)
 */
function findIncubatorBin(): string | null {
  if (process.env.INCUBATOR_BIN) return process.env.INCUBATOR_BIN;

  // From plugin root: plugins/acp/ → ../../incubator/dist/bin.js
  const pluginRoot = process.env.CLAUDE_PLUGIN_ROOT;
  if (pluginRoot) {
    const candidate = join(pluginRoot, '..', '..', 'incubator', 'dist', 'bin.js');
    if (existsSync(candidate)) return candidate;
  }

  // From this file: plugins/acp/server/dist/acp-mcp-server.js → 4 levels up
  try {
    const thisFile = new URL(import.meta.url).pathname;
    const candidate = join(dirname(thisFile), '..', '..', '..', '..', 'incubator', 'dist', 'bin.js');
    if (existsSync(candidate)) return candidate;
  } catch { /* not ESM or no import.meta */ }

  // From cwd (likely honeybee/)
  const fromCwd = join(process.cwd(), 'incubator', 'dist', 'bin.js');
  if (existsSync(fromCwd)) return fromCwd;

  return null;
}

let spawnedIncubator: ChildProcess | null = null;

/**
 * Spawn an incubator if none is running. Returns the URL.
 */
async function ensureIncubator(port: number): Promise<string> {
  const url = `http://localhost:${port}`;

  if (await isPortOpen(port)) return url;

  const bin = findIncubatorBin();
  if (!bin) return url; // Can't spawn — ops will error with ECONNREFUSED

  // Spawn detached so it outlives this process
  spawnedIncubator = spawn('node', [bin, `--port=${port}`], {
    detached: true,
    stdio: 'ignore',
  });
  spawnedIncubator.unref();

  // Write state file so other tools can find it
  const stateDir = join(process.cwd(), '.honeyb');
  try {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, 'brood.state.json'), JSON.stringify({
      name: 'waggle-auto',
      hives: { default: { pid: spawnedIncubator.pid, port } },
      startedAt: new Date().toISOString(),
    }, null, 2));
  } catch { /* best effort */ }

  // Wait for it to be ready (up to 5s)
  for (let i = 0; i < 25; i++) {
    await new Promise(r => setTimeout(r, 200));
    if (await isPortOpen(port)) return url;
  }

  return url; // Return anyway — maybe it's still starting
}

// ─── Main (only when run directly, not imported) ─────────────────

const isMainModule = process.argv[1] &&
  (process.argv[1].endsWith('acp-mcp-server.js') || process.argv[1].endsWith('acp-mcp-server.ts'));

if (isMainModule) {
  (async () => {
    // Auto-detect: brood state → env vars → auto-spawn
    const detected = detectFromBroodState();
    const port = detected ? parseInt(new URL(detected.url).port) : DEFAULT_PORT;
    const serverUrl = process.env.INCUBATOR_URL ?? detected?.url ?? await ensureIncubator(port);
    const namespace = process.env.ACP_NAMESPACE ?? detected?.namespace ?? 'default';
    const agentId = process.env.ACP_AGENT_ID ?? `claude-${randomBytes(4).toString('hex')}`;

    const backend = new AcpHttpBackend(serverUrl, namespace, agentId);
    const server = createServer(backend);
    const transport = new StdioServerTransport();
    await server.connect(transport);
  })().catch((err) => {
    console.error('Waggle MCP server error:', (err as Error).message);
    process.exit(1);
  });
}
