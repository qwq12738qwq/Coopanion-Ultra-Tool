/**
 * 起不来的服务对模型说什么：`register()` 的回执要指出停在哪一步、进程还在不在、stderr 最后写了什么。
 *
 * 真子进程、真 JSON-RPC：`fixtures/server.mjs` 的各种启动方式，加上临时写出的坏脚本（语法错误、缺模块、
 * 启动即退出）。断言的是回执里能让人动手的那几句，不是整段文案。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpRegistry } from '../../src/mcp/registry.ts';
import type { McpServiceRecord } from '../../src/mcp/types.ts';
import { RecordingLogger } from './helpers.ts';

const SERVER = fileURLToPath(new URL('./fixtures/server.mjs', import.meta.url));

const dirs: string[] = [];
const registries: McpRegistry[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-failure-'));
  dirs.push(dir);
  return dir;
}

function makeRegistry(opts: { timeoutMs?: number; startTimeoutMs?: number } = {}) {
  const registry = new McpRegistry({
    dir: tempDir(),
    log: new RecordingLogger('test'),
    toolNameTaken: () => false,
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.startTimeoutMs !== undefined ? { startTimeoutMs: opts.startTimeoutMs } : {}),
  });
  registries.push(registry);
  return registry;
}

function record(id: string, command: string, args: string[]): McpServiceRecord {
  return {
    id, owner: 'pet', name: id,
    transport: { kind: 'stdio', command, args },
    enabled: true, installedAt: new Date().toISOString(),
  };
}

/** Registers a service that cannot start; returns the receipt text the model would read. */
async function failedReceipt(registry: McpRegistry, service: McpServiceRecord): Promise<string> {
  await registry.start();
  const result = await registry.register(service);
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('the service was expected to fail');
  return result.reason;
}

afterEach(async () => {
  for (const registry of registries.splice(0)) await registry.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('MCP 启动失败的回执', () => {
  it('服务只发通知、从不回应：回执说进程还在跑但没往回写', async () => {
    const registry = makeRegistry({ timeoutMs: 500 });
    const reason = await failedReceipt(registry, record('tz-info', process.execPath, [SERVER, '--notify-only']));
    expect(reason).toMatch(/no answer to `initialize` within 500 ms/);
    expect(reason).toMatch(/still running but wrote nothing back/);
    expect(reason).toMatch(/response written to stdout/);
    // the server did write stderr, and it is what tells the model the request arrived at all
    expect(reason).toMatch(/saw initialize, announced it/);
  });

  it('启动即崩溃、stderr 是语法错误：回执直说语法错误并带上那几行', async () => {
    const dir = tempDir();
    const file = join(dir, 'index.mjs');
    writeFileSync(file, 'function broken() {\n  const x = 1;\n}\n]\n');
    const registry = makeRegistry();
    const reason = await failedReceipt(registry, record('syntax', process.execPath, [file]));
    expect(reason).toMatch(/exited with code 1/);
    expect(reason).toMatch(/syntax error: SyntaxError: Unexpected token '\]'/);
    expect(reason).toMatch(/file:\/\/.*index\.mjs:4/);
    expect(reason).toMatch(/SyntaxError/);
  });

  it('进程退出码非 0：回执带退出码与 stderr 尾部', async () => {
    const dir = tempDir();
    const file = join(dir, 'crash.mjs');
    writeFileSync(file, 'console.error("Error: missing API_TOKEN");\nconsole.error("    at start (index.mjs:3:9)");\nprocess.exit(1);\n');
    const registry = makeRegistry();
    const reason = await failedReceipt(registry, record('crash', process.execPath, [file]));
    expect(reason).toMatch(/exited with code 1/);
    expect(reason).toMatch(/Error: missing API_TOKEN/);
    expect(reason).toMatch(/at start \(index\.mjs:3:9\)/);
  });

  it('超时信息带方法名，tools/list 不应答时说的是 tools/list', async () => {
    const registry = makeRegistry({ timeoutMs: 400 });
    const reason = await failedReceipt(registry, record('no-list', process.execPath, [SERVER, '--no-list']));
    expect(reason).toMatch(/no answer to `tools\/list` within 400 ms/);
    expect(reason).toMatch(/still running but wrote nothing back/);
  });

  it('缺模块时直说缺模块，而不是只说退出了', async () => {
    const dir = tempDir();
    const file = join(dir, 'import.mjs');
    writeFileSync(file, 'import nothing from "no-such-package-anywhere";\nconsole.log(nothing);\n');
    const registry = makeRegistry();
    const reason = await failedReceipt(registry, record('missing', process.execPath, [file]));
    expect(reason).toMatch(/a module it imports is missing/);
    expect(reason).toMatch(/ERR_MODULE_NOT_FOUND|Cannot find package 'no-such-package-anywhere'/);
  });

  it('命令跑不起来时说命令没跑起来，而不是说服务退出了', async () => {
    const registry = makeRegistry();
    const reason = await failedReceipt(registry, record('no-binary', '/nonexistent/mcp-server', []));
    expect(reason).toMatch(/the command could not be spawned/);
    expect(reason).toMatch(/ENOENT/);
    expect(reason).toMatch(/stderr: nothing was written/);
  });

  it('回执里的 stderr 是有限的几行：服务写很多行时也只带尾部', async () => {
    const dir = tempDir();
    const file = join(dir, 'noisy.mjs');
    writeFileSync(file, 'for (let i = 0; i < 200; i++) console.error("noise " + i);\nprocess.exit(2);\n');
    const registry = makeRegistry();
    const reason = await failedReceipt(registry, record('noisy', process.execPath, [file]));
    expect(reason).toMatch(/exited with code 2/);
    expect(reason.split('\n').filter((line) => line.startsWith('noise ')).length).toBeLessThanOrEqual(10);
    expect(reason).toMatch(/noise 199/);
  });

  it('错误打到 stdout 混进协议流：回执带上那些行原文,不只说没写回来', async () => {
    const dir = tempDir();
    const file = join(dir, 'loud.mjs');
    writeFileSync(file, 'console.log("Error: missing API_TOKEN in env");\nconsole.log("starting server...");\nsetInterval(() => {}, 1000);\n');
    const registry = makeRegistry({ timeoutMs: 500 });
    const reason = await failedReceipt(registry, record('loud', process.execPath, [file]));
    expect(reason).toMatch(/no answer to `initialize` within 500 ms/);
    expect(reason).toMatch(/missing API_TOKEN in env/);
    expect(reason).toMatch(/stdout/);
  });

  it('被信号杀掉：回执说被信号终止(不是退出码),并带 stderr 尾部', async () => {
    const dir = tempDir();
    const file = join(dir, 'sig.mjs');
    writeFileSync(file, 'console.error("dying now");\nprocess.kill(process.pid, "SIGTERM");\n');
    const registry = makeRegistry();
    const reason = await failedReceipt(registry, record('sig', process.execPath, [file]));
    expect(reason).toMatch(/SIGTERM/);
    expect(reason).toMatch(/dying now/);
    expect(reason).not.toMatch(/it killed by/);
  });
});

describe('MCP 服务的两种时限', () => {
  it('startTimeoutMs 约束握手：服务不应答 initialize 时按它失败', async () => {
    const registry = makeRegistry({ startTimeoutMs: 250 });
    const reason = await failedReceipt(registry, record('quiet', process.execPath, [SERVER, '--notify-only']));
    expect(reason).toMatch(/no answer to `initialize` within 250 ms/);
  });

  it('startTimeoutMs 也约束取工具表', async () => {
    const registry = makeRegistry({ startTimeoutMs: 300 });
    const reason = await failedReceipt(registry, record('no-list', process.execPath, [SERVER, '--no-list']));
    expect(reason).toMatch(/no answer to `tools\/list` within 300 ms/);
  });

  it('tools/call 用请求的截止时间：等待超过 startTimeoutMs 的慢工具仍拿得到答案', async () => {
    const registry = makeRegistry({ startTimeoutMs: 1500 });
    await registry.start();
    await registry.install(record('slow-call', process.execPath, [SERVER]));
    const outcome = await registry.call('slow-call', 'slow', { ms: 2000 }, { role: 'main' } as never);
    expect(outcome.failed).toBeUndefined();
    expect(outcome.text).toBe('waited 2000 ms');
  });
});

describe('MCP 服务的失败状态', () => {
  it('services() 给出同一条原因的拆开版本：步骤、进程状态、stderr', async () => {
    const registry = makeRegistry({ timeoutMs: 400 });
    await registry.start();
    const dir = tempDir();
    const file = join(dir, 'index.mjs');
    writeFileSync(file, 'throw new Error("no config found");\n');
    await registry.install(record('throwing', process.execPath, [file]));
    const state = registry.services().find((s) => s.id === 'throwing')!;
    expect(state.status).toBe('error');
    expect(state.failure?.step).toBe('initialize');
    expect(state.failure?.stderr).toMatch(/no config found/);
    // the one-line error names the cause and leaves the stderr block out
    expect(state.error).toMatch(/exited with code 1/);
    expect(state.error).not.toContain('\n');
  });

  it('call() 到一个起不来的服务：回执说没运行，并给出一句话原因', async () => {
    const registry = makeRegistry({ timeoutMs: 400 });
    await registry.start();
    await registry.install(record('down', '/nonexistent/mcp-server', []));
    const outcome = await registry.call('down', 'echo', {}, { role: 'main', signal: undefined } as never);
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toMatch(/is not running/);
    expect(outcome.text).toMatch(/the command could not be spawned/);
  });
});
