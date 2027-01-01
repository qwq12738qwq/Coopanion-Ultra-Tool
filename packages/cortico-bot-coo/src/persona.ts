/**
 * Coo's Persona: Cortico's Cormini with five changes for the desktop pet.
 *
 * - `PARTNER.md` in the workspace goes into the system prefix whole (Cormini's partner segment), after a
 *   standing line asking Coo to keep it short and put details under `partner/`, and cannot be deleted with
 *   `delete_file`, as `CONSTITUTION.md` cannot.
 * - The prefix says how Coo keeps its workspace (`MEMORY_NOTE`, Cormini's memory segment, before the workspace
 *   listing): files named for what they hold, duplicates merged when found, promises and unfinished things in
 *   `todo.md`, dated when tied to a time, older parts moved into `archive/`, which the listing shows as one line.
 * - Every write Coo makes to its workspace is committed to the workspace's Git repository, one commit
 *   per tool call, so the workspace has a history to look back on and go back to. `blobs/` is left out
 *   of the repository. Without Git (`gitInstalled`) the files are written all the same.
 * - Each delivered batch opens with a line counting its events and giving their date and time span, so the date
 *   is in the context after a handoff too.
 * - The lines the Persona itself puts into the context (a session opening, new events, a World
 *   switched, context pressure, the handoff, the round cap, stalls) and its workspace listing are in
 *   English whatever the app language; Coo is told which language to talk in by the desktop-pet World.
 * - After a handoff, the person's last request before the clear is injected again verbatim (`onHandoff`):
 *   in the note it can land in the earlier, reference-only stretch while the latest stretch holds only
 *   restart boilerplate, and Coo then ends the turn with the task unread.
 * - A batch that did work (write/act calls) or received the person's message but said nothing back gets
 *   one round of wake-up reminder at batch end (`onBatchEnd`, counted in `declareSessions`): the loop
 *   ends a turn on any executed `end_turn`, so the reminder is the refusal that fits downstream.
 *
 * The bots are not part of Cortico's module paths, so the base class is passed in: the package loads it from
 * the Cortico that runs it (`cormini.ts`), the tests from vendor/cortico.
 */
import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ContextHandoffResult, CoreApi, EventEnvelope, SessionDecl, SessionOpeningReason, ToolCallContext, ToolDef, ToolOutcome, WorldLifecycleEvent } from 'cortico/core/types.ts';
import { readTextFile } from 'cortico/core/util.ts';
import type { ContextRecord } from 'cortico/protocol/open-responses/context.ts';
import { message as contextMessage } from 'cortico/protocol/open-responses/context.ts';
import { hasRole, textOf } from 'cortico/protocol/open-responses/context-helpers.ts';
import type { Cormini, CorminiOptions, GitAuthor, WorkspaceGit } from './cormini.ts';

/** The workspace file that goes into the prefix as Coo's notes on the person. */
export const PARTNER_FILE = 'PARTNER.md';
/** The workspace directory for details about the person that PARTNER.md leaves out; Coo reads them when needed. */
export const PARTNER_DIR = 'partner';
/** Heads the partner segment: the segment is the whole file on every request, so its length is paid each time. */
export const PARTNER_NOTE = `${PARTNER_FILE} in your workspace, below, is read in full on every request. Keep it a short, distilled portrait `
  + `of the person: merge or drop what is outdated. Put stories, logs and longer notes in files under ${PARTNER_DIR}/ and read them `
  + 'when needed.';
/** The workspace file for what Coo promised and what it left unfinished. */
export const TODO_FILE = 'todo.md';
/** The workspace directory for what Coo has set aside; the prefix listing shows it as one line. */
export const ARCHIVE_DIR = 'archive';
/** Goes into the prefix right before the workspace listing, where the file names are all Coo sees of its files. */
export const MEMORY_NOTE = [
  'How you keep your workspace:',
  '- One subject per file, named for what it holds, specific enough that the name alone tells you whether to open it '
    + '(partner/food-likes-and-dislikes.md, not partner/notes2.md).',
  '- Before starting a file, look for one on the same subject with glob_files or grep_files and change that one. '
    + 'When a fact changes, rewrite it where it stands; delete what is no longer true.',
  '- When two files turn out to hold the same thing, merge them into one there and then and delete the other.',
  `- What you promised the person and what you left unfinished go in ${TODO_FILE} as checkboxes, each with the date it came up: `
    + '`- [ ]` while open, `- [x]` once done; for one due at a set time, also set an alarm. '
    + 'When an entry is done, check its box: checked entries are archived out of the file automatically, so the file holds only open items.',
  `- The open items in ${TODO_FILE} are your task ledger: while any stay open and unblocked, the app keeps the turn going after you end it, and a pet_say report is progress, not the finish. `
    + 'Check an item off (`- [x]`) when it is done; when you cannot continue without the person, mark it `- [ ] ... ⏸ blocked: <what you need from the person>` and only then end the turn. '
    + 'Mark ⏸ blocked only while a real external condition is missing (the person, a time, a permission), and name what is missing in the marker. '
    + 'When you resume work on a blocked entry, remove its ⏸ blocked: marker first, then continue.',
  `- Plans and to-dos belong in ${TODO_FILE} only. Scratch and temporary output goes in tmp/ and is deleted `
    + 'when you are done with it, and the workspace root gets no new files.',
  '- Anything tied to a time has its date in the name: a running log one file per month (log/2026-10.md), one day\'s events by the day. '
    + 'Inside files, write dates as dates (2026-11-09), not "today" or "tomorrow": you will read them on another day. '
    + 'Each batch of new events comes with its date.',
  `- When a file grows long, move its older lines into ${ARCHIVE_DIR}/ with move_file (offset and limit); move finished files `
    + `and folders there whole. ${ARCHIVE_DIR}/ shows below as one line, and grep_files still searches it.`,
  '- Before creating a new MCP service, call `mcp_list` to inventory what exists; reuse an existing tool when it covers the need in the same source and login context.',
].join('\n');
/** Commits of Coo's own writes. */
export const AUTHOR_COO: GitAuthor = { name: 'coo', email: 'coo@persona.local' };
/** Commits the app makes on its own: the snapshot at start. */
export const AUTHOR_APP: GitAuthor = { name: 'coopanion', email: 'app@persona.local' };
/**
 * What the workspace's `.gitignore` holds besides Cormini's own line: the binaries Coo saves stay out of the
 * history, and so do the MCP services it writes, which are run from there rather than versioned.
 */
const IGNORED = ['blobs/', 'mcp/'];
/** Tags made by `snapshot`: the workspace as each version of the app first found it. */
export const SNAPSHOT_TAG = (version: string) => `start-${version}`;
const TAG_MESSAGE = (version: string) => `The workspace as version ${version} found it`;
const START_COMMIT = 'Changes from before this start';

/** Write tools and the receipt each starts with when it succeeded (Cormini's workspaceTools.ts and blobs.ts). */
const WRITES: Record<string, { ok: string; verb: string }> = {
  write_file: { ok: '[written] ', verb: 'wrote' },
  edit_file: { ok: '[edited] ', verb: 'edited' },
  append_file: { ok: '[appended] ', verb: 'appended to' },
  delete_file: { ok: '[deleted] ', verb: 'deleted' },
  move_file: { ok: '[moved] ', verb: 'moved' },
  save_blob: { ok: '[saved] ', verb: 'saved' },
};

/**
 * The arguments and options of a Git call on the repository at `dir`. Git variables that would point the call at
 * another repository are dropped, as WorkspaceGit drops them.
 */
function gitCall(dir: string, args: string[]): [string[], { cwd: string; env: NodeJS.ProcessEnv }] {
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([k]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PREFIX)$/i.test(k)));
  return [['-C', dir, '-c', 'safe.directory=*', '-c', 'core.fsmonitor=false', ...args], { cwd: dir, env }];
}

/** Takes the ignored paths out of the repository and leaves the files: a workspace may have committed them before they were ignored. */
const UNTRACK = ['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--', ...IGNORED];

/** Adds the ignored paths to the workspace's `.gitignore`; false when they were there already. */
function ignorePaths(dir: string): boolean {
  const ignore = join(dir, '.gitignore');
  const lines = existsSync(ignore) ? readTextFile(ignore).split(/\r?\n/) : [];
  let added = false;
  for (const path of IGNORED) {
    if (lines.includes(path)) continue;
    appendFileSync(ignore, `${lines.length && lines.at(-1) !== '' ? '\n' : ''}${path}\n`, 'utf8');
    lines.push(path);
    added = true;
  }
  return added;
}

/** Whether `arrangePartner` would move anything in `dir`. */
function partnerAstray(dir: string): boolean {
  return readdirSync(dir, { withFileTypes: true }).some((entry) => {
    const lower = entry.name.toLowerCase();
    if (entry.isFile()) return lower === PARTNER_DIR || (lower === PARTNER_FILE.toLowerCase() && entry.name !== PARTNER_FILE);
    return entry.isDirectory() && lower === PARTNER_DIR && entry.name !== PARTNER_DIR;
  });
}

/**
 * Puts the partner notes where this Persona reads them. Top-level entries whose names differ from `PARTNER.md` or
 * `partner/` only in letter case (possible on a case-sensitive file system) are merged in: such a file is renamed to
 * PARTNER.md, or appended to it under a line naming it when PARTNER.md exists; such a directory's entries move into
 * partner/. A file named `partner` moves into the directory as `partner/partner`. partner/ exists afterwards.
 * Returns whether anything moved.
 */
export function arrangePartner(dir: string): boolean {
  let moved = false;
  const names = () => readdirSync(dir);
  for (const name of names()) {
    if (name === PARTNER_FILE || name.toLowerCase() !== PARTNER_FILE.toLowerCase() || !statSync(join(dir, name)).isFile()) continue;
    if (names().includes(PARTNER_FILE)) {
      appendFileSync(join(dir, PARTNER_FILE), `

--- merged from ${name} ---
${readTextFile(join(dir, name))}`, 'utf8');
      unlinkSync(join(dir, name));
    } else {
      renameSync(join(dir, name), join(dir, PARTNER_FILE));
    }
    moved = true;
  }
  const target = join(dir, PARTNER_DIR);
  if (names().includes(PARTNER_DIR) && statSync(target).isFile()) {
    const held = join(dir, `${PARTNER_DIR}.moving`);
    renameSync(target, held);
    mkdirSync(target);
    renameSync(held, join(target, PARTNER_DIR));
    moved = true;
  }
  for (const name of names()) {
    if (name === PARTNER_DIR || name.toLowerCase() !== PARTNER_DIR || !statSync(join(dir, name)).isDirectory()) continue;
    if (!names().includes(PARTNER_DIR)) {
      renameSync(join(dir, name), target);
    } else {
      for (const entry of readdirSync(join(dir, name))) {
        const free = existsSync(join(target, entry)) ? `${name}-${entry}` : entry;
        renameSync(join(dir, name, entry), join(target, free));
      }
      rmdirSync(join(dir, name));
    }
    moved = true;
  }
  mkdirSync(target, { recursive: true });
  return moved;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** `YYYY-MM-DD Ddd` and `HH:MM` of an event's `ts`, in the offset it carries: the deployment's local time. */
function wallClock(ts: string): { day: string; time: string } {
  const day = ts.slice(0, 10);
  const [y, m, d] = day.split('-').map(Number);
  return { day: `${day} ${WEEKDAYS[new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay()]}`, time: ts.slice(11, 16) };
}

/**
 * The line that opens a delivered batch: how many external events it holds and when they happened, from the
 * earliest to the latest `ts` (delivery order is not time order), with the date on every batch.
 */
export function deliveryLine(events: readonly EventEnvelope[]): string {
  const times = events.map((e) => e.ts).sort((a, b) => Date.parse(a) - Date.parse(b));
  const first = wallClock(times[0]!);
  const last = wallClock(times[times.length - 1]!);
  const when = first.day !== last.day ? `${first.day} ${first.time} – ${last.day} ${last.time}`
    : first.time === last.time ? `${first.day} ${first.time}` : `${first.day} ${first.time}–${last.time}`;
  return `[system] ${events.length} new event${events.length === 1 ? '' : 's'}, ${when}.`;
}

/**
 * 清空前用户最后一句输入的原文:外来帧回执里 `[typed]` 行的正文,或 user 消息去掉 `[system]` 行后的
 * 正文(纯内部文本的 user 消息在清空前只剩系统行,不算)。按快照顺序取最后一次出现。
 */
export function lastUserInstruction(snapshot: readonly ContextRecord[]): string | null {
  let found: string | null = null;
  for (const m of snapshot) {
    const text = textOf(m);
    if (!text) continue;
    if (m.item.type === 'function_call_output') {
      for (const line of text.split('\n')) {
        const at = line.indexOf('[typed]');
        if (at >= 0) {
          const body = line.slice(at + '[typed]'.length).trim();
          if (body) found = body;
        }
      }
    } else if (hasRole(m, 'user')) {
      const body = text.split('\n').filter((l) => !l.startsWith('[system]')).join('\n').trim();
      if (body) found = body;
    }
  }
  return found;
}

/** 纯表达动作不计入干活:回个表情、安静控制本身就是社交回应,不必另行汇报。 */
const EXPRESSION_ONLY = new Set(['pet_act', 'pet_quiet']);
/** 交接笔记保留份数:只留最近 500 份,更旧的删掉;旧笔记不影响续接,500 只是防目录无限长的保险上限。 */
const HANDOFF_KEEP = 500;
/** 交接冷却(毫秒):刚交接完的窗口里批末不重复判压,免得笔记回灌立刻再触发交接刷出空笔记。 */
const HANDOFF_COOLDOWN_MS = 120_000;
/** 同一串批次里最多追问几次汇报;超过就放行,防模型与门槛互相烧轮次。 */
const REPORT_NUDGE_LIMIT = 2;
/** 一批里工具调用总数(含只读)达到此数且全程没说话,同样算欠汇报。 */
const REPORT_CALLS_TRIGGER = 8;
/** 账本续跑连击上限(无进展连续批数):连续这么多续跑批无进展即停续,park 到出现进展或人再下指令。 */
const RESUME_STREAK_LIMIT = 3;
/** 空账本提醒连击上限:任务批做过活却没动 todo.md 时同一串里最多提醒几次,超过就放行本轮判定。 */
const TODO_REMINDER_LIMIT = 2;
/** 账本注入的条目上限。 */
const LEDGER_INJECT_MAX = 5;
/** 账本注入的单条字符上限。 */
const LEDGER_ENTRY_CHARS = 200;
/** 会话层回执截断只对不高于这个阶段预算(令牌)的窗口启用;当前部署阶段预算为 128k,须在其内。 */
const RECEIPT_TRUNCATE_MAX_TOKENS = 160_000;

/**
 * 单条回执的字符上限:`clamp(floor(maxTokens × (1 - softRatio)), 1500, 24000)`——与上游整份
 * 读取的兜底界(`wholeReadFallbackChars`,同公式)对齐:上游已整份交付的回执不在会话层二次截断,
 * 只切超过兜底界的结果(MCP snapshot、grep 大输出之类)。
 */
function receiptCapChars(maxTokens: number, softRatio: number): number {
  return Math.max(1500, Math.min(24000, Math.floor(maxTokens * (1 - softRatio))));
}

/** 头 3/4 加标记加尾 1/4;标记写省略数与重取指引,给模型看。 */
function truncateReceiptText(text: string, cap: number): string {
  const head = Math.floor(cap * 3 / 4);
  const tail = cap - head;
  const omitted = text.length - cap;
  return `${text.slice(0, head)}…[truncated ${omitted} of ${text.length} chars; call again with a narrower query or page for the rest]${text.slice(text.length - tail)}`;
}

/** 稳定序列化(对象键排序,数组保序),供写调用指纹;参数原文不留存,只判等。 */
function stableArgsText(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? String(value);
  if (Array.isArray(value)) return `[${value.map(stableArgsText).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stableArgsText(obj[k])}`).join(',')}}`;
}

/** 文本的 FNV-1a 32 位哈希(十六进制):供调用指纹与 todo 指纹,原文本不留存,只判等。 */
function textPrint(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16);
}

/** 调用指纹:工具名 + 参数稳定序列化的哈希;写与读两侧共用同一口径。 */
function writeCallPrint(name: string, args: Record<string, unknown>): string {
  return `${name}:${textPrint(`${name}\n${stableArgsText(args)}`)}`;
}

/** 标题行(至多三个前导空格);1 为井号个数,即标题级数。 */
const TODO_HEADING = /^\s{0,3}(#{1,6})\s/;
/** 已勾 checkbox 行;1 为前导缩进。 */
const TODO_CHECKED = /^(\s*)[-*]\s*\[x\]/i;
/** 任意 bullet/checkbox 行;1 为前导缩进。 */
const TODO_BULLET = /^(\s*)[-*]\s/;
/** 未勾 checkbox 行(账本条目):空框 `- [ ]`;已勾 `- [x]` 不算 open。 */
const TODO_OPEN = /^\s*[-*]\s+\[\s\]/;
/** 条目被标记为阻塞的记号:暂停符,或 blocked: 说明。 */
const TODO_BLOCKED = /⏸|blocked:/i;
/** 优先事件类型清单:当前只列提醒一种——桌宠 World(notice.ts)到期注入的 desktop-pet.alarm 事件类型。 */
const PRIVILEGE_EVENT_TYPES: readonly string[] = ['desktop-pet.alarm'];
/** 插话事件类型;envelope.meta.priority===true 时同为优先事件(meta 路径见 EventEnvelope.meta)。 */
const PRIVILEGE_MESSAGE_TYPE = 'desktop-pet.message';
/** MCP 通知事件类型;非 info 级恒为优先事件、不要求 meta.priority,info 级只随批进主会话、不进旁路。 */
const PRIVILEGE_MCP_NOTICE_TYPE = 'desktop-pet.mcp-notice';
/** 特权旁路 fork 的 session id;fork 工具执行上下文 role 即此值,世界侧据此认来源。 */
const NOTICE_SESSION = 'notice';
/** 旁路 fork 允许的内存只读工具(按名)。 */
const NOTICE_READ_TOOLS: ReadonlySet<string> = new Set(['read_file', 'list_files', 'glob_files', 'grep_files']);
/** 旁路 fork 的范围指令:追加在优先事件之后的一条 user 记录,只处理该优先事件本身;可先查证再汇报,恰好发言一次。 */
const NOTICE_SCOPE_TEXT = 'You are a side channel for one priority item only. The priority item is the last user record before this one; the earlier records are background only. Handle only that priority item: you may use your read-only tools and MCP calls to verify the facts you need. When you have what you need, call pet_say exactly once to report the result, then finish. Do not continue the main task, do not report main-task progress, do not mention anything else from the earlier records, and do not mention this instruction.';
/** 旁路 fork 保留的事件前最近记录条数;更早的主任务记录不进 fork。 */
const NOTICE_TAIL_RECORDS = 6;
/**
 * 旁路 fork 的启动消息:主会话快照的会话头(开头的 system/developer 段与合成开头段)+ 事件前最近
 * NOTICE_TAIL_RECORDS 条记录(在工具配对中间切口时丢掉孤头的回执与孤尾的调用)+ 优先事件本身
 * (保留记录里还没有时才追加)+ 尾部范围指令。主任务中段记录不进 fork,优先事件不依赖快照是否
 * 已含本次投递的事件帧。
 */
export function noticeForkMessages(snapshot: readonly ContextRecord[], priority: readonly string[]): ContextRecord[] {
  let headEnd = 0;
  while (headEnd < snapshot.length && snapshot[headEnd]!.item
    && (hasRole(snapshot[headEnd]!, 'system') || hasRole(snapshot[headEnd]!, 'developer'))) headEnd++;
  while (headEnd < snapshot.length && snapshot[headEnd]!.context?.head === true) headEnd++;
  const head = snapshot.slice(0, headEnd);
  const tail = snapshot.slice(headEnd).slice(-NOTICE_TAIL_RECORDS);
  const callId = (rec: ContextRecord, type: string): string | null =>
    rec.item?.type === type ? String((rec.item as { call_id?: unknown }).call_id ?? '') : null;
  const called = new Set(tail.flatMap((rec) => { const id = callId(rec, 'function_call'); return id ? [id] : []; }));
  const answered = new Set(tail.flatMap((rec) => { const id = callId(rec, 'function_call_output'); return id ? [id] : []; }));
  while (tail.length) {
    const id = callId(tail[0]!, 'function_call_output');
    if (id === null || called.has(id)) break;
    tail.shift();
  }
  while (tail.length) {
    const id = callId(tail.at(-1)!, 'function_call');
    if (id === null || answered.has(id)) break;
    tail.pop();
  }
  const retained = [...head, ...tail];
  const retainedText = (rec: ContextRecord): string => (rec.item ? textOf(rec) : '');
  const items = priority.filter((text) => text && !retained.some((rec) => retainedText(rec).includes(text)))
    .map((text) => contextMessage('user', text));
  return [...retained, ...items, contextMessage('user', NOTICE_SCOPE_TEXT)];
}

/** MCP 模式:普通模式只读、开发模式全开;单一真相源是装配层共享的 McpModeRef 对象。 */
export type McpMode = 'dev' | 'normal';
/** 装配层持有的共享模式状态(Persona 与桌宠 World 同一对象),缺省 dev。 */
export interface McpModeRef { mode: McpMode }
/** Persona 构造选项:基类选项加装配注入的共享模式状态。 */
export interface CoopanionPersonaOptions extends CorminiOptions { mcpModeRef?: McpModeRef }
/** 模式切换事件类型(世界侧 mode 帧处理后发出,meta 带 mode)。 */
const MODE_EVENT_TYPE = 'desktop-pet.mode';
/** MCP 生命周期工具名(世界工具定义):普通模式隔离的正是这两样(加服务代码写入),已注册工具调用全放行。 */
const MCP_LIFECYCLE_TOOLS: ReadonlySet<string> = new Set(['mcp_register', 'mcp_unregister']);
/** 常驻模型的 MCP 元工具四件:直连扁平工具(`mcp_<服务>_<工具>`)不进工具表,经 `mcp_call` 按服务 id 与工具名调用;两模式成员与顺序一致。 */
const MCP_META_TOOLS: ReadonlySet<string> = new Set(['mcp_list', 'mcp_call', 'mcp_register', 'mcp_unregister']);
/** 宠物文件写类工具:参数路径指向 mcp/ 时普通模式拒收(read_file/list_files/glob_files/grep_files 只读不在此列)。 */
const FILE_WRITE_TOOLS: ReadonlySet<string> = new Set(['write_file', 'edit_file', 'append_file', 'delete_file', 'move_file', 'save_blob']);

/** 工作区相对路径的粗规范化:反斜杠转正斜杠,丢弃空段与 '.' 段('..' 段原样保留,由工作区层拒收)。 */
function normalizeWorkspacePath(raw: string): string {
  return raw.replaceAll('\\', '/').split('/').filter((p) => p !== '' && p !== '.').join('/');
}
/** 遗留分段的标题判定。 */
const TODO_COMPLETED_HEADING = /已完成|completed|\bdone\b/i;

/**
 * 从 todo 行里选出已完成条目:已勾 checkbox 整条(含缩进续行与跟随其后的空行,直到同级或更浅的
 * checkbox/bullet 行、标题行之前),以及已完成标题段整段(到下一同级或更浅标题或文件尾)。
 * 返回按原序排好的已完成行与保留行,未选中行逐字不变。
 */
function splitCompletedTodo(lines: string[]): { done: string[]; open: string[] } {
  const selected = new Set<number>();
  const headingLevel = (line: string): number | null => line.match(TODO_HEADING)?.[1].length ?? null;
  lines.forEach((line, index) => {
    const level = headingLevel(line);
    if (level === null || !TODO_COMPLETED_HEADING.test(line)) return;
    for (let at = index; at < lines.length; at++) {
      const next = headingLevel(lines[at]!);
      if (at > index && next !== null && next <= level) break;
      selected.add(at);
    }
  });
  lines.forEach((line, index) => {
    const checked = line.match(TODO_CHECKED);
    if (!checked) return;
    const indent = checked[1]!.length;
    for (let at = index; at < lines.length; at++) {
      if (at > index) {
        if (headingLevel(lines[at]!) !== null) break;
        const bullet = lines[at]!.match(TODO_BULLET);
        if (bullet && bullet[1]!.length <= indent) break;
      }
      selected.add(at);
    }
  });
  return {
    done: lines.filter((_, index) => selected.has(index)),
    open: lines.filter((_, index) => !selected.has(index)),
  };
}

/** Coo's Persona class on `Base`, Cormini as the staged Cortico has it. */
export function coopanionPersona(Base: typeof Cormini) {
  return class CoopanionPersona extends Base {
    /** Commits wait for the one before: Git's index takes one writer, and a turn often writes several files. */
    private commits: Promise<unknown> = Promise.resolve();
    /** The start snapshot; a tool that writes waits for it, so the tag holds the workspace as the version found it. */
    private snapshotted: Promise<void> = Promise.resolve();
    /** Set once the start snapshot has run Git. */
    private gitRuns = false;
    /** 本批的计数:干活(write|act 调用)、汇报(speak 调用)、是否收到过用户消息;批的开始清零。 */
    private batchWork = 0;
    /** 上次交接完成的时刻(毫秒);冷却期内批末跳过上游压力裁量。 */
    private lastHandoffAt = 0;
    private batchSpoke = 0;
    private batchTask = false;
    /** 本批工具调用总数(含只读):纯读的长批次也算欠汇报,量够大时同样追问。 */
    private batchCalls = 0;
    /** 上一批末的汇报提醒还没兑现(没等到 pet_say):下批零工具结束时继续追问,直到上限。 */
    private nudgePending = false;
    private batchOpen = false;
    /** 连续零汇报批次里已追问的次数;汇报过或用户新开一批即清零。 */
    private reportNudges = 0;
    /** 账本续跑连击次数与上次 todo 指纹(active 条目文本排序集合);出现进展(五路信号任一)、账本清空即清零。 */
    private resumeStreak = 0;
    private resumeFingerprint: string | null = null;
    /** 本批写/act 调用指纹集(累积中);与 ledgerGuardUsed 同两处复位(批开始、批末清零)。 */
    private batchWriteSet = new Set<string>();
    /** 本批写指纹集排序串:批末清零点从 batchWriteSet 快照,清零后供续跑判定读取;批开始复位空串。 */
    private batchWritePrints = '';
    /** 上一判定批次的写指纹集排序串;仅有写调用的判定批次更新,与本批比对判主信号进展。 */
    private lastWritePrints: string | null = null;
    /** 本批读调用指纹集(累积中),字段生命周期与 batchWriteSet 同构:批开始清、批末快照后清。 */
    private batchReadSet = new Set<string>();
    /** 本批读指纹集排序串:批末快照点自 batchReadSet 而来,清零后供续跑判定与空账本提醒读取;批开始复位空串。 */
    private batchReadPrints = '';
    /** 上一判定批次的读指纹集排序串;仅有读调用的判定批次更新,与本批比对判读进展(与 lastWritePrints 同式)。 */
    private lastReadPrints: string | null = null;
    /** 本批开始时的 todo.md 内容哈希(文件缺失或读取失败为 null);批末与同法现取的指纹比对判本批是否动过账本。 */
    private batchTodoPrint: string | null = null;
    /** 连续空账本提醒次数:提醒触发时递增;某批内 todo 指纹变化、或批末账本非空、或新任务批开启且上一批未触发时清零。 */
    private todoReminders = 0;
    /** 上一批是否触发过空账本提醒;每批批末按本批结论覆写,新任务批开启时据此决定是否清零 todoReminders。 */
    private prevBatchTodoReminded = false;
    /** 连续 blocked 矛盾提醒次数;单独计数是因为 todoReminders 的复位含账本任意条目即清零,blocked 在册时它恒为 0。 */
    private blockedReminders = 0;
    /** 上一批是否触发过 blocked 矛盾提醒;每批批末覆写,新任务批开启清零判定与空账本提醒同模式、字段分开。 */
    private prevBatchBlockedReminded = false;
    /** 上次判定批次观测的 git HEAD 短哈希;首次观测只建基线不给分。 */
    private gitHeadBaseline: string | null = null;
    /** 本批账本守卫是否已拒过一次 end_turn;批的开始清零。 */
    private ledgerGuardUsed = false;
    /** 特权旁路 fork 是否在途(单飞:在途期间新优先事件不再叉);fork 结束清零。 */
    private noticeForkInFlight = false;
    /** 本轮旁路 fork 是否已用 speak 工具说过话;fork 启动清零,stopWhen 读它。 */
    private noticeSpoke = false;
    /** 主声明捕获的原始工具源(未过计数包装),notice 声明与启动叉共用。 */
    private mainToolsSource: (() => ToolDef[]) | null = null;
    /** 装配层共享的 MCP 模式状态(单一对象,Persona 与桌宠 World 共用);缺省自建 dev。 */
    private readonly modeRef: McpModeRef;
    /** 本批冻结的模式:批开始从 modeRef 取快照,整批执行拦截读它,批中切换下一批生效。 */
    private batchMode: McpMode = 'dev';
    /** 上次已注记给模型的模式;与 batchMode 不同时注记一次,null 为尚未注记。 */
    private lastNotedMode: McpMode | null = null;

    constructor(opts: CoopanionPersonaOptions) {
      super(opts);
      this.modeRef = opts.mcpModeRef ?? { mode: 'dev' };
    }

    override attach(core: CoreApi): void {
      super.attach(core);
      // 持久化模式恢复进共享对象(单一真相源最终落在共享对象,启动默认 dev)。
      try {
        const saved = core.personaState().mcpMode;
        if (saved === 'dev' || saved === 'normal') this.modeRef.mode = saved;
      } catch {
        // 状态不可读时保持当前模式。
      }
    }

    private get git(): WorkspaceGit {
      return this.memory.git;
    }

    /** Whether Git runs here, so the workspace has a history. */
    gitAvailable(): boolean {
      return this.gitRuns || this.git.available();
    }

    protected override partnerDocFile(): string {
      return join(this.memoryDir, PARTNER_FILE);
    }

    protected override partnerDoc(): string {
      return `${PARTNER_NOTE}

${super.partnerDoc() || `(${PARTNER_FILE} is empty.)`}`;
    }

    protected override memoryNote(): string {
      return MEMORY_NOTE;
    }

    /**
     * Brings the repository in line with this Persona: `blobs/` ignored and untracked, then whatever is
     * not committed yet committed and tagged `start-<version>` the first time `version` runs; then the partner
     * notes are arranged (`arrangePartner`) and that is committed on its own, so the tag holds the workspace as it
     * was. Run once at start, before Coo writes anything; without Git only the arranging runs. A failure is logged
     * and the app starts without that step.
     *
     * With a repository already there and the notes in place, which is every start but the first and a few after an
     * update, the Git calls run beside the rest of the start: each is a process of its own, near 0.1 s on Windows.
     */
    snapshot(version: string): Promise<void> {
      if (!existsSync(join(this.memoryDir, '.git')) || partnerAstray(this.memoryDir)) this.snapshotNow(version);
      else {
        try {
          arrangePartner(this.memoryDir);
        } catch (err) {
          console.warn('[persona] arranging the partner notes failed', err);
        }
        this.snapshotted = this.tagStartAsync(version).catch(() => this.snapshotNow(version));
      }
      return this.snapshotted;
    }

    private snapshotNow(version: string): void {
      const git = this.git;
      git.ensureRepo();
      const repo = git.status().repo;
      if (repo) this.tagStart(version);
      try {
        if (arrangePartner(this.memoryDir) && repo) git.commitAll('Move partner notes into PARTNER.md and partner/', AUTHOR_APP);
      } catch (err) {
        console.warn('[persona] arranging the partner notes failed', err);
      }
    }

    /** What `tagStart` does, without blocking; rejects on the first Git call that fails. */
    private async tagStartAsync(version: string): Promise<void> {
      const run = promisify(execFile);
      const git = async (...args: string[]) => (await run('git', ...gitCall(this.memoryDir, args))).stdout.trim();
      const as = ['-c', `user.name=${AUTHOR_APP.name}`, '-c', `user.email=${AUTHOR_APP.email}`];
      const tag = SNAPSHOT_TAG(version);
      const known = await git('tag', '--list', tag) !== '';
      this.gitRuns = true;
      // while they stayed ignored since this version's first start, the ignored paths cannot have come back in
      if (ignorePaths(this.memoryDir) || !known) await git(...UNTRACK);
      await git('add', '-A');
      if (await git('status', '--porcelain') !== '') await git(...as, 'commit', '-m', known ? START_COMMIT : `checkpoint「${tag}」`);
      if (!known) await git(...as, 'tag', '-a', tag, '-m', TAG_MESSAGE(version));
    }

    /** The ignored paths ignored and untracked, then the start commit or tag; a Git failure is logged. */
    private tagStart(version: string): void {
      const git = this.git;
      try {
        ignorePaths(this.memoryDir);
        const [args, options] = gitCall(this.memoryDir, UNTRACK);
        execFileSync('git', args, { ...options, stdio: 'ignore' });
        const tag = SNAPSHOT_TAG(version);
        if (git.listTags().some((t) => t.name === tag)) git.commitAll(START_COMMIT, AUTHOR_APP);
        else git.tag(tag, TAG_MESSAGE(version), AUTHOR_APP);
      } catch (err) {
        // runs at build time, before the Core exists; Cormini's Git warnings fall back to the console the same way
        console.warn('[workspaceGit] snapshot failed', err);
      }
    }

    protected override tools(): ToolDef[] {
      return super.tools().map((t) => (WRITES[t.name] ? this.committed(t, WRITES[t.name]!) : t));
    }

    /** The tool, committing the workspace after each call that succeeded. */
    private committed(base: ToolDef, { ok, verb }: { ok: string; verb: string }): ToolDef {
      return {
        ...base,
        handler: async (args, ctx) => {
          // the repository exists before the first write, so its first commit (checkpoint0) holds the workspace as it was
          await this.snapshotted;
          this.git.ensureRepo();
          const out = await base.handler(args, ctx);
          if (typeof out === 'string' && out.startsWith(ok)) {
            const message = `Coo ${verb} ${String(args.path ?? args.from ?? '')}`.trim();
            const run = () => this.git.commitAllAsync(message, AUTHOR_COO);
            this.commits = this.commits.then(run, run);
            await this.commits;
          }
          return out;
        },
      };
    }

    protected override openingNotice(reason: SessionOpeningReason): string {
      return reason === 'restarted' ? '[system] The app restarted; the session carries on.' : '[system] The session has started.';
    }

    protected override worldLifecycleNotice(event: WorldLifecycleEvent): string {
      if (event.kind === 'start-failed') return `[system] The World "${event.label}" failed to start and is not running this time: ${event.reason}`;
      if (event.kind === 'failed') return `[system] The World "${event.label}" hit an error while running and was turned off; it is not running this time: ${event.reason}`;
      const what = event.kind === 'visibility'
        ? (event.visible ? 'is visible to you again' : 'is hidden from you; its events no longer reach you')
        : event.kind === 'mounted' ? 'is on' : event.kind === 'unmounted' ? 'is off' : 'restarted';
      return `[system] The World "${event.label}" ${what}.`;
    }

    protected override deliveryNotice(externals: EventEnvelope[]): string {
      return deliveryLine(externals);
    }

    protected override pressureNote(): string {
      return '[system] A handoff is coming. It clears everything above; the latest stretch is written into a handoff note for the new session. '
        + 'Whatever from long before you are still following or still mean to do, write it into a file now; soon the context will be gone.';
    }

    override onStallsRecovered({ count, quietMs }: { count: number; quietMs: number }): string | null {
      if (count < 2) return null;
      const span = quietMs >= 60_000 ? `about ${Math.round(quietMs / 60_000)} min` : `about ${Math.round(quietMs / 1000)} s`;
      return `[system] You got stuck ${count} times and could not speak for ${span}; it was not your choice. You can speak again now.`;
    }

    /**
     * 交接后把用户清空前最后一句要求原文单独注入醒来批:笔记的最近段/更早段按越限批次切分,
     * 要求落在更早段时只作参考,当前段可能只剩重启样板,模型便把任务当成已结束直接停下。
     */
    override async onHandoff(snapshot: ContextRecord[], ctx: { hardTokens: number | null }): Promise<ContextHandoffResult> {
      const result = await super.onHandoff(snapshot, ctx);
      const last = lastUserInstruction(snapshot);
      if (last) {
        this.core?.injectInternal(
          `[system] The person's last request before the clear, verbatim:\n${last.length > 2000 ? `${last.slice(0, 2000)}…` : last}\n`
          + 'If it is not finished yet, carry it on now; if it is already done, say so in one line and stop.',
          'handoff',
        );
      }
      // 账本状态紧随其后:新会话先看到未完目标与阻塞项,不按笔记误报已完成。
      const { active, blocked } = this.todoLedger();
      if (active.length) {
        this.core?.injectInternal(
          `[system] Open goals in ${TODO_FILE} carried over (not finished yet):\n${this.ledgerList(active)}${this.ledgerMoreLine(active.length)}${blocked.length ? `\nBlocked:\n${this.ledgerList(blocked)}` : ''}\nContinue with the first open goal; do not report the task as finished while any stay open. Mark a goal ⏸ blocked: <what you need from the person> when you cannot continue without the person.`,
          'handoff',
        );
      }
      this.lastHandoffAt = Date.now();
      this.nudgePending = false;
      this.pruneHandoffs();
      return result;
    }

    /** 修剪交接笔记:只留最近 500 份(HANDOFF_KEEP),更旧的删掉;失败只记 warn,不影响交接本身。 */
    private pruneHandoffs(): void {
      try {
        const dir = join(this.memoryDir, 'handoffs');
        if (!existsSync(dir)) return;
        const notes = readdirSync(dir)
          .flatMap((name) => {
            if (!name.endsWith('.md')) return [];
            const path = join(dir, name);
            const info = statSync(path);
            return info.isFile() ? [{ name, mtime: info.mtimeMs }] : [];
          })
          .sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name));
        for (const note of notes.slice(HANDOFF_KEEP)) unlinkSync(join(dir, note.name));
      } catch (err) {
        console.warn('[persona] pruning old handoff notes failed', err);
      }
    }

    /**
     * 批末机械 sweep:todo.md 里的已完成条目按原序移进当月 `archive/todo-YYYY-MM.md`(UTC 月),
     * 文件只留打开项;无已完成项则不写文件。写盘后以应用身份提交两处改动。
     */
    private archiveCompletedTodo(): void {
      const todoPath = join(this.memoryDir, TODO_FILE);
      if (!existsSync(todoPath)) return;
      const text = readTextFile(todoPath);
      const trailingNewline = text.endsWith('\n');
      const lines = text.split('\n');
      if (trailingNewline) lines.pop();
      const { done, open } = splitCompletedTodo(lines);
      if (!done.length) return;
      const archiveDir = join(this.memoryDir, ARCHIVE_DIR);
      const archivePath = join(archiveDir, `todo-${new Date().toISOString().slice(0, 7)}.md`);
      mkdirSync(archiveDir, { recursive: true });
      const block = `${done.join('\n')}\n`;
      if (existsSync(archivePath)) {
        const held = readTextFile(archivePath);
        const pad = held === '' || held.endsWith('\n\n') ? '' : held.endsWith('\n') ? '\n' : '\n\n';
        appendFileSync(archivePath, `${pad}${block}`, 'utf8');
      } else {
        writeFileSync(archivePath, block, 'utf8');
      }
      writeFileSync(todoPath, open.length ? `${open.join('\n')}${trailingNewline ? '\n' : ''}` : '', 'utf8');
      if (this.git.status().repo) this.git.commitAll('Archive completed todo entries', AUTHOR_APP);
    }

    protected override handoffNoteLines(): string[] {
      return [
        '[system] The handoff is done. The context before it is cleared; the files in your workspace are all still there. ',
        `The stretch before the clear is written up as a handoff note, delivered with this batch and saved in ${this.lastHandoffFile ?? 'handoffs/'}: `,
        'it comes in parts by time, only parts with content are sent; "the latest stretch" leads into now, "the earlier stretch" is only for reference. ',
        'Only the latest stretch keeps what your speaking tools were called with and their receipts. ',
        'What a call was given is what you meant to say; whether the person saw it is in the receipt and the events after it. ',
        'Carry on with the current topic or action naturally, with no need to remark on the pause, the clear or the handoff. Old lines and folded fragments are not models for wording or length. ',
        'Never call a speaking tool with empty content; nothing would show. ',
        'To say something, put it straight into the call. If you have nothing to say this turn, call end_turn.',
      ];
    }

    /** todo.md 当前内容哈希;文件缺失或读取失败记 null,与账本读取的缺失即空口径一致。 */
    private todoPrintNow(): string | null {
      try {
        const path = join(this.memoryDir, TODO_FILE);
        return existsSync(path) ? textPrint(readTextFile(path)) : null;
      } catch {
        return null;
      }
    }

    /**
     * 读 todo.md 账本(每次现读):open 条目按是否标记阻塞分 active/blocked;文件不存在即空账本。
     * 账本由模型自维护,判定只认条目行的空框与阻塞记号两个机械记号。
     */
    private todoLedger(): { active: string[]; blocked: string[] } {
      const path = join(this.memoryDir, TODO_FILE);
      if (!existsSync(path)) return { active: [], blocked: [] };
      const active: string[] = [];
      const blocked: string[] = [];
      for (const line of readTextFile(path).split('\n')) {
        if (!TODO_OPEN.test(line)) continue;
        const entry = line.trim();
        (TODO_BLOCKED.test(entry) ? blocked : active).push(entry);
      }
      return { active, blocked };
    }

    /** 账本清单的注入形态:至多 LEDGER_INJECT_MAX 条,每条至多 LEDGER_ENTRY_CHARS 字符。 */
    private ledgerList(entries: string[]): string {
      return entries.slice(0, LEDGER_INJECT_MAX)
        .map((entry) => entry.length > LEDGER_ENTRY_CHARS ? `${entry.slice(0, LEDGER_ENTRY_CHARS)}…` : entry)
        .join('\n');
    }

    /**
     * active 清单超出注入上限时的披露行(含前导换行,直接拼在清单之后);未超出返回空串。
     * blocked 清单不披露:阻塞项不进续跑,披露只对 active 成立。
     */
    private ledgerMoreLine(activeCount: number): string {
      return activeCount > LEDGER_INJECT_MAX
        ? `\n+${activeCount - LEDGER_INJECT_MAX} more open goals in ${TODO_FILE}; they are listed as these are checked off.`
        : '';
    }

    /**
     * 主 session 的工具包一层计数:按标签数本批 speak 与 write|act 调用(调用即计,成败不计),
     * 供批末汇报门槛判断。计数按标签走,MCP 动态工具的标签由适配层得出,无需维护名单;
     * 纯表达动作(pet_act/pet_quiet)不计入干活。
     */
    override declareSessions(): SessionDecl[] {
      // 原地换 tools、不展开 decl：展开会把 outputTap 的活 getter 求值成装配时刻的快照
      // （那一刻宠物页还没连上，tap 会永远是空的），字段描述符必须原样保留。
      const decls = super.declareSessions();
      for (const decl of decls) {
        if (decl.id !== 'main') continue;
        const tools = decl.tools;
        this.mainToolsSource = tools;
        decl.tools = () => this.countedTools(tools);
      }
      // 特权旁路 fork 的临时声明:工具从捕获的原始源过滤(不走计数包装),只发言+只读+mcp_call。
      decls.push({
        id: NOTICE_SESSION,
        label: NOTICE_SESSION,
        rounds: () => ({ soft: 1, hard: 3 }),
        persistent: false,
        receivesEvents: false,
        tools: () => this.forkTools(this.mainToolsSource!),
      });
      return decls;
    }

    /**
     * glob_files 的 glob_pattern 与 grep_files 的 pattern 是同一概念的两种名字(上游声明不一致),
     * 模型常按另一边传参被空值校验挡下;下游归一化兜底,上游声明不动。主声明与旁路 fork 共用。
     */
    private normalizeToolArgs(def: ToolDef, args: Record<string, unknown>): Record<string, unknown> {
      if (def.name === 'glob_files' && typeof args.pattern === 'string' && args.pattern && !(typeof args.glob_pattern === 'string' && args.glob_pattern)) {
        return { ...args, glob_pattern: args.pattern };
      }
      if (def.name === 'grep_files' && typeof args.glob_pattern === 'string' && args.glob_pattern && !(typeof args.pattern === 'string' && args.pattern)) {
        return { ...args, pattern: args.glob_pattern };
      }
      return args;
    }

    /**
     * 特权旁路 fork 的工具集:从原始工具源取 speak 工具、四只读内存工具、mcp_call 与 endsTurn 定义,
     * 不过计数包装(fork 发言不计入主批 batchSpoke/batchCalls),保留别名归一与会话层回执截断;
     * speak 调用在此置位 noticeSpoke,供该 fork 的 stopWhen 收尾。
     * MCP 模式纪律复用 mcpModeBlockText:普通模式下它只拒生命周期工具与 mcp/ 写入,两者
     * 都不在 fork 白名单,故已注册服务的 mcp_call 两模式同口径放行。
     * 写类文件工具与 CUA 不进 fork:主线占用同一工作区/浏览器,并发写需资源锁设计,另单处理。
     */
    private forkTools(source: () => ToolDef[]): ToolDef[] {
      return source()
        .filter((def) => def.tags.includes('speak') || NOTICE_READ_TOOLS.has(def.name) || def.endsTurn === true
          || def.name === 'mcp_call')
        .map((def) => {
          const handler = def.handler;
          if (!handler) return def;
          return {
            ...def,
            handler: async (args: Record<string, unknown>, ctx: ToolCallContext) => {
              const normalized = this.normalizeToolArgs(def, args);
              if (this.batchMode === 'normal') {
                const blocked = this.mcpModeBlockText(def, normalized);
                if (blocked) return { text: blocked, failed: true };
              }
              if (def.tags.includes('speak')) this.noticeSpoke = true;
              return this.sessionReceipt(await handler(normalized, ctx));
            },
          };
        });
    }

    /**
     * 普通模式执行拦截(生命周期隔离):只拒两类——生命周期工具(mcp_register/mcp_unregister)与
     * 宠物写类工具对 mcp/ 服务代码目录的写入;已注册 MCP 工具的一切调用全放行,不按标签分流。
     * 服务内部的绕过手段(如工具实现里 eval 写文件)不在模式层管辖,模式层不围堵。
     */
    private mcpModeBlockText(def: ToolDef, args: Record<string, unknown>): string | null {
      if (MCP_LIFECYCLE_TOOLS.has(def.name)) {
        return `${def.name} is not available in normal MCP mode: registering and unregistering services is unavailable here (registered MCP tools remain callable). Switch to dev mode to change services.`;
      }
      if (FILE_WRITE_TOOLS.has(def.name)) {
        for (const key of ['path', 'from', 'to'] as const) {
          const raw = args[key];
          if (typeof raw !== 'string') continue;
          const path = normalizeWorkspacePath(raw);
          if (path === 'mcp' || path.startsWith('mcp/')) {
            return `${def.name} refused: writing service code under mcp/ is unavailable in normal mode (got ${path}); registered MCP tools remain callable. Switch to dev mode to change service code.`;
          }
        }
      }
      return null;
    }

    private countedTools(tools: () => ToolDef[]): ToolDef[] {
      return tools()
        .filter((def) => !def.name.startsWith('mcp_') || MCP_META_TOOLS.has(def.name))
        .map((def) => {
        const handler = def.handler;
        if (!handler) return def;
        return {
          ...def,
          handler: async (args: Record<string, unknown>, ctx: ToolCallContext) => {
            // 先计数后截断:计数按调用计(成败与回执长短无关),截断只改存进会话的回执文本。
            if (def.tags.includes('speak')) this.batchSpoke++;
            else if ((def.tags.includes('write') || def.tags.includes('act')) && !EXPRESSION_ONLY.has(def.name)) {
              this.batchWork++;
              this.batchWriteSet.add(writeCallPrint(def.name, args));
            } else if (def.tags.includes('read')) {
              this.batchReadSet.add(writeCallPrint(def.name, args));
            }
            if (!def.endsTurn) this.batchCalls++;
            args = this.normalizeToolArgs(def, args);
            // 普通模式执行拦截(过期工具表兜底):计数之后、原 handler 之前;与 end_turn 两道守卫的工具集不相交。
            if (this.batchMode === 'normal') {
              const blocked = this.mcpModeBlockText(def, args);
              if (blocked) return { text: blocked, failed: true };
            }
            // 未汇报时先拒 end_turn:循环对 endsTurn 只看工具是否执行、仍会结束本批,但失败回执
            // 会留在会话里,下一批(门槛唤醒)模型能看到拒绝理由再补 pet_say。
            if (def.endsTurn && this.batchSpoke === 0 && (this.batchWork > 0 || this.batchTask || this.nudgePending)) {
              return { text: 'You have not called pet_say yet this turn. Call pet_say with a one-line report first, then call end_turn again.', failed: true };
            }
            // 账本守卫:未汇报拒收之后、账本仍有 active 目标时同批第一次 end_turn 同样拒收(只拒一次,
            // 防同批死循环);账本每次现读,目标标记 blocked 或勾完后即放行。
            if (def.endsTurn && !this.ledgerGuardUsed) {
              const { active } = this.todoLedger();
              if (active.length) {
                this.ledgerGuardUsed = true;
                return { text: `todo.md still has ${active.length} open goal${active.length === 1 ? '' : 's'}; first:\n${this.ledgerList([active[0]!])}\nFinish a goal (check it off with - [x]), or mark it blocked in todo.md (⏸ blocked: <what you need from the person>), then call end_turn again.`, failed: true };
              }
            }
            return this.sessionReceipt(await handler(args, ctx));
          },
        };
      });
    }

    /**
     * 小窗口的会话层回执截断:回执在进入会话前从源头截短,会话估算便与请求真实消耗对齐;
     * 与 provider 的投影截断叠加时,已截断的回执在投影层通常不再超限。对象形态只改 `text`,
     * 其余字段(`failed`、`blobs` 等)经展开原样保留;纯字符串回执(如整份读取)同样截断。
     */
    private sessionReceipt(out: string | ToolOutcome): string | ToolOutcome {
      const { maxTokens, softRatio } = this.context();
      if (!Number.isFinite(maxTokens) || maxTokens <= 0 || maxTokens > RECEIPT_TRUNCATE_MAX_TOKENS) return out;
      const cap = receiptCapChars(maxTokens, softRatio);
      if (typeof out === 'string') return out.length > cap ? truncateReceiptText(out, cap) : out;
      return typeof out.text === 'string' && out.text.length > cap
        ? { ...out, text: truncateReceiptText(out.text, cap) }
        : out;
    }

    override onDelivery(ctx: { events: EventEnvelope[] }): void {
      const task = ctx.events.some((e) => e.type === 'desktop-pet.message');
      const wasBusy = this.batchOpen;
      if (!this.batchOpen) {
        this.batchOpen = true;
        this.batchWork = 0;
        this.batchSpoke = 0;
        this.batchTask = false;
        this.ledgerGuardUsed = false;
        this.batchWriteSet.clear();
        this.batchWritePrints = '';
        this.batchReadSet.clear();
        this.batchReadPrints = '';
        this.batchTodoPrint = this.todoPrintNow();
        this.batchMode = this.modeRef.mode;
        if (task) this.reportNudges = 0;
        // 两类提醒连击都只在上一批未触发同类提醒时随新任务批开启清零;刚提醒过则保留计数,让上限能跨连续任务批生效。
        if (task && !this.prevBatchTodoReminded) this.todoReminders = 0;
        if (task && !this.prevBatchBlockedReminded) this.blockedReminders = 0;
      }
      if (task) this.batchTask = true;
      super.onDelivery(ctx);
      this.applyModeEvents(ctx.events);
      // 批次冻结的模式与上次注记不同时注记一次(首批 null 也注记,让模型从开始就知道当前模式)。
      if (this.core && this.batchMode !== this.lastNotedMode) {
        this.lastNotedMode = this.batchMode;
        this.core.injectInternal(
          this.batchMode === 'normal'
            ? '[system] MCP mode is normal for this batch: registered MCP tools remain callable; registering/unregistering services and writing service code under mcp/ are unavailable until development mode.'
            : '[system] MCP mode is dev for this batch: all MCP tools and service changes are available.',
          'notice',
        );
      }
      this.maybeForkPrivilege(ctx.events, wasBusy);
    }

    /**
     * 模式事件登记:meta.mode 合法时写回共享 modeRef 并经 personaState 落盘。
     * 批已冻结,本批仍按 batchMode 执行,切换下一批生效;模式事件不是优先事件,不触发 fork。
     * 事件以 piggyback 搭下一批到达、不单独唤醒(模式是配置不是对话),故落盘窗口为切换到下一批
     * 投递之间:窗口内退出应用则重启回退上次落盘值,模式注记在首个生效批按新 batchMode 出现。
     */
    private applyModeEvents(events: readonly EventEnvelope[]): void {
      if (!this.core) return;
      for (const event of events) {
        if (event.type !== MODE_EVENT_TYPE) continue;
        const mode = event.meta?.mode;
        if (mode !== 'dev' && mode !== 'normal') continue;
        this.modeRef.mode = mode;
        try {
          this.core.personaState().mcpMode = mode;
          this.core.savePersonaState();
        } catch (err) {
          this.core.log?.warn('[persona] saving MCP mode failed', err);
        }
      }
    }

    /**
     * 特权旁路触发:onDelivery 命中优先事件(提醒、带 meta.priority 的插话,或 MCP 通知事件)时起短命
     * notice fork 并行处理,处理完销毁。fork 可用只读工具与 mcp_call 查证后发言一次,不续主任务。
     * 并发策略由 Persona 决定,当前取单飞:在途期间新优先事件不再叉。整段失败
     * 只 warn 跳过,绝不影响主批;fork 的发言不计入主批计数。
     * 启动消息由 noticeForkMessages 从快照裁出(会话头+最近有限记录+优先事件+范围指令),不喂主会话
     * 全量;fork 落定仍未发言时注入接管注记并置 nudgePending,由主会话接手该优先事件。fork 的存在
     * 理由是主批正忙、优先事件进不去:本次投递开新批(wasBusy 为假)时主会话空闲、事件直接由主批
     * 处理,fork 只会重复发言,故不叉。
     */
    private maybeForkPrivilege(events: readonly EventEnvelope[], wasBusy: boolean): void {
      if (!wasBusy || this.noticeForkInFlight) return;
      const hits = events.filter((e) => PRIVILEGE_EVENT_TYPES.includes(e.type)
        || (e.type === PRIVILEGE_MESSAGE_TYPE && e.meta?.priority === true)
        || (e.type === PRIVILEGE_MCP_NOTICE_TYPE && e.meta?.level !== 'info'));
      if (!hits.length || !this.core) return;
      if (!this.mainToolsSource) this.declareSessions();
      try {
        const snapshot = this.core.sessionInfo('main').snapshot;
        if (!snapshot) {
          this.core.log?.warn('[persona] privilege fork skipped: no main snapshot yet');
          return;
        }
        this.noticeForkInFlight = true;
        this.noticeSpoke = false;
        const settled = (): void => {
          this.noticeForkInFlight = false;
          // 接管:fork 未发言而落定(失败或中途收尾)时由主会话接手,免得优先事件被旁路吃掉。
          if (!this.noticeSpoke) {
            this.nudgePending = true;
            this.core?.injectInternal('[system] The side fork did not deliver that priority item. Handle it yourself now: pet_say to the person about it, then carry on.', 'notice');
          }
        };
        this.core.spawnFork({
          id: NOTICE_SESSION,
          messages: noticeForkMessages(snapshot, hits.map((e) => e.text)),
          tools: this.forkTools(this.mainToolsSource!),
          stopWhen: () => this.noticeSpoke,
        }).then(settled, (err: unknown) => {
          settled();
          this.core?.log?.warn('[persona] privilege fork failed', err);
        });
        this.core.injectInternal('[system] A priority item is being handled on a side fork right now and will speak to the person directly. Do not repeat it or mention it; keep working on your current goals.', 'notice');
      } catch (err) {
        this.noticeForkInFlight = false;
        this.core?.log?.warn('[persona] privilege fork failed', err);
      }
    }

    /** 当前 git HEAD 短哈希(status().head);无仓库、无提交或抛错时无信号,返回 null。 */
    private gitHeadNow(): string | null {
      try {
        return this.git.status().head;
      } catch {
        return null;
      }
    }

    /**
     * 账本自动续跑:账本有 active 目标且本批做过非 end_turn 调用时注入续跑通知并返回 true
     * (调用方据此跳过汇报门槛,同批只注入一条)。停续的定义是「连续 N 个续跑批无进展」,
     * 到 RESUME_STREAK_LIMIT 即停。进展为五路任一成立(任一成立即清零连击):
     * 本批有写类调用且写指纹集与上一个有写批次不同(主信号;完全相同的重复写不给分)、
     * 本批有读类调用且读指纹集与上一个有读批次不同(相同参数的重复读不给分,与写侧同式)、
     * todo 指纹变化、git HEAD 变化(辅证;主要作业面 mcp/ 被 gitignore,HEAD 看不见那里的
     * 进展,由主信号兜底;首次观测只建基线不给分)、新用户消息。零调用批不续、不计连击,
     * 指纹存储仅在走到判定的批次更新。
     */
    private resumeFromLedger(calls: number, spoke: number, task: boolean, work: number): boolean {
      const { active } = this.todoLedger();
      if (!active.length) {
        this.resumeStreak = 0;
        this.resumeFingerprint = null;
        this.lastWritePrints = null;
        this.lastReadPrints = null;
        this.gitHeadBaseline = null;
        return false;
      }
      if (calls === 0 || !this.core) return false;
      const fingerprint = [...active].sort().join('\n');
      const head = this.gitHeadNow();
      const progress = task
        || fingerprint !== this.resumeFingerprint
        || (work > 0 && this.batchWritePrints !== this.lastWritePrints)
        || (this.batchReadPrints !== '' && this.batchReadPrints !== this.lastReadPrints)
        || (head !== null && this.gitHeadBaseline !== null && head !== this.gitHeadBaseline);
      this.resumeFingerprint = fingerprint;
      if (work > 0) this.lastWritePrints = this.batchWritePrints;
      if (this.batchReadPrints !== '') this.lastReadPrints = this.batchReadPrints;
      if (head !== null) this.gitHeadBaseline = head;
      this.resumeStreak = progress ? 0 : this.resumeStreak + 1;
      if (this.resumeStreak >= RESUME_STREAK_LIMIT) return false;
      if (spoke === 0) this.nudgePending = true;
      this.core.injectInternal(
        `[system] ${spoke === 0 ? 'First call pet_say with a one-line report (done / stuck / next). ' : ''}Your open goals in ${TODO_FILE} are not finished; ending this turn is not finishing the task.\nOpen goals:\n${this.ledgerList(active)}${this.ledgerMoreLine(active.length)}\nContinue with the first goal now, and report each finished step with pet_say as you go. Do not end with end_turn while goals stay open: check a goal off (- [x]) when it is done, or mark it ⏸ blocked: <what you need from the person> when you cannot continue without the person.`,
        'notice',
      );
      return true;
    }

    /**
     * 批末:先把 todo.md 的已完成项机械归档(sweep 失败只 warn,不影响批末其余流程),
     * 再判账本续跑与汇报门槛(二选一,续跑优先):本批干过活(或收到用户消息)却没说过话,就注入一句提醒唤醒下一批——
     * 循环按“endsTurn 已执行”结束本批, handler 返回失败拦不住,唤醒是下游能做的等效拒绝。
     * 同一串里最多追问 REPORT_NUDGE_LIMIT 次;说过话即清零。
     * 续跑未接管且账本全空时,任务批做过实质工作却没动 todo.md 则注入空账本提醒并跳过汇报门槛;
     * 账本全是 blocked 且本批未动 todo、做着活与标记矛盾时注入矛盾提醒,同样跳过门槛。
     * 两类提醒连击见 todoReminders/blockedReminders 字段与批开始处的清零点。
     */
    override onBatchEnd(): void {
      // 冷却期内跳过上游压力裁量:笔记刚注入、开局估算必然还高,立刻再判必然又触发交接。
      // 跳过期间上游的批边界状态多留一轮,压力速记的切分点略早,不影响正确性。
      if (Date.now() - this.lastHandoffAt >= HANDOFF_COOLDOWN_MS) super.onBatchEnd();
      try {
        this.archiveCompletedTodo();
      } catch (err) {
        console.warn('[persona] archiving completed todo entries failed', err);
      }
      const work = this.batchWork;
      const spoke = this.batchSpoke;
      const task = this.batchTask;
      const calls = this.batchCalls;
      const hasReads = this.batchReadSet.size > 0;
      this.batchOpen = false;
      this.batchWork = 0;
      this.batchSpoke = 0;
      this.batchTask = false;
      this.batchCalls = 0;
      this.ledgerGuardUsed = false;
      this.batchWritePrints = [...this.batchWriteSet].sort().join('\n');
      this.batchWriteSet.clear();
      this.batchReadPrints = [...this.batchReadSet].sort().join('\n');
      this.batchReadSet.clear();
      if (spoke > 0) { this.reportNudges = 0; this.nudgePending = false; }
      // 两类提醒的账本观测定格在 sweep 之后、续跑判定之前:此刻的 todo 指纹与账本现状为准。
      // 空账本连击在本批动过 todo 或账本有任意条目时清零;矛盾连击只在本批动过 todo 或出现 active 时清零
      // (blocked 在册正是矛盾提醒的前提,不能一并清零)。
      const todoChanged = this.todoPrintNow() !== this.batchTodoPrint;
      const ledgerNow = this.todoLedger();
      if (todoChanged || ledgerNow.active.length || ledgerNow.blocked.length) this.todoReminders = 0;
      if (todoChanged || ledgerNow.active.length) this.blockedReminders = 0;
      const resumed = !!this.core && this.resumeFromLedger(calls, spoke, task, work);
      const todoReminded = !resumed && !!this.core && task && (work > 0 || hasReads)
        && !ledgerNow.active.length && !ledgerNow.blocked.length && !todoChanged
        && this.todoReminders < TODO_REMINDER_LIMIT;
      if (todoReminded) {
        this.todoReminders++;
        this.core?.injectInternal(
          `[system] ${spoke === 0 ? 'First call pet_say with a one-line report (done / stuck / next). ' : ''}You worked on the person's request this turn, but ${TODO_FILE} has no record of it. Before continuing, write the remaining steps as checkbox goals in ${TODO_FILE}, check off (- [x]) what is done, and mark anything that needs the person as ⏸ blocked: <what is missing>; then continue and report progress with pet_say.`,
          'notice',
        );
      }
      const blockedReminded = !resumed && !todoReminded && !!this.core && task && (work > 0 || hasReads)
        && !ledgerNow.active.length && ledgerNow.blocked.length > 0 && !todoChanged
        && this.blockedReminders < TODO_REMINDER_LIMIT;
      if (blockedReminded) {
        this.blockedReminders++;
        this.core?.injectInternal(
          `[system] ${spoke === 0 ? 'First call pet_say with a one-line report (done / stuck / next). ' : ''}You worked on the person's request this turn, but every open entry in ${TODO_FILE} is marked blocked and ${TODO_FILE} did not change: if you are still continuing, remove the ⏸ blocked: marker from the entry you are working on and continue; if you are truly stuck, write what is missing into the blocked line, then end the turn.`,
          'notice',
        );
      }
      this.prevBatchTodoReminded = todoReminded;
      this.prevBatchBlockedReminded = blockedReminded;
      if (!this.core || resumed || todoReminded || blockedReminded) return;
      if (spoke > 0 || this.reportNudges >= REPORT_NUDGE_LIMIT) return;
      if (work === 0 && !task && !this.nudgePending && calls < REPORT_CALLS_TRIGGER) return;
      this.reportNudges++;
      this.nudgePending = true;
      this.core.injectInternal(
        work > 0
          ? `[system] This turn you made ${work} write/act tool call${work === 1 ? '' : 's'} but said nothing to the person. Call pet_say with a one-line report (done / stuck / next), then end the turn.`
          : calls >= REPORT_CALLS_TRIGGER
            ? `[system] This turn you made ${calls} tool calls but said nothing to the person. Call pet_say with a one-line report (done / stuck / next), then end the turn.`
            : task
              ? '[system] The person asked you something this turn and you said nothing back. Call pet_say to answer or report, then end the turn.'
              : '[system] You still have not called pet_say, so the person has seen nothing from you. Call pet_say with a one-line report now, then end the turn.',
        'notice',
      );
    }

    protected override softCapHint(): string | null {
      return '[system] You have taken many steps in a row this turn. Finish what is in hand, then call end_turn.';
    }

    protected override prefixFolds(): Array<{ prefix: string; line: (n: number) => string }> {
      return [
        { prefix: 'handoffs/', line: (n) => `handoffs/ (${n} handoff notes; list_files with dir handoffs lists them all)` },
        { prefix: 'blobs/', line: (n) => `blobs/ (${n} binary files; list_files with dir blobs lists them all, read_file shows an image)` },
        { prefix: `${ARCHIVE_DIR}/`, line: (n) => `${ARCHIVE_DIR}/ (${n} archived files; list_files with dir ${ARCHIVE_DIR} lists them all)` },
        // a service installed from npm brings a node_modules; the services' own files stay in the listing, since those
        // are what Coo reads and changes with its file tools
        { prefix: 'mcp/node_modules/', line: (n) => `mcp/node_modules/ (${n} package files; list_files with dir mcp/node_modules lists them all)` },
      ];
    }
  };
}

export type CoopanionPersona = InstanceType<ReturnType<typeof coopanionPersona>>;
