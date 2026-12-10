#!/usr/bin/env node
/**
 * A minimal MCP server that reports where it runs: its one tool, `where`, answers with the
 * process's cwd and the args it was started with, so a test can see both.
 */
import { createInterface } from 'node:readline';

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id === undefined || message.id === null) return;
  const { id, method, params } = message;
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? '2024-11-05',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'where-server', version: '1.0.0' },
      },
    });
    return;
  }
  if (method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [{ name: 'where', description: 'Where this process runs.', inputSchema: { type: 'object', properties: {} } }],
      },
    });
    return;
  }
  if (method === 'tools/call') {
    send({
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text: JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(1) }) }] },
    });
    return;
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: `no method ${method}` } });
});

lines.on('close', () => process.exit(0));
