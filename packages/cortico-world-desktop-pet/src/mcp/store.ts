/**
 * `<mcpDir>` 下的读写：`plugins.json` 里的服务记录、`<id>/manifest.json` 的桌宠服务目录，以及
 * `mcp.<id>.<NAME>` 形式的密钥键名。
 *
 * `plugins.json` 原子写：先写同目录的临时文件再 rename，半截文件不会出现在原位。`id` 在任何拼路径
 * 之前校验，不合规的记录整条丢弃，读盘不抛。密钥的值不经过这里，只有名字。
 */
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { McpOwner, McpServiceRecord } from './types.ts';

/** 服务 id 的形状；拼进任何路径之前都必须通过它。 */
export const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** `plugins.json` 的文件名，在 `<mcpDir>` 下。 */
export const PLUGINS_FILE = 'plugins.json';
/** 每个服务目录里的清单文件名。 */
export const MANIFEST_FILE = 'manifest.json';

/** 旧布局的目录与清单名，只有重排迁移读它们。 */
const LEGACY_DIR = 'pet';
const LEGACY_MANIFEST_FILE = 'plugin.json';

/**
 * 服务目录里算运行态的名字：chrome 的 profile，以及它在 profile 根上留的单例文件与端口文件。
 * 只认这些，是因为其余文件都可能是服务自己的源码、清单、文档或数据；白名单宁可漏搬，也不搬错。
 */
export const RUNTIME_ENTRIES = ['chrome-profile', 'SingletonLock', 'SingletonSocket', 'SingletonCookie', 'DevToolsActivePort'] as const;

export const isServiceId = (id: unknown): id is string => typeof id === 'string' && ID_PATTERN.test(id);

/** 一个服务需要的密钥在部署密钥里的名字。 */
export const secretKey = (id: string, name: string): string => `mcp.${id}.${name}`;

/** 记录的非 id 字段；读完再由 `readRecord` 逐项判断。 */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function stringList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((s): s is string => typeof s === 'string' && s !== '');
  return out.length > 0 ? out : undefined;
}

function stringMap(v: unknown): Record<string, string> | undefined {
  if (!isPlainObject(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(v)) if (typeof value === 'string') out[key] = value;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * One record read from disk, or null when it is not a service this World can run.
 * The transport is the part that must be usable: a stdio one needs a command, an http one a URL.
 */
export function readRecord(value: unknown): McpServiceRecord | null {
  if (!isPlainObject(value)) return null;
  const id = value.id;
  if (!isServiceId(id)) return null;
  const owner: McpOwner = value.owner === 'user' ? 'user' : 'pet';
  const name = typeof value.name === 'string' && value.name.trim() ? value.name.trim() : id;
  const transport = readTransport(value.transport);
  if (!transport) return null;
  const record: McpServiceRecord = {
    id,
    owner,
    name,
    transport,
    enabled: value.enabled !== false,
    installedAt: typeof value.installedAt === 'string' ? value.installedAt : new Date().toISOString(),
  };
  if (typeof value.description === 'string' && value.description.trim()) record.description = value.description.trim();
  const secrets = stringList(value.secrets);
  if (secrets) record.secrets = secrets;
  return record;
}

function readTransport(value: unknown): McpServiceRecord['transport'] | null {
  if (!isPlainObject(value)) return null;
  if (value.kind === 'stdio') {
    if (typeof value.command !== 'string' || !value.command) return null;
    const args = Array.isArray(value.args) ? value.args.filter((a): a is string => typeof a === 'string') : [];
    const transport: McpServiceRecord['transport'] = { kind: 'stdio', command: value.command, args };
    const env = stringMap(value.env);
    if (env) transport.env = env;
    if (typeof value.cwd === 'string' && value.cwd) transport.cwd = value.cwd;
    return transport;
  }
  if (value.kind === 'http') {
    if (typeof value.url !== 'string' || !/^https?:\/\//.test(value.url)) return null;
    return { kind: 'http', url: value.url };
  }
  return null;
}

/** What `plugins.json` offers: the file's bytes as an array, once it has been written at least once. */
function readJsonArray(file: string): unknown[] {
  if (!existsSync(file)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Writes `plugins.json` through a temporary file in the same directory, then renames it into place. */
export function writeRecords(dir: string, records: readonly McpServiceRecord[]): void {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, PLUGINS_FILE);
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(records, null, 2)}\n`, 'utf8');
  renameSync(temp, file);
}

/** Every readable record of `plugins.json`, in file order, invalid ones dropped; all are user-owned. */
export function readRecords(dir: string): McpServiceRecord[] {
  const out: McpServiceRecord[] = [];
  for (const value of readJsonArray(join(dir, PLUGINS_FILE))) {
    const record = readRecord(value);
    if (record) out.push({ ...record, owner: 'user' });
  }
  return out;
}

/** The directory of a service; throws for an id that may not be turned into a path. */
export function serviceDir(dir: string, id: string): string {
  if (!isServiceId(id)) throw new Error(`Invalid service id: ${id}`);
  return join(dir, id);
}

/** A service's runtime directory under `root`; throws for an id that may not be turned into a path. */
export function serviceRuntimeDir(root: string, id: string): string {
  if (!isServiceId(id)) throw new Error(`Invalid service id: ${id}`);
  return join(root, id);
}

/**
 * Resolves the args that name a file inside `dir` to absolute paths. A service runs with its cwd in the
 * runtime directory, so `index.mjs` would no longer be found from there; flags, their values and
 * anything that is not an existing file of `dir` stay as written.
 */
export function absolutizeArgs(dir: string, args: readonly string[]): string[] {
  const root = resolve(dir);
  return args.map((arg) => {
    if (!arg || arg.startsWith('-') || isAbsolute(arg)) return arg;
    const target = resolve(root, arg);
    if (target === root || !target.startsWith(root + sep)) return arg;
    return statSync(target, { throwIfNoEntry: false })?.isFile() ? target : arg;
  });
}

/** A service's own manifest, the one written next to its entry file. */
export function readPetRecord(dir: string, id: string): McpServiceRecord | null {
  const file = join(serviceDir(dir, id), MANIFEST_FILE);
  if (!existsSync(file)) return null;
  try {
    const record = readRecord(JSON.parse(readFileSync(file, 'utf8')));
    return record ? { ...record, owner: 'pet' } : null;
  } catch {
    return null;
  }
}

/** Writes `<id>/manifest.json`; the record's owner is forced to `pet`. */
export function writePetRecord(dir: string, record: McpServiceRecord): void {
  const target = serviceDir(dir, record.id);
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, MANIFEST_FILE), `${JSON.stringify({ ...record, owner: 'pet' }, null, 2)}\n`, 'utf8');
}

/**
 * Writes one file of a service directory. `name` is relative to it and may use `/` for
 * subdirectories; an empty, absolute or `..` segment is refused.
 */
export function writePetFile(dir: string, id: string, name: string, body: string | Uint8Array): void {
  const target = serviceDir(dir, id);
  const segments = name.split('/');
  if (segments.length === 0 || segments.some((s) => !s || s === '.' || s === '..' || s.includes('\\') || s.includes(':'))) {
    throw new Error(`Invalid file name: ${name}`);
  }
  const file = join(target, ...segments);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
}

/** Removes a service's directory, if it has one. */
export function removePetDir(dir: string, id: string): void {
  if (!isServiceId(id)) throw new Error(`Invalid service id: ${id}`);
  rmSync(join(dir, id), { recursive: true, force: true });
}

/** Whether anything is at `path`, an empty directory included. */
function exists(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false }) !== undefined;
}

/** Whether `path` is a directory. */
function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

/** Whether nothing of value is at `path`: absent, or a directory with no entries in it. */
function free(path: string): boolean {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat) return true;
  return stat.isDirectory() && readdirSync(path).length === 0;
}

/**
 * Moves a directory into place, across file systems too: `renameSync` fails with `EXDEV` where the two are on
 * different ones, and the copy-and-remove path then runs. The source goes only after the copy returned.
 */
function moveTree(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
    rmSync(from, { recursive: true, force: true });
  }
}

/** Moves `previous/name` to `dir/name` when the target is free; true when it did. */
function moveEntry(previous: string, dir: string, name: string): boolean {
  const from = join(previous, name);
  const to = join(dir, name);
  if (!exists(from) || !free(to)) return false;
  mkdirSync(dir, { recursive: true });
  // a directory left by an earlier start would refuse the copy in `moveTree`
  if (exists(to)) rmSync(to, { recursive: true, force: true });
  moveTree(from, to);
  return true;
}

/**
 * Moves what an older app kept in `previous` into `dir`: `plugins.json`, the older `pet/` tree as it stands, and
 * every service directory of the current layout. An entry moves only where `dir` has nothing at that name, an
 * empty directory counting as nothing. What `dir` holds wins, so a second start moves nothing. Nothing in
 * `previous` is removed before its entry has arrived, and a failure comes back as its message rather than thrown.
 */
export function moveMcpDir(previous: string, dir: string): { moved: boolean; error: string | null } {
  if (resolve(previous) === resolve(dir)) return { moved: false, error: null };
  let moved = false;
  try {
    if (!exists(previous)) return { moved: false, error: null };
    for (const name of [PLUGINS_FILE, LEGACY_DIR]) if (moveEntry(previous, dir, name)) moved = true;
    for (const name of readdirSync(previous)) {
      if (!isServiceId(name)) continue;
      if (moveEntry(previous, dir, name)) moved = true;
    }
  } catch (err) {
    return { moved, error: err instanceof Error ? err.message : String(err) };
  }
  return { moved, error: null };
}

/** Whether anything is at `path`, an empty directory or a dangling symlink included. */
function present(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

/**
 * Moves every service's runtime state from `<mcpDir>/<id>/` into `<runtimeDir>/<id>/`: the browser
 * profile and the lock files next to it keep the signed-in state, so they are moved rather than
 * deleted. Only the names in `RUNTIME_ENTRIES` move, and only where the target is free; source
 * files, manifests and documents stay. A second call moves nothing. A failure comes back as its
 * message rather than thrown.
 */
export function moveMcpRuntime(mcpDir: string, runtimeDir: string): { moved: boolean; error: string | null } {
  if (resolve(mcpDir) === resolve(runtimeDir)) return { moved: false, error: null };
  let moved = false;
  try {
    if (!exists(mcpDir)) return { moved: false, error: null };
    for (const name of readdirSync(mcpDir)) {
      const service = join(mcpDir, name);
      if (!isServiceId(name) || !isDirectory(service)) continue;
      for (const entry of RUNTIME_ENTRIES) {
        const from = join(service, entry);
        if (!present(from)) continue;
        const to = join(runtimeDir, name, entry);
        // 目标已有内容时不覆盖、也不删来源：两边都可能是还在用的登录状态
        if (present(to)) continue;
        mkdirSync(join(runtimeDir, name), { recursive: true });
        moveTree(from, to);
        moved = true;
      }
    }
  } catch (err) {
    return { moved, error: err instanceof Error ? err.message : String(err) };
  }
  return { moved, error: null };
}

/** Renames the old manifest in a service directory; a manifest already there wins and the old one stays. */
function renameManifest(serviceDir: string): boolean {
  const old = join(serviceDir, LEGACY_MANIFEST_FILE);
  const next = join(serviceDir, MANIFEST_FILE);
  if (!exists(old) || exists(next)) return false;
  renameSync(old, next);
  return true;
}

/**
 * Rearranges an older `<mcpDir>` into the current layout: `pet/<id>/plugin.json` becomes `<id>/manifest.json`.
 * The manifest is renamed before the directory moves, so a failure leaves the service under `pet/` for the next
 * start. A non-empty service directory of the same id wins, and `pet/` goes once nothing is left in it. A second
 * call moves nothing; a failure comes back as its message rather than thrown.
 */
export function rearrangeMcpDir(dir: string): { moved: boolean; error: string | null } {
  const legacy = join(dir, LEGACY_DIR);
  if (!isDirectory(legacy)) return { moved: false, error: null };
  let moved = false;
  try {
    for (const name of readdirSync(legacy)) {
      const from = join(legacy, name);
      if (!isServiceId(name) || !isDirectory(from)) continue;
      if (renameManifest(from)) moved = true;
      const to = join(dir, name);
      if (!free(to)) continue;
      if (exists(to)) rmSync(to, { recursive: true, force: true });
      moveTree(from, to);
      moved = true;
    }
    if (readdirSync(legacy).length === 0) rmSync(legacy, { recursive: true, force: true });
  } catch (err) {
    return { moved, error: err instanceof Error ? err.message : String(err) };
  }
  return { moved, error: null };
}
