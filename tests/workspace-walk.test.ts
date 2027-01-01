/**
 * 工作区遍历：点目录可见、遍历中消失的文件不抛。
 *
 * 两个用例只差读哪份源码：`build/cortico`（打过 patches/cortico/0002 的那份，应用实际运行的）
 * 必须新行为；`vendor/cortico`（未打补丁）必须还是旧行为。前者要求先 `pnpm run build:cortico`，
 * 同 tests/dynamic-tools.test.ts。消失的文件用悬空符号链接确定性模拟（statSync 抛 ENOENT）。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { GitWorkspaceMemory } from '../vendor/cortico/bots/cormini/persona/memory.ts';

const ROOT = resolve(import.meta.dirname, '..');
const STAGED = join(ROOT, 'build', 'cortico');
const VENDORED = join(ROOT, 'vendor', 'cortico');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 一棵工作区:.mcp 下的服务文件与嵌套点目录、.git、普通文件;可选一条根下的悬空链接。 */
function fixture(withDeadLink: boolean): string {
  const dir = mkdtempSync(join(ROOT, 'build', 'workspace-walk-'));
  dirs.push(dir);
  const put = (rel: string, body: string) => {
    const abs = join(dir, ...rel.split('/'));
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, body);
  };
  put('plain.txt', 'plain\n');
  put('.mcp/site/index.mjs', 'const MARKER = 1;\n');
  put('.mcp/site/chrome-profile/Cookies', 'signed-in\n');
  put('.git/objects/pack', 'pack\n');
  if (withDeadLink) {
    symlinkSync(join(dir, 'no-such-target'), join(dir, 'gone-link'));
    symlinkSync(join(dir, 'no-such-target'), join(dir, '.mcp', 'site', 'gone-link'));
  }
  return dir;
}

async function memoryOf(source: string, dir: string): Promise<GitWorkspaceMemory> {
  const { GitWorkspaceMemory } = await import(pathToFileURL(join(source, 'bots', 'cormini', 'persona', 'memory.ts')).href) as typeof import('../vendor/cortico/bots/cormini/persona/memory.ts');
  return new GitWorkspaceMemory({ memoryDir: dir });
}

describe('工作区遍历补丁 0002', () => {
  it('build/cortico:点目录进 walkFiles 与清单,仅 .git 除外,glob/grep 同样看得见', async () => {
    const mem = await memoryOf(STAGED, fixture(false));
    const files = mem.walkFiles();
    expect(files).toContain('.mcp/site/index.mjs');
    expect(files).toContain('.mcp/site/chrome-profile/Cookies');
    expect(files).toContain('plain.txt');
    expect(files.some((f) => f.startsWith('.git/'))).toBe(false);
    expect(mem.listing('')).toContain('.mcp');
    expect(mem.listing('')).not.toContain('.git/');
    expect(mem.globFiles('**/*.mjs')).toContain('.mcp/site/index.mjs');
    const hits = mem.grep({ match: (l) => l.includes('MARKER') });
    expect(hits.map((h) => h.path)).toContain('.mcp/site/index.mjs');
  });

  it('build/cortico:遍历中消失的文件跳过,不抛', async () => {
    const mem = await memoryOf(STAGED, fixture(true));
    expect(() => mem.walkFiles()).not.toThrow();
    expect(mem.walkFiles()).toContain('.mcp/site/index.mjs');
    expect(() => mem.listing('')).not.toThrow();
  });

  it('vendor/cortico:点目录整条跳过', async () => {
    const mem = await memoryOf(VENDORED, fixture(false));
    const files = mem.walkFiles();
    expect(files).toContain('plain.txt');
    expect(files.some((f) => f.startsWith('.mcp/'))).toBe(false);
    expect(mem.listing('')).not.toContain('.mcp');
  });

  it('vendor/cortico:遍历中消失的文件跳过,不抛', async () => {
    const mem = await memoryOf(VENDORED, fixture(true));
    expect(() => mem.walkFiles()).not.toThrow();
    expect(mem.walkFiles()).toContain('plain.txt');
  });

  /** list_files 工具本体:只差读哪份源码的 workspaceTools,handler 只认 host.memory。 */
  async function listFilesOf(source: string, mem: GitWorkspaceMemory): Promise<(args: Record<string, unknown>) => Promise<string>> {
    const { workspaceTools } = await import(pathToFileURL(join(source, 'bots', 'cormini', 'persona', 'workspaceTools.ts')).href) as typeof import('../vendor/cortico/bots/cormini/persona/workspaceTools.ts');
    const host = { memory: mem } as unknown as Parameters<typeof workspaceTools>[0];
    const tool = workspaceTools(host).find((t) => t.name === 'list_files');
    return tool!.handler! as (args: Record<string, unknown>) => Promise<string>;
  }

  it('build/cortico:list_files 一层列条目,文件夹带尾 /,点目录可见', async () => {
    const list = await listFilesOf(STAGED, await memoryOf(STAGED, fixture(false)));
    const root = await list({});
    expect(root.split('\n')).toContain('.mcp/');
    expect(root.split('\n')).toContain('plain.txt');
    expect(root).not.toContain('.git');
  });

  it('build/cortico:list_files 指定 dir 只列该层', async () => {
    const list = await listFilesOf(STAGED, await memoryOf(STAGED, fixture(false)));
    const inside = await list({ dir: '.mcp' });
    expect(inside.split('\n')).toContain('site/');
    expect(inside).not.toContain('plain.txt');
  });

  it('vendor/cortico:list_files 递归展开且点目录看不见', async () => {
    const list = await listFilesOf(VENDORED, await memoryOf(VENDORED, fixture(false)));
    const root = await list({});
    expect(root).toContain('plain.txt');
    expect(root).not.toContain('.mcp');
  });
});
