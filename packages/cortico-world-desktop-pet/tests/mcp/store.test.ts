/**
 * 磁盘记录：`plugins.json` 与 `<id>/manifest.json` 的读回、原子写、目录安全、旧布局的重排，以及密钥键名的形状。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isServiceId, MANIFEST_FILE, moveMcpDir, readPetRecord, readRecords, rearrangeMcpDir, removePetDir, secretKey, serviceDir,
  writePetFile, writePetRecord, writeRecords,
} from '../../src/mcp/store.ts';
import type { McpServiceRecord } from '../../src/mcp/types.ts';

const dirs: string[] = [];

/** The names the layout before the rearrange used; written here so the migration is tested against them. */
const LEGACY_DIR = 'pet';
const LEGACY_MANIFEST = 'plugin.json';

function mcpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-store-'));
  dirs.push(dir);
  return dir;
}

function record(patch: Partial<McpServiceRecord> = {}): McpServiceRecord {
  return {
    id: 'fixture',
    owner: 'user',
    name: 'Fixture',
    transport: { kind: 'stdio', command: 'node', args: ['server.mjs'] },
    enabled: true,
    installedAt: '2026-01-02T03:04:05.000Z',
    ...patch,
  };
}

/** Writes a service the way the layout before the rearrange kept it: `pet/<id>/plugin.json`. */
function writeLegacyService(dir: string, id: string): void {
  const service = join(dir, LEGACY_DIR, id);
  mkdirSync(service, { recursive: true });
  writeFileSync(join(service, LEGACY_MANIFEST), JSON.stringify(record({ id, owner: 'pet' })));
  writeFileSync(join(service, 'index.mjs'), 'export const a = 1;\n');
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('服务 id', () => {
  it('只接受小写字母、数字与连字符，首字符不是连字符，最长 32', () => {
    expect(isServiceId('files')).toBe(true);
    expect(isServiceId('a1-b2')).toBe(true);
    expect(isServiceId('a'.repeat(32))).toBe(true);
    expect(isServiceId('')).toBe(false);
    expect(isServiceId('-lead')).toBe(false);
    expect(isServiceId('Upper')).toBe(false);
    expect(isServiceId('../evil')).toBe(false);
    expect(isServiceId('a/b')).toBe(false);
    expect(isServiceId('a'.repeat(33))).toBe(false);
  });

  it('拼路径前校验 id：不合法的 id 抛错，不返回目录外的路径', () => {
    expect(() => serviceDir('/tmp/mcp', '../etc')).toThrow();
    expect(() => removePetDir('/tmp/mcp', '../etc')).toThrow();
    expect(serviceDir('/tmp/mcp', 'ok')).toBe(join('/tmp/mcp', 'ok'));
  });
});

describe('plugins.json', () => {
  it('写进去的每一项都能读回来，字段按原样', () => {
    const dir = mcpDir();
    const original = record({ description: 'A fixture.', secrets: ['TOKEN'] });
    writeRecords(dir, [original]);
    expect(readRecords(dir)).toEqual([original]);
  });

  it('原子写：写完原地只有 plugins.json，没有临时文件', () => {
    const dir = mcpDir();
    writeRecords(dir, [record()]);
    expect(readdirSync(dir)).toEqual(['plugins.json']);
  });

  it('文件坏了或不是数组时读回空表，不抛', () => {
    const dir = mcpDir();
    writeFileSync(join(dir, 'plugins.json'), '{not json');
    expect(readRecords(dir)).toEqual([]);
    writeFileSync(join(dir, 'plugins.json'), '{"a":1}');
    expect(readRecords(dir)).toEqual([]);
  });

  it('字段不合规的条目整条丢弃，其余照读', () => {
    const dir = mcpDir();
    writeFileSync(join(dir, 'plugins.json'), JSON.stringify([
      record({ id: '../evil' }),
      { id: 'no-transport', name: 'X', owner: 'user' },
      { id: 'http', name: 'H', owner: 'user', transport: { kind: 'http', url: 'ftp://x' } },
      record({ id: 'good' }),
    ]));
    expect(readRecords(dir).map((r) => r.id)).toEqual(['good']);
  });

  it('缺省值按记录契约补：args 空数组、enabled 缺省 true，plugins.json 里的一律是使用者装的', () => {
    const dir = mcpDir();
    writeFileSync(join(dir, 'plugins.json'), JSON.stringify([
      { id: 'sparse', name: 'Sparse', transport: { kind: 'stdio', command: 'node' } },
    ]));
    const [loaded] = readRecords(dir);
    expect(loaded).toEqual({
      id: 'sparse', owner: 'user', name: 'Sparse',
      transport: { kind: 'stdio', command: 'node', args: [] },
      enabled: true, installedAt: expect.any(String),
    });
  });
});

describe('<id>/', () => {
  it('manifest.json 写读一致，owner 恒为 pet', () => {
    const dir = mcpDir();
    writePetRecord(dir, record({ id: 'own', owner: 'user' }));
    expect(readPetRecord(dir, 'own')).toEqual(record({ id: 'own', owner: 'pet' }));
    expect(existsSync(join(dir, 'own', MANIFEST_FILE))).toBe(true);
  });

  it('没有目录时读回 null', () => {
    expect(readPetRecord(mcpDir(), 'absent')).toBeNull();
  });

  it('小文件可以放子目录；越界的名字被拒，目录外什么也没写', () => {
    const dir = mcpDir();
    writePetFile(dir, 'own', 'lib/helper.mjs', 'export const a = 1;\n');
    expect(readFileSync(join(dir, 'own', 'lib', 'helper.mjs'), 'utf8')).toBe('export const a = 1;\n');
    for (const name of ['../escape.txt', '/abs.txt', 'a/../../b.txt', 'C:/x.txt', 'a\\b.txt', '']) {
      expect(() => writePetFile(dir, 'own', name, 'x'), name).toThrow();
    }
    expect(existsSync(join(dir, 'escape.txt'))).toBe(false);
  });

  it('写 Uint8Array 也照写', () => {
    const dir = mcpDir();
    writePetFile(dir, 'own', 'blob.bin', new Uint8Array([1, 2, 3]));
    expect([...readFileSync(join(dir, 'own', 'blob.bin'))]).toEqual([1, 2, 3]);
  });
});

describe('密钥键名', () => {
  it('是 mcp.<id>.<NAME>', () => {
    expect(secretKey('files', 'TOKEN')).toBe('mcp.files.TOKEN');
  });
});

describe('搬目录', () => {
  /** An older MCP directory: one recorded install and one service of the bot's own under `pet/`. */
  function oldDir(): string {
    const dir = mcpDir();
    writeRecords(dir, [record({ id: 'installed' })]);
    writeLegacyService(dir, 'mine');
    return dir;
  }

  /** A directory in the current layout: one recorded install and one service of the bot's own in `<id>/`. */
  function newDir(): string {
    const dir = mcpDir();
    writeRecords(dir, [record({ id: 'installed' })]);
    writePetRecord(dir, record({ id: 'mine', owner: 'pet' }));
    writePetFile(dir, 'mine', 'index.mjs', 'export const a = 1;\n');
    return dir;
  }

  it('把旧布局的 plugins.json 与 pet/ 搬到新目录，旧目录不再留着它们', () => {
    const from = oldDir();
    const to = mcpDir();
    expect(moveMcpDir(from, to)).toEqual({ moved: true, error: null });
    expect(readRecords(to)).toEqual([record({ id: 'installed' })]);
    expect(existsSync(join(to, 'pet', 'mine', LEGACY_MANIFEST))).toBe(true);
    expect(existsSync(join(from, 'pet'))).toBe(false);
    expect(existsSync(join(from, 'plugins.json'))).toBe(false);
  });

  it('把新布局的服务目录也搬，旧目录不再留着它', () => {
    const from = newDir();
    const to = mcpDir();
    expect(moveMcpDir(from, to)).toEqual({ moved: true, error: null });
    expect(readPetRecord(to, 'mine')).toEqual(record({ id: 'mine', owner: 'pet' }));
    expect(readFileSync(join(to, 'mine', 'index.mjs'), 'utf8')).toBe('export const a = 1;\n');
    expect(existsSync(join(from, 'mine'))).toBe(false);
  });

  it('再搬一次什么也不动：新目录已有的留下', () => {
    const from = oldDir();
    const to = mcpDir();
    moveMcpDir(from, to);
    writePetRecord(to, record({ id: 'newer', owner: 'pet' }));
    expect(moveMcpDir(from, to)).toEqual({ moved: false, error: null });
    expect(readPetRecord(to, 'newer')).not.toBeNull();
    expect(existsSync(join(to, 'pet', 'mine'))).toBe(true);
  });

  it('旧目录不在时什么也不做，不抛', () => {
    const from = mcpDir();
    const to = join(from, 'new');
    expect(moveMcpDir(join(from, 'absent'), to)).toEqual({ moved: false, error: null });
    expect(existsSync(to)).toBe(false);
  });

  it('有记录而没有服务目录时只搬记录', () => {
    const from = mcpDir();
    writeRecords(from, [record({ id: 'installed' })]);
    const to = mcpDir();
    expect(moveMcpDir(from, to)).toEqual({ moved: true, error: null });
    expect(readRecords(to)).toEqual([record({ id: 'installed' })]);
    expect(existsSync(join(to, 'pet'))).toBe(false);
  });

  it('新目录里同名的空目录让路，非空的不让', () => {
    const empty = mcpDir();
    mkdirSync(join(empty, 'pet'), { recursive: true });
    expect(moveMcpDir(oldDir(), empty).moved).toBe(true);
    expect(existsSync(join(empty, 'pet', 'mine', LEGACY_MANIFEST))).toBe(true);

    const kept = mcpDir();
    mkdirSync(join(kept, 'pet', 'mine'), { recursive: true });
    writeFileSync(join(kept, 'pet', 'mine', LEGACY_MANIFEST), JSON.stringify(record({ id: 'mine', owner: 'pet', name: 'Kept' })));
    expect(moveMcpDir(oldDir(), kept).moved).toBe(true);
    expect(JSON.parse(readFileSync(join(kept, 'pet', 'mine', LEGACY_MANIFEST), 'utf8')).name).toBe('Kept');
  });
});

describe('重排到 <id>/', () => {
  it('把 pet/<id>/plugin.json 搬成 <id>/manifest.json，文件跟着走，空 pet/ 删掉', () => {
    const dir = mcpDir();
    writeLegacyService(dir, 'mine');
    expect(rearrangeMcpDir(dir)).toEqual({ moved: true, error: null });
    expect(readPetRecord(dir, 'mine')).toEqual(record({ id: 'mine', owner: 'pet' }));
    expect(readFileSync(join(dir, 'mine', 'index.mjs'), 'utf8')).toBe('export const a = 1;\n');
    expect(existsSync(join(dir, 'mine', LEGACY_MANIFEST))).toBe(false);
    expect(existsSync(join(dir, 'pet'))).toBe(false);
  });

  it('再跑一次什么也不动', () => {
    const dir = mcpDir();
    writeLegacyService(dir, 'mine');
    rearrangeMcpDir(dir);
    const before = readdirSync(dir).sort();
    expect(rearrangeMcpDir(dir)).toEqual({ moved: false, error: null });
    expect(readdirSync(dir).sort()).toEqual(before);
  });

  it('pet/ 不存在时不动', () => {
    const dir = mcpDir();
    writePetRecord(dir, record({ id: 'mine', owner: 'pet' }));
    const before = readdirSync(dir).sort();
    expect(rearrangeMcpDir(dir)).toEqual({ moved: false, error: null });
    expect(readdirSync(dir).sort()).toEqual(before);
    expect(readPetRecord(dir, 'mine')).not.toBeNull();
  });

  it('pet/ 空了就删掉', () => {
    const dir = mcpDir();
    mkdirSync(join(dir, 'pet'));
    expect(rearrangeMcpDir(dir)).toEqual({ moved: false, error: null });
    expect(existsSync(join(dir, 'pet'))).toBe(false);
  });

  it('同名的服务目录已经非空时让位，旧的不删', () => {
    const dir = mcpDir();
    writeLegacyService(dir, 'mine');
    mkdirSync(join(dir, 'mine'), { recursive: true });
    writeFileSync(join(dir, 'mine', MANIFEST_FILE), JSON.stringify(record({ id: 'mine', owner: 'pet', name: 'Kept' })));
    expect(rearrangeMcpDir(dir).error).toBeNull();
    expect(readPetRecord(dir, 'mine')).toMatchObject({ name: 'Kept' });
    expect(existsSync(join(dir, 'pet', 'mine', MANIFEST_FILE))).toBe(true);
  });

  it('同名的空目录让路', () => {
    const dir = mcpDir();
    writeLegacyService(dir, 'mine');
    mkdirSync(join(dir, 'mine'));
    expect(rearrangeMcpDir(dir)).toEqual({ moved: true, error: null });
    expect(readPetRecord(dir, 'mine')).not.toBeNull();
    expect(readFileSync(join(dir, 'mine', 'index.mjs'), 'utf8')).toBe('export const a = 1;\n');
  });
});
