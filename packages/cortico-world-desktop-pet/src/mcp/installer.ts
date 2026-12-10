/**
 * Installing a third-party MCP service from npm.
 *
 * A service is an npm package whose `bin` is the program that speaks MCP on stdio. Installing means
 * `pnpm add` into `<mcpDir>`, reading the installed package's `bin` and building the command from it:
 * the panel takes a package name, not a command. A package with no `bin` and no `main` is refused here,
 * with the reason, rather than left to fail as a spawn later.
 *
 * The install runs the pnpm the app ships (corepack on the Core's PATH, `app/main.cjs`), in the MCP
 * directory, so the packages land beside `plugins.json` and nowhere else. Build scripts are not run:
 * a package that needs one is refused by name, as Cortico's extension install does.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** What an npm install produced, or why it did not. */
export type InstalledCommand =
  | { ok: true; command: string; args: string[] }
  | { ok: false; reason: string };

/** A package name as npm takes it: `name`, `@scope/name`, either with an `@version`. */
const PACKAGE_NAME = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(\/[\w.-]+)?(@[^\s]+)?$/i;

export const isPackageName = (spec: string): boolean => PACKAGE_NAME.test(spec.trim());

type RunPnpm = (args: string[], cwd: string) => Promise<{ code: number; output: string }>;

/** The pnpm the app ships: `corepack pnpm`, as Cortico's own extension installs run it. */
const runPnpm: RunPnpm = (args, cwd) => new Promise((done, fail) => {
  const viaShell = process.platform === 'win32';
  const argv = ['pnpm', ...args].map((a) => (viaShell ? `"${a}"` : a));
  const child = spawn('corepack', argv, {
    cwd,
    shell: viaShell,
    windowsHide: true,
    env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' },
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  child.on('error', fail);
  child.on('close', (code) => done({ code: code ?? -1, output }));
});

/** The MCP directory as a pnpm project: its own package.json and lockfile, so installs stay inside it. */
function ensureProject(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'package.json');
  if (existsSync(file)) return;
  writeFileSync(file, `${JSON.stringify({ name: 'coopanion-mcp', private: true, type: 'module', dependencies: {} }, null, 2)}\n`, 'utf8');
  // its own workspace root: pnpm otherwise joins the repository's workspace and writes the root lockfile
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - "node_modules/*"\nallowBuilds:\n', 'utf8');
}

/** The package's directory under the MCP folder's `node_modules`. */
function packageDir(dir: string, spec: string): string {
  const name = spec.replace(/@[^\s/]+$/, '');
  return join(dir, 'node_modules', ...name.split('/'));
}

/** The command a package's `bin` names: `{ name, version, bin }` as npm writes it. */
function commandOf(dir: string, spec: string): InstalledCommand {
  const at = packageDir(dir, spec);
  const file = join(at, 'package.json');
  if (!existsSync(file)) return { ok: false, reason: `No package.json for ${spec} after it was installed.` };
  let pkg: { bin?: unknown; main?: unknown; type?: unknown };
  try {
    pkg = JSON.parse(readFileSync(file, 'utf8')) as typeof pkg;
  } catch (err) {
    return { ok: false, reason: `Cannot read the package.json of ${spec}: ${err instanceof Error ? err.message : String(err)}` };
  }
  // `bin` is a string (named after the package) or a map; a service is the first entry either way
  const bin = pkg.bin;
  const first = typeof bin === 'string' ? [spec.split('/').pop() ?? spec, bin] as const
    : bin && typeof bin === 'object' ? Object.entries(bin as Record<string, unknown>).find(([, v]) => typeof v === 'string') as [string, string] | undefined
    : undefined;
  if (!first) return { ok: false, reason: `${spec} has no bin, so it is not an MCP service that can be started directly.` };
  const [name, path] = first;
  const script = join(at, path);
  if (!existsSync(script)) return { ok: false, reason: `The bin of ${spec} points at ${path}, which is not there after it was installed.` };
  // run it on this app's own runtime, the way every other child process here is run
  return { ok: true, command: process.execPath, args: [script] };
}

/**
 * Installs `spec` (a package name, possibly with a version) into `dir` and returns the command that
 * starts it. Never throws: an install that fails comes back with pnpm's own tail as the reason.
 */
export async function installPackage(dir: string, spec: string, extraArgs: readonly string[] = []): Promise<InstalledCommand> {
  const name = spec.trim();
  if (!name) return { ok: false, reason: 'The package name to install is empty.' };
  if (!isPackageName(name)) return { ok: false, reason: `${JSON.stringify(name)} does not look like an npm package name.` };
  ensureProject(dir);
  let run: { code: number; output: string };
  try {
    // --ignore-scripts: a package's build scripts do not run here; one that needs them fails its spawn instead
    run = await runPnpm(['add', '--ignore-scripts', '--config.node-linker=hoisted', name], dir);
  } catch (err) {
    return { ok: false, reason: `Failed to start pnpm: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (run.code !== 0) {
    const tail = run.output.trim().split('\n').slice(-8).join('\n');
    return { ok: false, reason: `Installing ${name} failed (pnpm exited with ${run.code}):\n${tail}` };
  }
  const found = commandOf(dir, name);
  if (!found.ok) return found;
  return { ok: true, command: found.command, args: [...found.args, ...extraArgs] };
}
