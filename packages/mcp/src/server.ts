/**
 * Zero-dependency MCP stdio JSON-RPC 2.0 server for @agenet/mcp.
 *
 * Implements standard MCP lifecycle & tool methods:
 *   - initialize
 *   - notifications/initialized
 *   - ping
 *   - tools/list
 *   - tools/call
 */

import { createInterface } from 'node:readline';
import { executeTool, MCP_TOOLS, type ToolRuntimeConfig } from './tools.ts';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const SERVER_INFO = {
  name: '@agenet/mcp',
  version: '0.1.1',
};

function sendMessage(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function sendResult(id: string | number | null, result: unknown): void {
  sendMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id: string | number | null, code: number, message: string): void {
  sendMessage({ jsonrpc: '2.0', id, error: { code, message } });
}

export function startMcpStdioServer(config: ToolRuntimeConfig): void {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg: JsonRpcRequest;
    try {
      msg = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      sendError(null, -32700, 'Parse error: invalid JSON.');
      return;
    }

    const hasId = msg.id !== undefined && msg.id !== null;
    const id = msg.id ?? null;

    try {
      switch (msg.method) {
        case 'initialize': {
          const requestedVersion =
            typeof msg.params?.protocolVersion === 'string'
              ? msg.params.protocolVersion
              : '2024-11-05';
          sendResult(id, {
            protocolVersion: requestedVersion,
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO,
          });
          return;
        }
        case 'notifications/initialized':
        case 'notifications/cancelled':
          return;
        case 'ping': {
          if (hasId) sendResult(id, {});
          return;
        }
        case 'tools/list': {
          sendResult(id, { tools: MCP_TOOLS });
          return;
        }
        case 'tools/call': {
          const toolName = typeof msg.params?.name === 'string' ? msg.params.name : '';
          const toolArgs =
            typeof msg.params?.arguments === 'object' && msg.params?.arguments !== null
              ? (msg.params.arguments as Record<string, unknown>)
              : {};
          if (!toolName) {
            sendError(id, -32602, 'Invalid params: "name" is required.');
            return;
          }
          try {
            const output = await executeTool(toolName, toolArgs, config);
            sendResult(id, {
              content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
              isError: false,
            });
          } catch (err) {
            sendResult(id, {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(
                    { ok: false, error: err instanceof Error ? err.message : String(err) },
                    null,
                    2,
                  ),
                },
              ],
              isError: true,
            });
          }
          return;
        }
        default: {
          if (hasId) sendError(id, -32601, `Method not found: ${msg.method}`);
        }
      }
    } catch (err) {
      if (hasId) {
        sendError(id, -32603, err instanceof Error ? err.message : 'Internal MCP server error');
      }
    }
  });
}
