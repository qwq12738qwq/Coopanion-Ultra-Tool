/**
 * 把 `patches/cortico/*.patch` 依次应用到一份已经拷好的 Cortico 上。
 *
 * 补丁打在 `build/cortico`（scripts/stage.ts 拷出、构建 WebUI 之前的临时树），不打在
 * `vendor/cortico`：submodule 保持干净，`git submodule update` 永不冲突。
 *
 * `build/cortico` 不是 git 仓库，但 `build/` 在仓库的忽略列表里，所以从仓库根用
 * `git apply --directory=<目标>` 即可——git 找到的是外层仓库，只借用它的索引与忽略规则，
 * 不往目标目录里写任何 git 元数据。目标目录相对仓库根给出（绝对路径会被 git 判为无效路径）。
 *
 * 已应用的补丁跳过：`git apply --reverse --check` 能反向应用，说明补丁已经在里面。
 *
 * 命令行：`tsx scripts/patch-cortico.ts [--check] [目标目录]`，目标目录缺省 `build/cortico`。
 */
import { existsSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const PATCHES = join(ROOT, 'patches', 'cortico');

export interface PatchOptions {
  /** 目标 Cortico 目录，缺省 `build/cortico`。须在仓库内。 */
  target?: string;
  /** 只检查，不写文件。 */
  check?: boolean;
}

export interface PatchReport {
  applied: string[];
  /** 已经在目标里、这次没动的补丁。 */
  skipped: string[];
  target: string;
}

/** 应用失败时带出补丁名与 git 的原始错误；调用方决定怎么报告。 */
export class PatchError extends Error {
  readonly patch: string;
  readonly detail: string;
  constructor(patch: string, detail: string) {
    super(`补丁失败: ${patch}\n${detail}\n上游可能改了这段,重新生成该 patch。`);
    this.name = 'PatchError';
    this.patch = patch;
    this.detail = detail;
  }
}

/**
 * git 只接受仓库内、相对仓库根的 `--directory`；补丁因此只能在仓库里的目标上应用。
 * 仓库外的临时目录由调用方换一种做法，这里直接报错而不是悄悄打到别处。
 */
function relativeTarget(target: string): string {
  const rel = relative(ROOT, target).split('\\').join('/');
  if (rel === '' || rel.startsWith('..') || rel.startsWith('/')) {
    throw new Error(`补丁目标须在仓库内: ${target}`);
  }
  if (!existsSync(join(target, 'src', 'core'))) {
    throw new Error(`目标不是一份 Cortico: ${target}(先运行 pnpm run build:cortico)`);
  }
  return rel;
}

/** `git apply` 的退出码与 stderr；stderr 原样留作报错正文。 */
function apply(patch: string, directory: string, mode: 'check' | 'apply' | 'reverse-check'): { ok: boolean; stderr: string } {
  const args = ['apply', '--directory', directory];
  if (mode === 'reverse-check') args.push('--reverse', '--check');
  if (mode === 'check') args.push('--check');
  args.push(patch);
  const run = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return { ok: run.status === 0, stderr: (run.stderr ?? '').trim() || (run.error ? String(run.error) : '') };
}

/** 按文件名顺序应用；已应用过的跳过。语义见模块头。 */
export function applyCorticoPatches(options: PatchOptions = {}): PatchReport {
  const target = resolve(options.target ?? join(ROOT, 'build', 'cortico'));
  const directory = relativeTarget(target);
  const report: PatchReport = { applied: [], skipped: [], target };
  if (!existsSync(PATCHES)) return report;
  const patches = readdirSync(PATCHES).filter((name) => name.endsWith('.patch')).sort();
  for (const name of patches) {
    const file = join(PATCHES, name);
    if (apply(file, directory, 'reverse-check').ok) {
      report.skipped.push(name);
      continue;
    }
    const result = apply(file, directory, options.check ? 'check' : 'apply');
    if (!result.ok) throw new PatchError(name, result.stderr);
    report.applied.push(name);
  }
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const target = argv.find((arg) => !arg.startsWith('--'));
  const check = argv.includes('--check');
  try {
    const report = applyCorticoPatches({ ...(target ? { target } : {}), check });
    for (const name of report.skipped) console.log(`已应用,跳过: ${name}`);
    for (const name of report.applied) console.log(`${check ? '可以应用' : '已应用'}: ${name}`);
    const done = check ? '待应用' : '已应用';
    console.log(`补丁 ${report.applied.length} 条${done},共 ${report.applied.length + report.skipped.length} 条 → ${relative(ROOT, report.target)}`);
  } catch (error) {
    console.error(error instanceof PatchError ? error.message : `补丁失败: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
