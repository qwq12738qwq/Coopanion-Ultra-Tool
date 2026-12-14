#!/usr/bin/env node
/**
 * A minimal MCP server over stdio for the protocol tests: line-delimited JSON-RPC 2.0, the
 * handshake, `tools/list` (optionally paged) and `tools/call`.
 *
 * Flags:
 *   --page-size N     list tools N per page, with cursors, instead of all at once
 *   --exit-at-start   exit before reading anything
 *   --stderr          write a line to stderr at start
 *   --bad-json        write a line that is not JSON before the handshake
 *   --start-file F    count starts in F; the second start and every later one exit at once
 *   --notify-only     answer every request with a notification and no result, as a server that
 *                     never writes a response does
 *   --no-list         answer `initialize`, then drop every `tools/list`
 *   --notify JSON     after answering `initialize`, write one `pet/notify` notification
 *                     whose params are the given JSON object
 *
 * Tools: echo, `read file` (a name needing normalization), image, fail, slow (arguments { ms }), boom
 * (exits the process), never (no answer).
 * `echo` answers with its arguments as JSON so a test can see what arrived.
 */
import { createInterface } from 'node:readline';

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const value = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

if (flag('exit-at-start')) process.exit(7);

const startFile = value('start-file');
if (startFile) {
  const { readFileSync, writeFileSync } = await import('node:fs');
  let starts = 0;
  try {
    starts = Number(readFileSync(startFile, 'utf8')) || 0;
  } catch {
    starts = 0;
  }
  starts += 1;
  writeFileSync(startFile, String(starts));
  if (starts > 1) process.exit(4);
}
if (flag('stderr')) process.stderr.write('fixture server starting\n');
if (flag('bad-json')) process.stdout.write('this is not json\n');

const TOOLS = [
  {
    name: 'echo',
    description: 'Echo the arguments back as text.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: [] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'read file',
    description: 'A name with a space, which the World name turns into an underscore.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'image',
    description: 'Return one small PNG.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'fail',
    description: 'Return isError with a message.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'slow',
    description: 'Answer after ms milliseconds.',
    inputSchema: { type: 'object', properties: { ms: { type: 'number' } } },
    annotations: { destructiveHint: true },
  },
  {
    name: 'boom',
    description: 'Exit the process instead of answering.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'never',
    description: 'Never answer.',
    inputSchema: { type: 'object', properties: {} },
  },
];

const pageSize = Number(value('page-size') ?? 0);
const pending = new Map();

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function notify(method, params) {
  send({ jsonrpc: '2.0', method, params });
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function failRpc(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

function callTool(id, params) {
  const name = params?.name;
  const args = params?.arguments ?? {};
  if (name === 'boom') process.exit(3);
  if (name === 'never') return;
  if (name === 'read file') {
    reply(id, { content: [{ type: 'text', text: `read ${JSON.stringify(args.path ?? '')}` }] });
    return;
  }
  if (name === 'echo') {
    reply(id, { content: [{ type: 'text', text: JSON.stringify(args) }] });
    return;
  }
  if (name === 'image') {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
      'base64',
    );
    reply(id, { content: [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }] });
    return;
  }
  if (name === 'fail') {
    reply(id, { content: [{ type: 'text', text: 'the tool refused' }], isError: true });
    return;
  }
  if (name === 'slow') {
    const ms = Number(args.ms ?? 50);
    const timer = setTimeout(() => reply(id, { content: [{ type: 'text', text: `waited ${ms} ms` }] }), ms);
    pending.set(id, timer);
    return;
  }
  failRpc(id, -32602, `no tool named ${name}`);
}

function listTools(id, params) {
  if (!pageSize) {
    reply(id, { tools: TOOLS });
    return;
  }
  const start = Number(params?.cursor ?? 0);
  const page = TOOLS.slice(start, start + pageSize);
  const next = start + pageSize;
  reply(id, next < TOOLS.length ? { tools: page, nextCursor: String(next) } : { tools: page });
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    process.stderr.write('the client wrote a line that is not JSON\n');
    return;
  }
  // Notifications have no id and need no answer.
  if (message.id === undefined || message.id === null) return;
  const { id, method, params } = message;
  // A server that treats the client's requests as something to announce, and answers none of them.
  if (flag('notify-only')) {
    process.stderr.write(`saw ${method}, announced it\n`);
    notify('notifications/message', { level: 'info', data: `saw ${method}` });
    return;
  }
  if (method === 'initialize') {
    reply(id, {
      protocolVersion: params?.protocolVersion ?? '2024-11-05',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'fixture-server', version: '1.0.0' },
    });
    const notifyParams = value('notify');
    if (notifyParams !== undefined) {
      try {
        notify('pet/notify', JSON.parse(notifyParams));
      } catch {
        process.stderr.write('--notify value is not JSON\n');
      }
    }
    return;
  }
  if (method === 'tools/list') return flag('no-list') ? undefined : listTools(id, params);
  if (method === 'tools/call') return callTool(id, params);
  if (method === 'ping') {
    reply(id, {});
    return;
  }
  failRpc(id, -32601, `no method ${method}`);
});

lines.on('close', () => {
  for (const timer of pending.values()) clearTimeout(timer);
  pending.clear();
  process.exit(0);
});
