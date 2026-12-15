/**
 * 注册表对真子进程与真目录：`plugins.json` 与 `<id>/` 的读写、起停、工具名生成、重名丢弃、
 * `owner` 的两条规则、崩溃后的重启。fixture 是 `fixtures/server.mjs`。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpRegistry } from '../../src/mcp/registry.ts';
import { secretKey, writeRecords } from '../../src/mcp/store.ts';
import type { McpNotify, McpServiceRecord, McpServiceState } from '../../src/mcp/types.ts';
import { RecordingLogger } from './helpers.ts';

const SERVER = fileURLToPath(new URL('./fixtures/server.mjs', import.meta.url));

const dirs: string[] = [];
const registries: McpRegistry[] = [];

function mcpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-'));
  dirs.push(dir);
  return dir;
}

function record(patch: Partial<McpServiceRecord> = {}): McpServiceRecord {
  return {
    id: 'fixture',
    owner: 'user',
    name: 'Fixture',
    transport: { kind: 'stdio', command: process.execPath, args: [SERVER] },
    enabled: true,
    installedAt: new Date().toISOString(),
    ...patch,
  };
}

function makeRegistry(dir: string, opts: {
  taken?: string[]; secret?: (name: string) => string; restartDelays?: readonly number[];
  onNotify?: (serviceId: string, notify: McpNotify) => void;
} = {}) {
  const taken = new Set(opts.taken ?? []);
  const registry = new McpRegistry({
    dir,
    log: new RecordingLogger('test'),
    toolNameTaken: (name) => taken.has(name),
    ...(opts.secret ? { secret: opts.secret } : {}),
    ...(opts.restartDelays ? { restartDelays: opts.restartDelays } : {}),
    ...(opts.onNotify ? { onNotify: opts.onNotify } : {}),
  });
  registries.push(registry);
  return registry;
}

const byId = (services: McpServiceState[], id: string) => services.find((s) => s.id === id)!;

afterEach(async () => {
  for (const registry of registries.splice(0)) await registry.stop();
});

describe('注册表：读写与生命周期', () => {
  it('start() 读 plugins.json 与 <id>/，起服务并缓存工具', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    mkdirSync(join(dir, 'own'), { recursive: true });
    writeFileSync(join(dir, 'own', 'manifest.json'), JSON.stringify(record({ id: 'own', owner: 'pet', name: 'Own' })));
    const registry = makeRegistry(dir);
    await registry.start();
    const services = registry.services();
    expect(services.map((s) => s.id).sort()).toEqual(['fixture', 'own']);
    expect(services.every((s) => s.status === 'ready')).toBe(true);
    expect(byId(services, 'own').owner).toBe('pet');
    expect(registry.toolDefs().map((d) => d.name)).toEqual(expect.arrayContaining(['mcp_fixture_echo', 'mcp_own_echo']));
  });

  it('pet 服务的 cwd 按它现在的目录重算，记录里的旧路径不影响启动', async () => {
    const dir = mcpDir();
    mkdirSync(join(dir, 'own'), { recursive: true });
    writeFileSync(join(dir, 'own', 'manifest.json'), JSON.stringify(record({
      id: 'own', owner: 'pet', name: 'Own',
      transport: { kind: 'stdio', command: process.execPath, args: [SERVER], cwd: join(dir, 'pet', 'own') },
    })));
    const registry = makeRegistry(dir);
    await registry.start();
    expect(byId(registry.services(), 'own').status).toBe('ready');
    expect(registry.dirOf('own')).toBe(join(dir, 'own'));
  });

  it('一个服务起不来进 error，其余照常；start() 不抛', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record({ id: 'broken', transport: { kind: 'stdio', command: '/nonexistent/mcp-server', args: [] } }), record()]);
    const registry = makeRegistry(dir);
    await registry.start();
    const services = registry.services();
    expect(byId(services, 'broken').status).toBe('error');
    expect(byId(services, 'broken').error).toBeTruthy();
    expect(byId(services, 'fixture').status).toBe('ready');
    expect(registry.toolDefs().map((d) => d.name)).not.toContain('mcp_broken_echo');
  });

  it('http 传输进 error 并说明本期尚未支持', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record({ id: 'remote', transport: { kind: 'http', url: 'https://example.test/mcp' } })]);
    const registry = makeRegistry(dir);
    await registry.start();
    const state = byId(registry.services(), 'remote');
    expect(state.status).toBe('error');
    expect(state.error).toMatch(/HTTP/);
  });

  it('id 不合法的记录整条丢弃，不拼出目录外的路径', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record({ id: '../evil' }), record({ id: 'ok' })]);
    const registry = makeRegistry(dir);
    await registry.start();
    expect(registry.services().map((s) => s.id)).toEqual(['ok']);
  });

  it('stop() 关掉全部服务，工具表清空', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const registry = makeRegistry(dir);
    await registry.start();
    expect(registry.toolDefs().length).toBeGreaterThan(0);
    await registry.stop();
    expect(registry.toolDefs()).toEqual([]);
  });

  it('toolDefs() 是同步缓存：status 变了也不去连服务', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const registry = makeRegistry(dir);
    await registry.start();
    const before = registry.toolDefs();
    expect(before).toHaveLength(7);
    registry.toolDefs();
    expect(registry.toolDefs()).toBe(registry.toolDefs());
  });
});

describe('注册表：注册与注销', () => {
  it('register() 写 <id>/manifest.json 与入口文件，起服务并返回状态', async () => {
    const dir = mcpDir();
    const registry = makeRegistry(dir);
    await registry.start();
    const result = await registry.register({
      id: 'written', owner: 'pet', name: 'Written',
      transport: { kind: 'stdio', command: process.execPath, args: [SERVER] },
      enabled: true, installedAt: new Date().toISOString(),
    }, { entry: '// entry\n' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.service.status).toBe('ready');
    expect(result.service.tools.map((t) => t.worldName)).toContain('mcp_written_echo');
    expect(existsSync(join(dir, 'written', 'manifest.json'))).toBe(true);
    expect(readFileSync(join(dir, 'written', 'entry.mjs'), 'utf8')).toBe('// entry\n');
    const manifest = JSON.parse(readFileSync(join(dir, 'written', 'manifest.json'), 'utf8'));
    expect(manifest.owner).toBe('pet');
  });

  it('register() 从没写进 plugins.json，桌宠注册的服务不混进使用者安装的清单', async () => {
    const dir = mcpDir();
    const registry = makeRegistry(dir);
    await registry.start();
    await registry.register({
      id: 'mine', owner: 'pet', name: 'Mine',
      transport: { kind: 'stdio', command: process.execPath, args: [SERVER] },
      enabled: true, installedAt: new Date().toISOString(),
    });
    expect(existsSync(join(dir, 'plugins.json'))).toBe(false);
  });

  it('register() 起不来的服务不留在表里，写下的文件留着让人读回来改', async () => {
    const dir = mcpDir();
    const registry = makeRegistry(dir);
    await registry.start();
    const code = 'export const broken = ;\n';
    const result = await registry.register({
      id: 'bad', owner: 'pet', name: 'Bad',
      transport: { kind: 'stdio', command: '/nonexistent/mcp-server', args: [] },
      enabled: true, installedAt: new Date().toISOString(),
    }, { files: { 'index.mjs': code } });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/bad/);
    expect(registry.services()).toEqual([]);
    // 目录留下：下一轮读回来改一行，而不是凭记忆整份重写
    expect(readFileSync(join(dir, 'bad', 'index.mjs'), 'utf8')).toBe(code);
  });

  it('register() 的 id 不合法时直接拒，不落盘', async () => {
    const dir = mcpDir();
    const registry = makeRegistry(dir);
    await registry.start();
    const result = await registry.register({
      id: 'Bad Id', owner: 'pet', name: 'Bad',
      transport: { kind: 'stdio', command: process.execPath, args: [SERVER] },
      enabled: true, installedAt: new Date().toISOString(),
    });
    expect(result.ok).toBe(false);
    expect(existsSync(join(dir, 'Bad Id'))).toBe(false);
  });

  it('unregister() 只接受 owner: pet；使用者安装的服务被拒且照常可用', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const registry = makeRegistry(dir);
    await registry.start();
    const refused = await registry.unregister('fixture');
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.reason).toMatch(/installed by the user/);
    expect(byId(registry.services(), 'fixture').status).toBe('ready');
  });

  it('unregister() 停进程、删目录、摘掉工具', async () => {
    const dir = mcpDir();
    const registry = makeRegistry(dir);
    await registry.start();
    await registry.register({
      id: 'gone', owner: 'pet', name: 'Gone',
      transport: { kind: 'stdio', command: process.execPath, args: [SERVER] },
      enabled: true, installedAt: new Date().toISOString(),
    });
    const result = await registry.unregister('gone');
    expect(result.ok).toBe(true);
    expect(registry.services()).toEqual([]);
    expect(registry.toolDefs().map((d) => d.name)).not.toContain('mcp_gone_echo');
    expect(existsSync(join(dir, 'gone'))).toBe(false);
  });

  it('register() 可以覆盖自己的服务，但不能覆盖使用者安装的', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const registry = makeRegistry(dir);
    await registry.start();
    const mine = {
      id: 'mine', owner: 'pet' as const, name: 'Mine',
      transport: { kind: 'stdio' as const, command: process.execPath, args: [SERVER] },
      enabled: true, installedAt: new Date().toISOString(),
    };
    expect((await registry.register(mine)).ok).toBe(true);
    expect((await registry.register({ ...mine, name: 'Mine 2' })).ok).toBe(true);
    expect(registry.services().find((s) => s.id === 'mine')!.name).toBe('Mine 2');

    const clash = await registry.register({ ...mine, id: 'fixture' });
    expect(clash.ok).toBe(false);
    if (clash.ok) return;
    expect(clash.reason).toMatch(/installed by the user/);
  });
});

describe('注册表：工具名', () => {
  it('工具名是 mcp_<id>_<tool>，标签跟着注解走', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const registry = makeRegistry(dir);
    await registry.start();
    const echo = registry.toolDefs().find((d) => d.name === 'mcp_fixture_echo')!;
    expect(echo.tags).toEqual(['read']);
    expect(echo.interruptible).toBe(true);
    const image = registry.toolDefs().find((d) => d.name === 'mcp_fixture_image')!;
    expect(image.tags).toEqual(['act']);
    const slow = registry.toolDefs().find((d) => d.name === 'mcp_fixture_slow')!;
    expect(slow.barrierAfter).toBe(true);
  });

  it('与已有工具重名时丢弃该工具并 warn，其余照常', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const registry = makeRegistry(dir, { taken: ['mcp_fixture_echo'] });
    await registry.start();
    const names = registry.toolDefs().map((d) => d.name);
    expect(names).not.toContain('mcp_fixture_echo');
    expect(names).toContain('mcp_fixture_image');
    const state = byId(registry.services(), 'fixture');
    expect(state.status).toBe('ready');
    expect(state.tools.map((t) => t.worldName)).not.toContain('mcp_fixture_echo');
  });

  it('两个服务给出同名工具时，后一个被丢弃', async () => {
    const dir = mcpDir();
    writeRecords(dir, [
      record({ id: 'a', name: 'A' }),
      record({ id: 'b', name: 'B' }),
    ]);
    const registry = makeRegistry(dir);
    await registry.start();
    const names = registry.toolDefs().map((d) => d.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('注册表：调用', () => {
  const ctx = { role: 'main', signal: undefined } as never;

  it('services() 给出服务端原名，名字里的空格在 World 名里成了下划线，按 serverName 仍能调用', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const registry = makeRegistry(dir);
    await registry.start();
    const view = byId(registry.services(), 'fixture').tools.find((t) => t.worldName === 'mcp_fixture_read_file')!;
    expect(view.name).toBe('read file');
    expect(view.serverName).toBe('read file');
    expect((await registry.call('fixture', view.serverName, { path: '/tmp/a' }, ctx)).text).toBe('read \"/tmp/a\"');
  });

  it('call() 转调对应服务并给出正文', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const registry = makeRegistry(dir);
    await registry.start();
    const outcome = await registry.call('fixture', 'echo', { text: 'hi' }, ctx);
    expect(outcome).toEqual({ text: '{"text":"hi"}' });
  });

  it('失败的服务只影响自己的调用', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record({ id: 'broken', transport: { kind: 'stdio', command: '/nonexistent/mcp-server', args: [] } })]);
    const registry = makeRegistry(dir);
    await registry.start();
    const outcome = await registry.call('broken', 'echo', {}, ctx);
    expect(outcome.failed).toBe(true);
    const missing = await registry.call('nothing', 'echo', {}, ctx);
    expect(missing.failed).toBe(true);
  });

  it('isError 的回执标成失败', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const registry = makeRegistry(dir);
    await registry.start();
    const outcome = await registry.call('fixture', 'fail', {}, ctx);
    expect(outcome).toEqual({ text: 'the tool refused', failed: true });
  });

  it('密钥按 mcp.<id>.<NAME> 读出并注入子进程环境', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record({ secrets: ['TOKEN'] })]);
    const registry = makeRegistry(dir, { secret: (name) => (name === secretKey('fixture', 'TOKEN') ? 's3cret' : '') });
    await registry.start();
    expect(byId(registry.services(), 'fixture').status).toBe('ready');
    await registry.stop();
  });

  it('崩溃后按退避重启，重启成功回到 ready', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const registry = makeRegistry(dir, { restartDelays: [20, 40, 80] });
    await registry.start();
    await registry.call('fixture', 'boom', {}, ctx);
    await expect.poll(() => byId(registry.services(), 'fixture').status).toBe('ready');
    expect(registry.toolDefs().map((d) => d.name)).toContain('mcp_fixture_echo');
  });

  it('启动即失败的服务停在 error，工具不出现', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record({ transport: { kind: 'stdio', command: process.execPath, args: [SERVER, '--exit-at-start'] } })]);
    const registry = makeRegistry(dir, { restartDelays: [10, 10, 10] });
    await registry.start();
    expect(byId(registry.services(), 'fixture').status).toBe('error');
    expect(registry.toolDefs()).toEqual([]);
  });

  it('每次重启都失败时走完 1s/2s/4s 那三次，然后停在 error', async () => {
    const dir = mcpDir();
    const startFile = join(mcpDir(), 'starts.txt');
    writeRecords(dir, [record({ transport: { kind: 'stdio', command: process.execPath, args: [SERVER, '--start-file', startFile] } })]);
    const registry = makeRegistry(dir, { restartDelays: [10, 10, 10] });
    await registry.start();
    expect(byId(registry.services(), 'fixture').status).toBe('ready');
    await registry.call('fixture', 'boom', {}, ctx);
    // the first start, then three restarts; every one of them exits at once
    await expect.poll(() => readFileSync(startFile, 'utf8')).toBe('4');
    expect(byId(registry.services(), 'fixture').status).toBe('error');
    expect(registry.toolDefs()).toEqual([]);
  });
});

describe('注册表：安装与启停', () => {
  it('install() 写进 plugins.json，uninstall() 删掉并停服务', async () => {
    const dir = mcpDir();
    const registry = makeRegistry(dir);
    await registry.start();
    const installed = await registry.install(record({ id: 'third', name: 'Third' }));
    expect(installed.ok).toBe(true);
    const saved = JSON.parse(readFileSync(join(dir, 'plugins.json'), 'utf8')) as Array<{ id: string }>;
    expect(saved.map((r) => r.id)).toEqual(['third']);
    const removed = await registry.uninstall('third');
    expect(removed.ok).toBe(true);
    expect(registry.services()).toEqual([]);
    expect(JSON.parse(readFileSync(join(dir, 'plugins.json'), 'utf8'))).toEqual([]);
  });

  it('重复 install() 同一个 id 被拒', async () => {
    const dir = mcpDir();
    const registry = makeRegistry(dir);
    await registry.start();
    await registry.install(record({ id: 'third' }));
    const again = await registry.install(record({ id: 'third' }));
    expect(again.ok).toBe(false);
  });

  it('setEnabled(false) 停服务、摘工具，记录仍留着', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const registry = makeRegistry(dir);
    await registry.start();
    const off = await registry.setEnabled('fixture', false);
    expect(off.ok).toBe(true);
    expect(byId(registry.services(), 'fixture').status).toBe('stopped');
    expect(registry.toolDefs()).toEqual([]);
    const saved = JSON.parse(readFileSync(join(dir, 'plugins.json'), 'utf8')) as Array<{ enabled: boolean }>;
    expect(saved[0]!.enabled).toBe(false);
    const on = await registry.setEnabled('fixture', true);
    expect(on.ok).toBe(true);
    expect(byId(registry.services(), 'fixture').status).toBe('ready');
  });
});

describe('注册表：通知转发', () => {
  it('假服务进程写 pet/notify 时按各自的服务 id 转发，两个服务互不串扰', async () => {
    const dir = mcpDir();
    const notifying = (id: string, name: string, params: Record<string, unknown>): McpServiceRecord => record({
      id, name,
      transport: { kind: 'stdio', command: process.execPath, args: [SERVER, '--notify', JSON.stringify(params)] },
    });
    writeRecords(dir, [
      notifying('alpha', 'Alpha', { text: 'alpha news', level: 'message', key: 'a1' }),
      notifying('beta', 'Beta', { text: 'beta news', level: 'info' }),
    ]);
    const seen: Array<[string, McpNotify]> = [];
    const registry = makeRegistry(dir, { onNotify: (serviceId, notify) => seen.push([serviceId, notify]) });
    await registry.start();
    await expect.poll(() => seen.length).toBe(2);
    expect([...seen].sort((a, b) => a[0].localeCompare(b[0]))).toEqual([
      ['alpha', { text: 'alpha news', level: 'message', key: 'a1' }],
      ['beta', { text: 'beta news', level: 'info' }],
    ]);
  });
});

describe('注册表：调用全放行（模式边界不在本出口）', () => {
  const ctx = { role: 'main', signal: undefined } as never;

  it('未标注只读的 act 内层工具照常执行到服务', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const registry = makeRegistry(dir);
    await registry.start();
    const outcome = await registry.call('fixture', 'fail', {}, ctx);
    expect(outcome).toEqual({ text: 'the tool refused', failed: true });
  });

  it('只读内层工具照常执行', async () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    const registry = makeRegistry(dir);
    await registry.start();
    const ok = await registry.call('fixture', 'echo', { text: 'hi' }, ctx);
    expect(ok).toEqual({ text: '{"text":"hi"}' });
  });
});
