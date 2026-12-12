// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';

/** A JSON-RPC message, as the MCP server sends and takes them. */
type Message = { jsonrpc: '2.0'; id?: number; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string } };

/**
 * A client of an in-process MCP server, as Claude Code is one of the discovery server: connected
 * through a transport kept in memory, it asks what the agent would, and gives the server's
 * answers. For tests only: the agent's own calls go through the Agent SDK.
 */
export async function mcpClientOf(server: McpSdkServerConfigWithInstance) {
  const waiting = new Map<number, (message: Message) => void>();
  const transport = {
    onmessage: undefined as ((message: Message) => void) | undefined,
    onclose: undefined as (() => void) | undefined,
    onerror: undefined as ((error: Error) => void) | undefined,
    start: async () => undefined,
    close: async () => transport.onclose?.(),
    send: async (message: Message) => {
      if (typeof message.id === 'number') {
        waiting.get(message.id)?.(message);
        waiting.delete(message.id);
      }
    },
  };
  await server.instance.connect(transport as never);
  let next = 0;
  const ask = (method: string, params: unknown) =>
    new Promise<Message>((resolve) => {
      next += 1;
      waiting.set(next, resolve);
      transport.onmessage!({ jsonrpc: '2.0', id: next, method, params });
    });
  await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } });
  transport.onmessage!({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return {
    /** The tools as the agent is shown them. */
    listTools: async () => ((await ask('tools/list', {})).result as { tools: { name: string; inputSchema: Record<string, unknown>; annotations?: unknown; _meta?: unknown }[] }).tools,
    /** A call as the agent makes it, and the answer it is given. */
    callTool: async (name: string, args: unknown) => (await ask('tools/call', { name, arguments: args })).result as { content: { type: string; text: string }[]; isError?: boolean },
    close: () => server.instance.close(),
  };
}
