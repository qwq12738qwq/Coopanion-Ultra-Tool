import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ToolDef } from 'cortico/core/types.ts';
import { CORMINI_CONTEXT_DEFAULTS, Cormini } from '../../../vendor/cortico/bots/cormini/persona/persona.ts';
import { gitInstalled } from '../../../vendor/cortico/bots/cormini/persona/workspaceGit.ts';
import { ARCHIVE_DIR, AUTHOR_APP, AUTHOR_COO, MEMORY_NOTE, PARTNER_DIR, PARTNER_FILE, PARTNER_NOTE, SNAPSHOT_TAG, TODO_FILE, arrangePartner, coopanionPersona, deliveryLine, lastUserInstruction } from '../src/persona.ts';

const CoopanionPersona = coopanionPersona(Cormini);
const ctx = { role: 'main', log: { emit: () => {}, warn: () => {}, error: () => {}, info: () => {}, debug: () => {} } } as never;
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();

function persona() {
  const dir = mkdtempSync(join(tmpdir(), 'coo-persona-'));
  const p = new CoopanionPersona({ memoryDir: dir });
  const tool = (name: string): ToolDef => p.declareSessions()[0]!.tools().find((t) => t.name === name)!;
  return { dir, p, run: (name: string, args: Record<string, unknown>) => tool(name).handler(args, ctx) };
}

describe.skipIf(!gitInstalled())('Coo’s workspace history', () => {
  it('commits each write Coo makes, as Coo, and nothing for a write that failed', async () => {
    const { dir, run } = persona();
    await run('write_file', { path: 'notes/today.md', content: 'tea' });
    await run('edit_file', { path: 'notes/today.md', old_string: 'tea', new_string: 'coffee' });
    await run('edit_file', { path: 'notes/today.md', old_string: 'absent', new_string: 'x' });
    expect(git(dir, 'log', '--format=%an|%s').split('\n')).toEqual([
      `${AUTHOR_COO.name}|Coo edited notes/today.md`,
      `${AUTHOR_COO.name}|Coo wrote notes/today.md`,
      expect.stringContaining('checkpoint0'),
    ]);
    expect(git(dir, 'status', '--porcelain')).toBe('');
  });

  it('commits a move of whole files and a move of lines once each, naming the file moved from', async () => {
    const { dir, run } = persona();
    await run('write_file', { path: 'log/2026-09.md', content: 'one\ntwo\n' });
    await run('move_file', { from: 'log/2026-09.md', to: `${ARCHIVE_DIR}/log/2026-09.md` });
    await run('move_file', { from: `${ARCHIVE_DIR}/log/2026-09.md`, to: 'log/kept.md', offset: 1, limit: 1 });
    expect(git(dir, 'log', '--format=%s', '-2').split('\n')).toEqual([
      `Coo moved ${ARCHIVE_DIR}/log/2026-09.md`,
      'Coo moved log/2026-09.md',
    ]);
    expect(git(dir, 'status', '--porcelain')).toBe('');
  });

  it('snapshots the workspace once per version, with blobs/ out of the repository', async () => {
    const { dir, p } = persona();
    await p.snapshot('1.0.0');
    // a blob committed before blobs/ was ignored, and a change made while the app was not running
    mkdirSync(join(dir, 'blobs'));
    writeFileSync(join(dir, 'blobs', 'cat.png'), 'png');
    git(dir, 'add', '-f', 'blobs/cat.png');
    git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'blob');
    writeFileSync(join(dir, 'hand-edit.md'), 'edited by hand');
    await p.snapshot('1.0.1');
    expect(git(dir, 'tag', '--list')).toContain(SNAPSHOT_TAG('1.0.1'));
    expect(git(dir, 'ls-files')).not.toContain('blobs/cat.png');
    expect(readFileSync(join(dir, 'blobs', 'cat.png'), 'utf8')).toBe('png');
    expect(git(dir, 'show', `${SNAPSHOT_TAG('1.0.1')}:hand-edit.md`)).toBe('edited by hand');
    // the same version again commits what changed since and makes no second tag
    writeFileSync(join(dir, 'hand-edit.md'), 'again');
    await p.snapshot('1.0.1');
    expect(git(dir, 'tag', '--list').split('\n').filter((t) => t === SNAPSHOT_TAG('1.0.1'))).toHaveLength(1);
    expect(git(dir, 'status', '--porcelain')).toBe('');
    // blobs/ taken off the ignore list and committed since: out again at the next start, the version being the same
    writeFileSync(join(dir, '.gitignore'), '');
    git(dir, 'add', '-A');
    git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'blob again');
    await p.snapshot('1.0.1');
    expect(git(dir, 'ls-files')).not.toContain('blobs/cat.png');
  });

  it('tags the workspace as the version found it, though Coo writes before the snapshot is done', async () => {
    const { dir, p, run } = persona();
    await p.snapshot('1.0.0');
    writeFileSync(join(dir, 'hand-edit.md'), 'before');
    void p.snapshot('1.0.1');
    await run('write_file', { path: 'hand-edit.md', content: 'after' });
    expect(git(dir, 'show', `${SNAPSHOT_TAG('1.0.1')}:hand-edit.md`)).toBe('before');
    expect(git(dir, 'show', 'HEAD:hand-edit.md')).toBe('after');
  });

  it('starts, and tags the version, when partner/ is a link to a directory that is gone', async () => {
    const { dir, p } = persona();
    await p.snapshot('1.0.0');
    rmSync(join(dir, PARTNER_DIR), { recursive: true });
    symlinkSync(join(dir, 'gone'), join(dir, PARTNER_DIR), 'junction');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await p.snapshot('1.0.1');
    warn.mockRestore();
    expect(git(dir, 'tag', '--list')).toContain(SNAPSHOT_TAG('1.0.1'));
  });

  it('keeps the MCP services out of the repository, also one committed before', async () => {
    const { dir, p } = persona();
    await p.snapshot('1.0.0');
    const service = join(dir, 'mcp', 'weather', 'index.mjs');
    mkdirSync(dirname(service), { recursive: true });
    writeFileSync(service, 'export const a = 1;\n');
    expect(git(dir, 'status', '--porcelain', '--', 'mcp')).toBe('');
    // a workspace that had one in the repository before the directory was ignored
    git(dir, 'add', '-f', 'mcp/weather/index.mjs');
    git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'service');
    await p.snapshot('1.0.1');
    expect(git(dir, 'ls-files')).not.toContain('mcp/weather/index.mjs');
    expect(existsSync(service)).toBe(true);
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('mcp/');
  });
});

describe('PARTNER.md', () => {
  it('goes into the prefix whole and cannot be deleted', async () => {
    const { p, run } = persona();
    await run('write_file', { path: PARTNER_FILE, content: 'Likes cats. Works late.' });
    const prefix = (await p.systemSegments({ now: new Date(), timezone: 'UTC', worlds: [] })).map((s) => s.text).join('\n');
    expect(prefix).toContain(`${PARTNER_NOTE}

Likes cats. Works late.`);
    expect(String(await run('delete_file', { path: PARTNER_FILE }))).toContain('[delete failed]');
  });

  it('can have lines moved out of it but cannot be moved whole', async () => {
    const { dir, run } = persona();
    await run('write_file', { path: PARTNER_FILE, content: 'Likes cats.\n2026-09: moved house.\n' });
    expect(String(await run('move_file', { from: PARTNER_FILE, to: 'old.md' }))).toContain('[move failed]');
    await run('move_file', { from: PARTNER_FILE, to: `${PARTNER_DIR}/2026-09.md`, offset: 2 });
    expect(readFileSync(join(dir, PARTNER_FILE), 'utf8')).toBe('Likes cats.\n');
    expect(readFileSync(join(dir, PARTNER_DIR, '2026-09.md'), 'utf8')).toBe('2026-09: moved house.\n');
  });
});

describe('archive/', () => {
  it('shows in the prefix listing as one line however many files it holds', async () => {
    const { p, run } = persona();
    for (let i = 0; i < 12; i++) await run('write_file', { path: `${ARCHIVE_DIR}/log/2025-${String(i + 1).padStart(2, '0')}.md`, content: 'x' });
    const prefix = (await p.systemSegments({ now: new Date(), timezone: 'UTC', worlds: [] })).map((s) => s.text).join('\n');
    expect(prefix).toContain(`- ${ARCHIVE_DIR}/ (12 archived files;`);
    expect(prefix).not.toContain(`${ARCHIVE_DIR}/log/2025-01.md`);
  });
});

describe('mcp/', () => {
  it('lists the services it holds, and folds an installed package away', async () => {
    const { dir, p } = persona();
    mkdirSync(join(dir, 'mcp', 'weather'), { recursive: true });
    writeFileSync(join(dir, 'mcp', 'weather', 'index.mjs'), 'export const a = 1;\n');
    writeFileSync(join(dir, 'mcp', 'weather', 'manifest.json'), '{}\n');
    mkdirSync(join(dir, 'mcp', 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(dir, 'mcp', 'node_modules', 'pkg', 'a.js'), 'x');
    writeFileSync(join(dir, 'mcp', 'node_modules', 'pkg', 'b.js'), 'x');
    const prefix = (await p.systemSegments({ now: new Date(), timezone: 'UTC', worlds: [] })).map((s) => s.text).join('\n');
    // the service's own files are in the prefix: they are what Coo reads and changes with its file tools
    expect(prefix).toContain('- mcp/weather/index.mjs');
    expect(prefix).toContain('- mcp/weather/manifest.json');
    expect(prefix).toContain('- mcp/node_modules/ (2 package files;');
    expect(prefix).not.toContain('node_modules/pkg/a.js');
  });
});

/** Whether this file system tells `a` and `A` apart; the case-variant merges only arise where it does. */
function caseSensitive(): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'coo-case-'));
  writeFileSync(join(dir, 'a'), '');
  return !existsSync(join(dir, 'A'));
}

describe('arranging the partner notes', () => {
  it('moves a file named partner into the partner directory and leaves PARTNER.md as it was', () => {
    const dir = mkdtempSync(join(tmpdir(), 'coo-partner-'));
    writeFileSync(join(dir, PARTNER_FILE), 'Likes cats.');
    writeFileSync(join(dir, PARTNER_DIR), 'old notes');
    expect(arrangePartner(dir)).toBe(true);
    expect(statSync(join(dir, PARTNER_DIR)).isDirectory()).toBe(true);
    expect(readFileSync(join(dir, PARTNER_DIR, PARTNER_DIR), 'utf8')).toBe('old notes');
    expect(readFileSync(join(dir, PARTNER_FILE), 'utf8')).toBe('Likes cats.');
    expect(arrangePartner(dir)).toBe(false);
  });

  it('renames a partner.md Coo wrote before to PARTNER.md', () => {
    const dir = mkdtempSync(join(tmpdir(), 'coo-partner-'));
    writeFileSync(join(dir, 'partner.md'), 'Works late.');
    expect(arrangePartner(dir)).toBe(true);
    expect(readdirSync(dir).sort()).toEqual([PARTNER_FILE, PARTNER_DIR].sort());
    expect(readFileSync(join(dir, PARTNER_FILE), 'utf8')).toBe('Works late.');
  });

  it.skipIf(!caseSensitive())('merges a partner.md and a Partner directory left beside the real ones', () => {
    const dir = mkdtempSync(join(tmpdir(), 'coo-partner-'));
    writeFileSync(join(dir, PARTNER_FILE), 'Likes cats.');
    writeFileSync(join(dir, 'partner.md'), 'Works late.');
    mkdirSync(join(dir, PARTNER_DIR));
    writeFileSync(join(dir, PARTNER_DIR, 'trips.md'), 'Kyoto');
    mkdirSync(join(dir, 'Partner'));
    writeFileSync(join(dir, 'Partner', 'trips.md'), 'Osaka');
    expect(arrangePartner(dir)).toBe(true);
    expect(readFileSync(join(dir, PARTNER_FILE), 'utf8')).toContain('Likes cats.');
    expect(readFileSync(join(dir, PARTNER_FILE), 'utf8')).toContain('Works late.');
    expect(readdirSync(dir).sort()).toEqual([PARTNER_FILE, PARTNER_DIR].sort());
    expect(readdirSync(join(dir, PARTNER_DIR)).sort()).toEqual(['Partner-trips.md', 'trips.md']);
  });

  it.skipIf(!gitInstalled())('commits the arranging after the start tag, so the tag keeps the workspace as it was', async () => {
    const { dir, p } = persona();
    writeFileSync(join(dir, PARTNER_DIR), 'old notes');
    await p.snapshot('2.0.0');
    expect(git(dir, 'show', `${SNAPSHOT_TAG('2.0.0')}:${PARTNER_DIR}`)).toBe('old notes');
    expect(git(dir, 'show', `HEAD:${PARTNER_DIR}/${PARTNER_DIR}`)).toBe('old notes');
    expect(git(dir, 'status', '--porcelain')).toBe('');
  });
});

describe('the delivery line', () => {
  it('dates every batch, spanning the earliest to the latest event whatever the delivery order', () => {
    const at = (ts: string) => ({ ts }) as never;
    expect(deliveryLine([at('2026-11-09T21:30:05.000+08:00')])).toBe('[system] 1 new event, 2026-11-09 Mon 21:30.');
    expect(deliveryLine([at('2026-11-09T21:42:00.000+08:00'), at('2026-11-09T21:30:00.000+08:00')]))
      .toBe('[system] 2 new events, 2026-11-09 Mon 21:30–21:42.');
    expect(deliveryLine([at('2026-11-10T00:03:00.000+08:00'), at('2026-11-09T23:58:00.000+08:00')]))
      .toBe('[system] 2 new events, 2026-11-09 Mon 23:58 – 2026-11-10 Tue 00:03.');
  });
});

describe('the handoff note split', () => {
  it('keeps the moment a batch opened, so the note splits there and not at the batch end', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { p } = persona();
      const opened = new Date('2026-11-08T03:06:31.051+08:00').getTime();
      vi.setSystemTime(opened);
      p.onDelivery({ events: [] });
      // a delivery between two turns of the same batch
      vi.setSystemTime(opened + 4000);
      p.onDelivery({ events: [] });
      expect(p['batchOpenedAt']).toBe(opened);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('handoffs after the first', () => {
  it('reminds and asks again when the count passes the soft threshold a second time', async () => {
    const { p } = persona();
    const over = CORMINI_CONTEXT_DEFAULTS.maxTokens * CORMINI_CONTEXT_DEFAULTS.softRatio + 1;
    let estTokens = over;
    let asked = 0;
    p.attach({
      sessionInfo: (id: string) => ({ id, running: 0, snapshot: null, estTokens, hardTokens: null, openingTokens: 0 }),
      injectInternal: () => {},
      injectExternal: () => {},
      toolsTagged: () => new Set<string>(),
      requestContextHandoff: () => { asked++; return true; },
    } as never);
    p.onBatchEnd();
    p.onBatchEnd();
    expect(asked).toBe(1);

    // Core's order: the handoff runs, that batch ends, and the next batch is delivered into the new session
    await p.onHandoff([], { hardTokens: null });
    (p as unknown as { lastHandoffAt: number }).lastHandoffAt = Date.now() - 121_000;
    estTokens = 0;
    p.onBatchEnd();
    p.onDelivery({ events: [] });
    estTokens = over;
    p.onBatchEnd();
    p.onBatchEnd();
    expect(asked).toBe(2);
  });

  it('hands off once more when the first request after a handoff is still over the threshold, then stops', async () => {
    const { p } = persona();
    const over = CORMINI_CONTEXT_DEFAULTS.maxTokens * CORMINI_CONTEXT_DEFAULTS.softRatio + 1;
    let asked = 0;
    p.attach({
      sessionInfo: (id: string) => ({ id, running: 0, snapshot: null, estTokens: over, hardTokens: null, openingTokens: over }),
      injectInternal: () => {},
      injectExternal: () => {},
      toolsTagged: () => new Set<string>(),
      requestContextHandoff: () => { asked++; return true; },
      log: { warn: () => {}, error: () => {} },
    } as never);

    await p.onHandoff([], { hardTokens: null });
    (p as unknown as { lastHandoffAt: number }).lastHandoffAt = Date.now() - 121_000;
    p.onDelivery({ events: [] });
    p.onBatchEnd();
    expect(asked).toBe(1);

    await p.onHandoff([], { hardTokens: null });
    (p as unknown as { lastHandoffAt: number }).lastHandoffAt = Date.now() - 121_000;
    p.onDelivery({ events: [] });
    for (let k = 0; k < 4; k++) p.onBatchEnd();
    expect(asked).toBe(1);
  });
});

describe('handoff 后注入用户最后一句要求', () => {
  const frameOut = (text: string) => ({ item: { type: 'function_call_output', call_id: 'evf_1', output: text }, context: { ts: '2026-12-10T18:03:00+08:00' } }) as never;
  const userMsg = (text: string) => ({ item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }, context: { ts: '2026-12-10T18:04:00+08:00' } }) as never;

  function attachFake(p: ReturnType<typeof persona>['p'], injected: string[]): void {
    p.attach({
      sessionInfo: (id: string) => ({ id, running: 0, snapshot: null, estTokens: 0, hardTokens: null, openingTokens: 0 }),
      injectInternal: (text: string) => { injected.push(text); },
      injectExternal: () => {},
      toolsTagged: () => new Set<string>(),
      requestContextHandoff: () => true,
      log: { warn: () => {}, error: () => {} },
    } as never);
  }

  it('从帧回执里取最后一条 [typed] 行', () => {
    const snapshot = [frameOut('[17:57] [typed] qwq: first\n[18:03] [typed] qwq: second')];
    expect(lastUserInstruction(snapshot as never)).toBe('qwq: second');
  });

  it('纯内部文本的 user 消息不算要求', () => {
    const snapshot = [userMsg('[system] The app restarted; the session carries on.\n[system] 2 new events, 2026-12-10 Thu 19:46.')];
    expect(lastUserInstruction(snapshot as never)).toBeNull();
  });

  it('user 消息正文算要求，且按快照顺序取最后一次', () => {
    const snapshot = [
      frameOut('[17:57] [typed] qwq: earlier'),
      userMsg('[system] 1 new event, 2026-12-10 Thu 18:03.\n把超星改名做完'),
      userMsg('[system] The app restarted; the session carries on.'),
    ];
    expect(lastUserInstruction(snapshot as never)).toBe('把超星改名做完');
  });

  it('onHandoff 把最后一句要求注入醒来批', async () => {
    const { p } = persona();
    const injected: string[] = [];
    attachFake(p, injected);
    await p.onHandoff([frameOut('[18:03] [typed] qwq:MCP工具的查兴网访问改为超星MCP工具')], { hardTokens: null });
    expect(injected.some((t) => t.includes('MCP工具的查兴网访问改为超星MCP工具'))).toBe(true);
  });

  it('没有用户要求时不注入', async () => {
    const { p } = persona();
    const injected: string[] = [];
    attachFake(p, injected);
    await p.onHandoff([userMsg('[system] The app restarted; the session carries on.')], { hardTokens: null });
    expect(injected.some((t) => t.includes('last request before the clear'))).toBe(false);
  });

  it('交接笔记超过保留数只删最旧的:501 份旧档加新档恰留最近 500 份', async () => {
    const { dir, p } = persona();
    const handoffs = join(dir, 'handoffs');
    mkdirSync(handoffs, { recursive: true });
    for (let k = 1; k <= 501; k++) {
      const file = join(handoffs, `old-${String(k).padStart(3, '0')}.md`);
      writeFileSync(file, `note ${k}`);
      const when = new Date(Date.UTC(2026, 0, 1, 0, k, 0));
      utimesSync(file, when, when);
    }
    attachFake(p, []);
    await p.onHandoff([], { hardTokens: null });
    const names = readdirSync(handoffs);
    expect(names).toHaveLength(500);
    const fresh = (p as unknown as { lastHandoffFile: string }).lastHandoffFile.split('/').pop();
    expect(names).toContain(fresh);
    expect(existsSync(join(handoffs, 'old-001.md'))).toBe(false);
    expect(existsSync(join(handoffs, 'old-002.md'))).toBe(false);
    expect(existsSync(join(handoffs, 'old-003.md'))).toBe(true);
    expect(existsSync(join(handoffs, 'old-501.md'))).toBe(true);
  });

  it('保留数以下不删任何交接笔记', async () => {
    const { dir, p } = persona();
    const handoffs = join(dir, 'handoffs');
    mkdirSync(handoffs, { recursive: true });
    for (let k = 1; k <= 3; k++) {
      const file = join(handoffs, `old-${String(k).padStart(2, '0')}.md`);
      writeFileSync(file, `note ${k}`);
      const when = new Date(Date.UTC(2026, 0, k, 12, 0, 0));
      utimesSync(file, when, when);
    }
    attachFake(p, []);
    await p.onHandoff([], { hardTokens: null });
    expect(readdirSync(handoffs)).toHaveLength(4);
    for (const name of ['old-01.md', 'old-02.md', 'old-03.md']) expect(existsSync(join(handoffs, name))).toBe(true);
  });

  it('刚交接完的冷却期内批末不再走压力裁量,冷却后恢复', async () => {
    const { p } = persona();
    const injected: string[] = [];
    let handoffs = 0;
    p.attach({
      sessionInfo: (id: string) => ({ id, running: 0, snapshot: null, estTokens: 999_999, hardTokens: null, openingTokens: 0 }),
      injectInternal: (text: string) => { injected.push(text); },
      injectExternal: () => {},
      toolsTagged: () => new Set<string>(),
      requestContextHandoff: () => { handoffs++; return true; },
      log: { warn: () => {}, error: () => {} },
    } as never);
    await p.onHandoff([], { hardTokens: null });
    injected.length = 0;
    p.onDelivery({ events: [] });
    p.onBatchEnd();
    expect(injected.some((t) => t.includes('A handoff is coming'))).toBe(false);
    expect(handoffs).toBe(0);
    (p as unknown as { lastHandoffAt: number }).lastHandoffAt = Date.now() - 121_000;
    p.onBatchEnd();
    expect(injected.some((t) => t.includes('A handoff is coming'))).toBe(true);
  });
});

describe('批末汇报门槛', () => {
  /** 带一个假 World(fake_say 发言、pet_act 纯表达)的 Persona 与注入记录。 */
  function gatedPersona() {
    const dir = mkdtempSync(join(tmpdir(), 'coo-persona-'));
    const bare = (name: string, tags: string[]) => ({
      name, tags, description: '', parameters: { type: 'object', properties: {} },
      handler: async () => 'ok',
    });
    const fakeWorld = { id: 'fake', tools: () => [bare('fake_say', ['speak']), bare('pet_act', ['act'])] };
    const p = new CoopanionPersona({ memoryDir: dir, worlds: [fakeWorld] } as never);
    const injected: string[] = [];
    p.attach({
      sessionInfo: (id: string) => ({ id, running: 0, snapshot: null, estTokens: 0, hardTokens: null, openingTokens: 0 }),
      injectInternal: (text: string) => { injected.push(text); },
      injectExternal: () => {},
      toolsTagged: () => new Set<string>(),
      requestContextHandoff: () => true,
      log: { warn: () => {}, error: () => {} },
    } as never);
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      p.declareSessions()[0]!.tools().find((t) => t.name === name)!.handler!(args, ctx);
    const batch = async (acts: () => Promise<void>, events: unknown[] = []) => {
      p.onDelivery({ events: events as never });
      await acts();
      p.onBatchEnd();
    };
    const reminders = () => injected.filter((t) => t.includes('pet_say'));
    return { dir, p, injected, call, batch, reminders };
  }

  it('declareSessions 保留 outputTap 活 getter:连接后取到的 tap 实时生效', () => {
    const dir = mkdtempSync(join(tmpdir(), 'coo-persona-'));
    let connected = false;
    const fakeTap = { onEvent: () => {} };
    const fakeWorld = { id: 'fake', tools: () => [], outputTap: () => connected ? fakeTap : undefined };
    const p = new CoopanionPersona({ memoryDir: dir, worlds: [fakeWorld] } as never);
    const decl = p.declareSessions()[0]!;
    expect(decl.outputTap).toBeUndefined();
    connected = true;
    expect(decl.outputTap).toBe(fakeTap);
  });

  it('干了活没汇报,批末注入提醒', async () => {
    const g = gatedPersona();
    await g.batch(async () => { await g.call('write_file', { path: 'a.md', content: 'x' }); });
    expect(g.reminders()).toHaveLength(1);
    expect(g.reminders()[0]).toContain('write/act');
  });

  it('glob_files 接受 pattern 别名,grep_files 接受 glob_pattern 别名', async () => {
    const g = gatedPersona();
    await g.call('write_file', { path: 'x.md', content: 'needle here' });
    const globOut = String(await g.call('glob_files', { pattern: '*.md' }));
    expect(globOut).not.toContain('glob failed');
    expect(globOut).toContain('x.md');
    const grepOut = String(await g.call('grep_files', { glob_pattern: 'needle' }));
    expect(grepOut).not.toContain('grep failed');
    expect(grepOut).toContain('x.md');
  });

  it('未汇报时 end_turn 被拒,汇报后放行', async () => {
    const g = gatedPersona();
    g.p.onDelivery({ events: [] });
    await g.call('write_file', { path: 'a.md', content: 'x' });
    const refused = await g.call('end_turn') as { text: string; failed?: boolean };
    expect(refused.failed).toBe(true);
    expect(refused.text).toContain('pet_say');
    await g.call('fake_say', { script: 'done' });
    expect(await g.call('end_turn')).toBe('[turn ended]');
  });

  it('提醒后的唤醒批零工具结束再追问一次,到上限停', async () => {
    const g = gatedPersona();
    await g.batch(async () => { await g.call('write_file', { path: 'a.md', content: 'x' }); });
    expect(g.reminders()).toHaveLength(1);
    await g.batch(async () => {});
    expect(g.reminders()).toHaveLength(2);
    await g.batch(async () => {});
    expect(g.reminders()).toHaveLength(2);
  });

  it('汇报过就不再提醒', async () => {
    const g = gatedPersona();
    await g.batch(async () => {
      await g.call('write_file', { path: 'a.md', content: 'x' });
      await g.call('fake_say', { script: 'done' });
    });
    expect(g.reminders()).toHaveLength(0);
  });

  it('只做纯表达动作不触发', async () => {
    const g = gatedPersona();
    await g.batch(async () => { await g.call('pet_act'); });
    expect(g.reminders()).toHaveLength(0);
  });

  it('只读不触发,用户任务批读过活且账本空则触发空账本提醒', async () => {
    const g = gatedPersona();
    writeFileSync(join(g.dir, 'a.md'), 'x');
    await g.batch(async () => { await g.call('read_file', { path: 'a.md' }); });
    expect(g.reminders()).toHaveLength(0);
    await g.batch(async () => { await g.call('read_file', { path: 'a.md' }); }, [{ type: 'desktop-pet.message' }]);
    expect(g.reminders()).toHaveLength(1);
    // 任务批做过读活且账本仍空时,空账本提醒优先于汇报门槛(本轮跳过门槛)。
    expect(g.reminders()[0]).toContain('has no record of it');
  });

  it('纯只读批次调用量到 8 次且没汇报也触发(7 次不触发)', async () => {
    const g = gatedPersona();
    writeFileSync(join(g.dir, 'a.md'), 'x');
    await g.batch(async () => {
      for (let k = 0; k < 7; k++) await g.call('read_file', { path: 'a.md' });
    });
    expect(g.reminders()).toHaveLength(0);
    await g.batch(async () => {
      for (let k = 0; k < 8; k++) await g.call('read_file', { path: 'a.md' });
    });
    expect(g.reminders()).toHaveLength(1);
    expect(g.reminders()[0]).toContain('8 tool calls');
  });

  it('连续追问两次后放行,汇报过后重置', async () => {
    const g = gatedPersona();
    for (let k = 0; k < 3; k++) {
      await g.batch(async () => { await g.call('write_file', { path: `f${k}.md`, content: 'x' }); });
    }
    expect(g.reminders()).toHaveLength(2);
    await g.batch(async () => {
      await g.call('write_file', { path: 'spoken.md', content: 'x' });
      await g.call('fake_say', { script: 'done' });
    });
    await g.batch(async () => { await g.call('write_file', { path: 'again.md', content: 'x' }); });
    expect(g.reminders()).toHaveLength(3);
  });
});

describe('小窗口会话层回执截断', () => {
  /** 带假 World 的 Persona:fake_write 回 ToolOutcome 形态回执,fake_text 回纯字符串;窗口经 context 注入现读。 */
  function receiptPersona(maxTokens: number) {
    const dir = mkdtempSync(join(tmpdir(), 'coo-persona-'));
    const tool = (name: string, handler: (args: Record<string, unknown>) => Promise<unknown>) => ({
      name, tags: ['write'], description: '', parameters: { type: 'object', properties: {} }, handler,
    });
    const fakeWorld = {
      id: 'fake',
      tools: () => [
        tool('fake_write', async (args) => ({ text: String(args.text ?? 'a'.repeat(Number(args.chars ?? 9000))), failed: true, blobs: [] })),
        tool('fake_text', async (args) => 'a'.repeat(Number(args.chars ?? 9000))),
      ],
    };
    const p = new CoopanionPersona({
      memoryDir: dir, worlds: [fakeWorld],
      context: () => ({ ...CORMINI_CONTEXT_DEFAULTS, maxTokens }),
    } as never);
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      p.declareSessions()[0]!.tools().find((t) => t.name === name)!.handler!(args, ctx);
    return { dir, p, call };
  }

  const capOf = (maxTokens: number) => Math.max(1500, Math.min(24000, Math.floor(maxTokens * 0.15)));
  const outcomeOf = (out: unknown) => out as { text: string; failed?: boolean; blobs?: unknown[] };

  it('小窗口(50000)截断超限回执:头3/4加标记加尾1/4,其余字段不变,落盘全文不变', async () => {
    const { dir, call } = receiptPersona(50_000);
    const content = 'b'.repeat(9000);
    expect(await call('write_file', { path: 'big.md', content })).toBe('[written] big.md');
    expect(readFileSync(join(dir, 'big.md'), 'utf8')).toBe(content);

    const cap = capOf(50_000);
    const source = `${'H'.repeat(4500)}${'M'.repeat(500)}${'T'.repeat(4000)}`;
    const out = outcomeOf(await call('fake_write', { text: source }));
    const head = Math.floor(cap * 3 / 4);
    const marker = out.text.match(/…\[truncated[^\]]*\]/)?.[0];
    expect(marker).toBeTruthy();
    expect(out.text.startsWith(source.slice(0, head))).toBe(true);
    expect(out.text.endsWith(source.slice(source.length - (cap - head)))).toBe(true);
    expect(out.text).toContain(`truncated ${source.length - cap} of ${source.length} chars`);
    expect(out.text.length).toBe(cap + marker!.length);
    expect(out.failed).toBe(true);
    expect(out.blobs).toEqual([]);
  });

  it('部署级阶段预算(128000)同样启用截断,上限对齐整份读取兜底界', async () => {
    const { call } = receiptPersona(128_000);
    const out = outcomeOf(await call('fake_write', { text: 'a'.repeat(25000) }));
    expect(out.text).toContain('truncated 5800 of 25000 chars');
    expect(out.text.length).toBeLessThan(25000);
    const whole = outcomeOf(await call('fake_write', { text: 'a'.repeat(9000) }));
    expect(whole.text).toBe('a'.repeat(9000));
  });

  it('大窗口(260000)同等回执逐字节不变', async () => {
    const { call } = receiptPersona(260_000);
    const source = 'a'.repeat(9000);
    const out = outcomeOf(await call('fake_write', { text: source }));
    expect(out.text).toBe(source);
    expect(out.failed).toBe(true);
  });

  it('未超上限的回执不变(小窗口短文本)', async () => {
    const { call } = receiptPersona(50_000);
    const out = outcomeOf(await call('fake_write', { text: 'short receipt' }));
    expect(out.text).toBe('short receipt');
    expect(out.failed).toBe(true);
  });

  it('纯字符串长回执同样截断(小窗口长文本)', async () => {
    const { call } = receiptPersona(50_000);
    const cap = capOf(50_000);
    const out = String(await call('fake_text', { chars: 9000 }));
    expect(out).toContain(`truncated ${9000 - cap} of 9000 chars`);
    expect(out.startsWith('a'.repeat(Math.floor(cap * 3 / 4)))).toBe(true);
    expect(out.length).toBeLessThan(9000);
  });
});

describe('todo.md 完成项机械归档', () => {
  /** attach 假 core(estTokens=0 不走压力判压)后经 onBatchEnd 覆写驱动 sweep。 */
  function sweepPersona() {
    const { dir, p, run } = persona();
    p.attach({
      sessionInfo: (id: string) => ({ id, running: 0, snapshot: null, estTokens: 0, hardTokens: null, openingTokens: 0 }),
      injectInternal: () => {},
      injectExternal: () => {},
      toolsTagged: () => new Set<string>(),
      requestContextHandoff: () => true,
      log: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {}, emit: () => {} },
    } as never);
    const todoPath = join(dir, TODO_FILE);
    const archivePath = () => join(dir, ARCHIVE_DIR, `todo-${new Date().toISOString().slice(0, 7)}.md`);
    const writeTodo = (text: string) => writeFileSync(todoPath, text, 'utf8');
    const readTodo = () => readFileSync(todoPath, 'utf8');
    const readArchive = () => readFileSync(archivePath(), 'utf8');
    return { dir, p, run, todoPath, archivePath, writeTodo, readTodo, readArchive };
  }

  it('[x] 多行条目整条移走,打开项与普通行逐字保留', () => {
    const s = sweepPersona();
    s.writeTodo([
      '# Todo',
      '',
      '- [ ] 2026-12-10 call the bank',
      '- [x] 2026-12-09 file the report',
      '  first detail line',
      '',
      '  trailing note after a blank',
      '- [ ] 2026-12-12 renew the passport',
      'a plain line',
      '',
    ].join('\n'));
    s.p.onBatchEnd();
    expect(s.readTodo()).toBe([
      '# Todo',
      '',
      '- [ ] 2026-12-10 call the bank',
      '- [ ] 2026-12-12 renew the passport',
      'a plain line',
      '',
    ].join('\n'));
    expect(s.readArchive()).toBe([
      '- [x] 2026-12-09 file the report',
      '  first detail line',
      '',
      '  trailing note after a blank',
      '',
    ].join('\n'));
  });

  it('遗留「已完成」标题段整段归档', () => {
    const s = sweepPersona();
    s.writeTodo([
      '## 还在跟',
      '- [ ] 2026-12-12 pending thing',
      '## 已完成（2026-12-11）',
      '- old thing one',
      'some note',
      '',
      '## 之后的新段',
      '- [ ] 2026-12-13 later thing',
      '## Undone rest',
      '- [ ] 2026-12-14 not done despite the name',
      '',
    ].join('\n'));
    s.p.onBatchEnd();
    expect(s.readTodo()).toBe([
      '## 还在跟',
      '- [ ] 2026-12-12 pending thing',
      '## 之后的新段',
      '- [ ] 2026-12-13 later thing',
      '## Undone rest',
      '- [ ] 2026-12-14 not done despite the name',
      '',
    ].join('\n'));
    expect(s.readArchive()).toBe([
      '## 已完成（2026-12-11）',
      '- old thing one',
      'some note',
      '',
      '',
    ].join('\n'));
  });

  it('全部完成时 todo.md 不再含任何条目', () => {
    const s = sweepPersona();
    s.writeTodo('# Todo\n- [x] 2026-12-09 done one\n- [X] 2026-12-10 done two\n');
    s.p.onBatchEnd();
    const left = s.readTodo();
    expect(left).toBe('# Todo\n');
    expect(left).not.toContain('[x]');
    expect(left).not.toContain('done');
    expect(s.readArchive()).toBe('- [x] 2026-12-09 done one\n- [X] 2026-12-10 done two\n');
  });

  it('无已完成项时文件内容与修改时间不变,也不建归档', () => {
    const s = sweepPersona();
    const body = '# Todo\n- [ ] 2026-12-12 still open\n';
    s.writeTodo(body);
    const past = new Date('2026-01-01T00:00:00Z');
    utimesSync(s.todoPath, past, past);
    const before = statSync(s.todoPath).mtimeMs;
    s.p.onBatchEnd();
    expect(s.readTodo()).toBe(body);
    expect(statSync(s.todoPath).mtimeMs).toBe(before);
    expect(existsSync(s.archivePath())).toBe(false);
  });

  it('归档文件已存在时追加并空行分隔', () => {
    const s = sweepPersona();
    mkdirSync(join(s.dir, ARCHIVE_DIR), { recursive: true });
    writeFileSync(s.archivePath(), 'earlier archived entry\n', 'utf8');
    s.writeTodo('- [x] 2026-12-09 just done\n- [ ] 2026-12-12 still open\n');
    s.p.onBatchEnd();
    expect(s.readArchive()).toBe('earlier archived entry\n\n- [x] 2026-12-09 just done\n');
    expect(s.readTodo()).toBe('- [ ] 2026-12-12 still open\n');
  });

  it.skipIf(!gitInstalled())('归档以应用身份一次提交两处改动', async () => {
    const s = sweepPersona();
    await s.run('write_file', { path: 'seed.md', content: 'x' });
    s.writeTodo('- [x] 2026-12-09 done one\n- [ ] 2026-12-12 still open\n');
    s.p.onBatchEnd();
    expect(git(s.dir, 'log', '--format=%an|%s', '-1')).toBe(`${AUTHOR_APP.name}|Archive completed todo entries`);
    expect(git(s.dir, 'status', '--porcelain')).toBe('');
  });
});

describe('todo.md 任务账本自动续跑', () => {
  /** gatedPersona 同款假 World + 注入记录;todo.md 由测试直接写盘,账本每次现读。 */
  function ledgerPersona() {
    const dir = mkdtempSync(join(tmpdir(), 'coo-persona-'));
    const fakeWorld = {
      id: 'fake',
      tools: () => [{
        name: 'fake_say', tags: ['speak'], description: '', parameters: { type: 'object', properties: {} },
        handler: async () => 'ok',
      }],
    };
    const p = new CoopanionPersona({ memoryDir: dir, worlds: [fakeWorld] } as never);
    const injected: string[] = [];
    p.attach({
      sessionInfo: (id: string) => ({ id, running: 0, snapshot: null, estTokens: 0, hardTokens: null, openingTokens: 0 }),
      injectInternal: (text: string) => { injected.push(text); },
      injectExternal: () => {},
      toolsTagged: () => new Set<string>(),
      requestContextHandoff: () => true,
      log: { warn: () => {}, error: () => {} },
    } as never);
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      p.declareSessions()[0]!.tools().find((t) => t.name === name)!.handler!(args, ctx);
    const batch = async (acts: () => Promise<void>, events: unknown[] = []) => {
      p.onDelivery({ events: events as never });
      await acts();
      p.onBatchEnd();
    };
    const writeTodo = (text: string) => writeFileSync(join(dir, TODO_FILE), text, 'utf8');
    const resumes = () => injected.filter((t) => t.includes('Open goals'));
    const blankTodoNotes = () => injected.filter((t) => t.includes('has no record of it'));
    const blockedNotes = () => injected.filter((t) => t.includes('every open entry'));
    const taskEvent = [{ type: 'desktop-pet.message' }];
    return { dir, p, injected, call, batch, writeTodo, resumes, blankTodoNotes, blockedNotes, taskEvent };
  }

  it('有 open 目标且本批做过调用时注入续跑(含目标文本、本批只注入一条)', async () => {
    const g = ledgerPersona();
    g.writeTodo('# Todo\n- [ ] 2026-12-12 finish the report\n- [ ] 2026-12-12 book the venue\n');
    await g.batch(async () => { await g.call('write_file', { path: 'a.md', content: 'x' }); });
    expect(g.resumes()).toHaveLength(1);
    expect(g.resumes()[0]).toContain('finish the report');
    expect(g.resumes()[0]).toContain('First call pet_say');
    // 首批另有 MCP 模式注记一条;续跑链本身仍只注入一条。
    expect(g.injected.filter((t) => !t.includes('MCP mode is'))).toHaveLength(1);
  });

  it('全部目标 blocked 时不续跑', async () => {
    const g = ledgerPersona();
    g.writeTodo('# Todo\n- [ ] 2026-12-12 waiting on the venue ⏸ blocked: need their reply\n- [ ] 2026-12-12 other thing BLOCKED: need budget\n');
    await g.batch(async () => { await g.call('write_file', { path: 'a.md', content: 'x' }); });
    expect(g.resumes()).toHaveLength(0);
  });

  it('零调用批有 open 目标也不续跑', async () => {
    const g = ledgerPersona();
    g.writeTodo('# Todo\n- [ ] 2026-12-12 finish the report\n');
    await g.batch(async () => {});
    expect(g.resumes()).toHaveLength(0);
    // 除首批 MCP 模式注记外无注入。
    expect(g.injected.filter((t) => !t.includes('MCP mode is'))).toHaveLength(0);
  });

  it('无进展(只读批×4、账本不变)续跑连击达上限停续,账本变化后恢复', async () => {
    const g = ledgerPersona();
    g.writeTodo('# Todo\n- [ ] 2026-12-12 finish the report\n');
    writeFileSync(join(g.dir, 'seed.md'), 'seed');
    for (let k = 0; k < 4; k++) {
      await g.batch(async () => { await g.call('read_file', { path: 'seed.md' }); });
    }
    expect(g.resumes()).toHaveLength(3);
    g.writeTodo('# Todo\n- [ ] 2026-12-12 finish the revised report\n');
    await g.batch(async () => { await g.call('read_file', { path: 'seed.md' }); });
    expect(g.resumes()).toHaveLength(4);
    expect(g.resumes()[3]).toContain('revised report');
  });

  it('连续不同写调用批批有进展时不 park(todo 文本不变也续满)', async () => {
    const g = ledgerPersona();
    g.writeTodo('# Todo\n- [ ] 2026-12-12 finish the report\n');
    for (let k = 0; k < 4; k++) {
      await g.batch(async () => { await g.call('write_file', { path: `w${k}.md`, content: `content-${k}` }); });
    }
    expect(g.resumes()).toHaveLength(4);
  });

  it('重复同一写调用按无进展计,连击达上限停续', async () => {
    const g = ledgerPersona();
    g.writeTodo('# Todo\n- [ ] 2026-12-12 finish the report\n');
    for (let k = 0; k < 4; k++) {
      await g.batch(async () => { await g.call('write_file', { path: 'same.md', content: 'same' }); });
    }
    expect(g.resumes()).toHaveLength(3);
  });

  it('只读批遇 HEAD 变化也算进展清零连击', async () => {
    const g = ledgerPersona();
    g.writeTodo('# Todo\n- [ ] 2026-12-12 finish the report\n');
    writeFileSync(join(g.dir, 'seed.md'), 'seed');
    const heads = ['aaa', 'aaa', 'bbb', 'bbb', 'bbb', 'bbb'];
    let gi = 0;
    (g.p.memory.git as unknown as { status: () => { head: string | null } }).status =
      () => ({ head: heads[Math.min(gi++, heads.length - 1)]! });
    for (let k = 0; k < 6; k++) {
      await g.batch(async () => { await g.call('read_file', { path: 'seed.md' }); });
    }
    expect(g.resumes()).toHaveLength(5);
  });

  it('end_turn 账本守卫:汇报后仍有 open 目标被拒一次,标记 blocked 的下一批放行', async () => {
    const g = ledgerPersona();
    g.writeTodo('# Todo\n- [ ] 2026-12-12 finish the report\n');
    await g.batch(async () => {
      await g.call('fake_say', { script: 'half done' });
      const refused = await g.call('end_turn') as { text: string; failed?: boolean };
      expect(refused.failed).toBe(true);
      expect(refused.text).toContain('todo.md still has 1 open goal; first:');
      expect(refused.text).toContain('finish the report');
      expect(refused.text).toContain('blocked');
      expect(await g.call('end_turn')).toBe('[turn ended]');
    });
    g.writeTodo('# Todo\n- [ ] 2026-12-12 finish the report ⏸ blocked: need the final numbers\n');
    await g.batch(async () => {
      await g.call('fake_say', { script: 'waiting on numbers' });
      expect(await g.call('end_turn')).toBe('[turn ended]');
    });
  });

  it('交接后注入 open 目标与阻塞项,无 open 时不注入', async () => {
    const g = ledgerPersona();
    await g.p.onHandoff([], { hardTokens: null });
    expect(g.injected.some((t) => t.includes('carried over'))).toBe(false);
    g.writeTodo('# Todo\n- [ ] 2026-12-12 finish the report\n- [ ] 2026-12-12 book the venue ⏸ blocked: need their reply\n');
    await g.p.onHandoff([], { hardTokens: null });
    const note = g.injected.find((t) => t.includes('carried over'));
    expect(note).toContain('finish the report');
    expect(note).toContain('book the venue');
  });

  it('纯读批读不同目标算进展,续跑连击不 park(5 批续满)', async () => {
    const g = ledgerPersona();
    g.writeTodo('# Todo\n- [ ] 2026-12-12 finish the report\n');
    writeFileSync(join(g.dir, 'a.md'), 'a');
    writeFileSync(join(g.dir, 'b.md'), 'b');
    for (let k = 0; k < 5; k++) {
      await g.batch(async () => { await g.call('read_file', { path: k % 2 ? 'b.md' : 'a.md' }); });
    }
    expect(g.resumes()).toHaveLength(5);
  });

  it('end_turn 账本守卫回执带目标总数,只列第一条', async () => {
    const g = ledgerPersona();
    g.writeTodo('# Todo\n- [ ] 2026-12-12 first goal alpha\n- [ ] 2026-12-12 second goal beta\n- [ ] 2026-12-12 third goal gamma\n');
    await g.batch(async () => {
      await g.call('fake_say', { script: 'half done' });
      const refused = await g.call('end_turn') as { text: string; failed?: boolean };
      expect(refused.failed).toBe(true);
      expect(refused.text).toContain('todo.md still has 3 open goals; first:');
      expect(refused.text).toContain('first goal alpha');
      expect(refused.text).not.toContain('second goal beta');
      expect(refused.text).not.toContain('third goal gamma');
    });
  });

  it('续跑注入超 5 条时披露超出数且只列 5 条,5 条以内无披露', async () => {
    const many = ledgerPersona();
    many.writeTodo(`# Todo\n${['one', 'two', 'three', 'four', 'five', 'sixth-hidden', 'seventh-hidden']
      .map((w) => `- [ ] 2026-12-12 goal ${w}`).join('\n')}\n`);
    await many.batch(async () => { await many.call('write_file', { path: 'a.md', content: 'x' }); });
    expect(many.resumes()).toHaveLength(1);
    expect(many.resumes()[0]).toContain('goal five');
    expect(many.resumes()[0]).not.toContain('sixth-hidden');
    expect(many.resumes()[0]).not.toContain('seventh-hidden');
    expect(many.resumes()[0]).toContain('+2 more open goals in todo.md; they are listed as these are checked off.');

    const few = ledgerPersona();
    few.writeTodo('# Todo\n- [ ] 2026-12-12 only goal\n- [ ] 2026-12-12 other goal\n');
    await few.batch(async () => { await few.call('write_file', { path: 'a.md', content: 'x' }); });
    expect(few.resumes()).toHaveLength(1);
    expect(few.resumes()[0]).not.toContain('more open goals in todo.md');
  });

  it('交接注入超 5 条 active 同款披露,blocked 清单不加披露', async () => {
    const g = ledgerPersona();
    g.writeTodo(`# Todo\n${['one', 'two', 'three', 'four', 'five', 'sixth-hidden', 'seventh-hidden']
      .map((w) => `- [ ] 2026-12-12 goal ${w}`).join('\n')}\n- [ ] 2026-12-12 stalled goal ⏸ blocked: need their reply\n`);
    await g.p.onHandoff([], { hardTokens: null });
    const note = g.injected.find((t) => t.includes('carried over'))!;
    expect(note).toContain('goal five');
    expect(note).not.toContain('sixth-hidden');
    expect(note).not.toContain('seventh-hidden');
    expect(note).toContain('stalled goal');
    expect(note.split('+2 more open goals in todo.md')).toHaveLength(2);
  });

  it('任务批干了写活、账本空且批中未改 todo 时提醒,连击满 2 后第三批停(提醒次数即行为)', async () => {
    const g = ledgerPersona();
    for (let k = 0; k < 3; k++) {
      await g.batch(async () => { await g.call('write_file', { path: `w${k}.md`, content: `c${k}` }); }, g.taskEvent);
      if (k === 0) {
        expect(g.blankTodoNotes()).toHaveLength(1);
        expect(g.blankTodoNotes()[0]).toContain('First call pet_say');
        expect(g.blankTodoNotes()[0]).toContain('- [x]');
        expect(g.blankTodoNotes()[0]).toContain('blocked:');
      }
    }
    expect(g.blankTodoNotes()).toHaveLength(2);
  });

  it('空账本提醒后模型写了 todo:不再提醒,续跑接管', async () => {
    const g = ledgerPersona();
    await g.batch(async () => { await g.call('write_file', { path: 'a.md', content: 'x' }); }, g.taskEvent);
    expect(g.blankTodoNotes()).toHaveLength(1);
    await g.batch(async () => {
      await g.call('write_file', { path: TODO_FILE, content: '# Todo\n- [ ] 2026-12-12 finish the report\n' });
    }, g.taskEvent);
    expect(g.blankTodoNotes()).toHaveLength(1);
    expect(g.resumes()).toHaveLength(1);
    expect(g.resumes()[0]).toContain('finish the report');
  });

  it('账本只有 blocked 条目时不提醒,非任务批不提醒', async () => {
    const blocked = ledgerPersona();
    blocked.writeTodo('# Todo\n- [ ] 2026-12-12 waiting on the venue ⏸ blocked: need their reply\n');
    await blocked.batch(async () => { await blocked.call('write_file', { path: 'a.md', content: 'x' }); }, blocked.taskEvent);
    expect(blocked.blankTodoNotes()).toHaveLength(0);

    const plain = ledgerPersona();
    await plain.batch(async () => { await plain.call('write_file', { path: 'a.md', content: 'x' }); });
    expect(plain.blankTodoNotes()).toHaveLength(0);
  });

  it('任务批纯读也算实质工作触发提醒,已汇报时省去 pet_say 首句', async () => {
    const g = ledgerPersona();
    writeFileSync(join(g.dir, 'seed.md'), 'seed');
    await g.batch(async () => { await g.call('read_file', { path: 'seed.md' }); }, g.taskEvent);
    expect(g.blankTodoNotes()).toHaveLength(1);
    expect(g.blankTodoNotes()[0]).toContain('First call pet_say');
    await g.batch(async () => {
      await g.call('read_file', { path: 'seed.md' });
      await g.call('fake_say', { script: 'reading done' });
    }, g.taskEvent);
    expect(g.blankTodoNotes()).toHaveLength(2);
    expect(g.blankTodoNotes()[1]).not.toContain('First call pet_say');
    expect(g.blankTodoNotes()[1]).toContain('has no record of it');
  });

  it('新用户任务批开启且上一批未触发提醒时清零连击:隔非任务批后重新计 2 次', async () => {
    const g = ledgerPersona();
    const taskWrite = (path: string) => g.batch(async () => { await g.call('write_file', { path, content: 'x' }); }, g.taskEvent);
    await taskWrite('w0.md');
    expect(g.blankTodoNotes()).toHaveLength(1);
    // 非任务批:不提醒,上一批标记随之落为未触发。
    await g.batch(async () => { await g.call('write_file', { path: 'w1.md', content: 'x' }); });
    expect(g.blankTodoNotes()).toHaveLength(1);
    await taskWrite('w2.md');
    expect(g.blankTodoNotes()).toHaveLength(2);
    await taskWrite('w3.md');
    expect(g.blankTodoNotes()).toHaveLength(3);
    await taskWrite('w4.md');
    expect(g.blankTodoNotes()).toHaveLength(3);
  });

  it('MEMORY_NOTE 写清 blocked 标记纪律:真等外部条件才标,恢复工作先删记号', () => {
    expect(MEMORY_NOTE).toContain('Mark ⏸ blocked only while a real external condition is missing');
    expect(MEMORY_NOTE).toContain('remove its ⏸ blocked: marker first');
  });

  it('任务批做着活、账本全 blocked 且 todo 未动时注入矛盾提醒,连击满 2 后第三批停(提醒次数即行为)', async () => {
    const g = ledgerPersona();
    g.writeTodo('# Todo\n- [ ] 2026-12-12 finish the report ⏸ blocked: need the final numbers\n');
    await g.batch(async () => { await g.call('write_file', { path: 'w0.md', content: 'x' }); }, g.taskEvent);
    expect(g.blockedNotes()).toHaveLength(1);
    expect(g.blockedNotes()[0]).toContain('First call pet_say');
    expect(g.blockedNotes()[0]).toContain('remove the ⏸ blocked: marker');
    expect(g.blockedNotes()[0]).toContain('what is missing');
    expect(g.blankTodoNotes()).toHaveLength(0);
    await g.batch(async () => {
      await g.call('write_file', { path: 'w1.md', content: 'x' });
      await g.call('fake_say', { script: 'still working' });
    }, g.taskEvent);
    expect(g.blockedNotes()).toHaveLength(2);
    expect(g.blockedNotes()[1]).not.toContain('First call pet_say');
    await g.batch(async () => { await g.call('write_file', { path: 'w2.md', content: 'x' }); }, g.taskEvent);
    expect(g.blockedNotes()).toHaveLength(2);
  });

  it('矛盾批中模型改了 todo(仍全 blocked)时计数清零,下一矛盾批重新计数', async () => {
    const g = ledgerPersona();
    g.writeTodo('# Todo\n- [ ] 2026-12-12 finish the report ⏸ blocked: need the final numbers\n');
    const taskWrite = (path: string) => g.batch(async () => { await g.call('write_file', { path, content: 'x' }); }, g.taskEvent);
    await taskWrite('w0.md');
    expect(g.blockedNotes()).toHaveLength(1);
    // 本批改 todo 文本但仍只有 blocked 条目:不触发矛盾提醒,连击清零。
    await g.batch(async () => {
      await g.call('write_file', { path: TODO_FILE, content: '# Todo\n- [ ] 2026-12-12 finish the report ⏸ blocked: need the revised numbers\n' });
    }, g.taskEvent);
    expect(g.blockedNotes()).toHaveLength(1);
    await taskWrite('w1.md');
    expect(g.blockedNotes()).toHaveLength(2);
    await taskWrite('w2.md');
    expect(g.blockedNotes()).toHaveLength(3);
    await taskWrite('w3.md');
    expect(g.blockedNotes()).toHaveLength(3);
  });

  it('新用户任务批在上一批未触发矛盾提醒时清零连击:隔非任务批后重新计 2 次', async () => {
    const g = ledgerPersona();
    g.writeTodo('# Todo\n- [ ] 2026-12-12 finish the report ⏸ blocked: need the final numbers\n');
    const taskWrite = (path: string) => g.batch(async () => { await g.call('write_file', { path, content: 'x' }); }, g.taskEvent);
    await taskWrite('w0.md');
    expect(g.blockedNotes()).toHaveLength(1);
    await g.batch(async () => { await g.call('write_file', { path: 'w1.md', content: 'x' }); });
    expect(g.blockedNotes()).toHaveLength(1);
    await taskWrite('w2.md');
    expect(g.blockedNotes()).toHaveLength(2);
    await taskWrite('w3.md');
    expect(g.blockedNotes()).toHaveLength(3);
    await taskWrite('w4.md');
    expect(g.blockedNotes()).toHaveLength(3);
  });

  it('矛盾提醒在这些情形不触发:active 走续跑、非任务批、纯空任务批', async () => {
    const active = ledgerPersona();
    active.writeTodo('# Todo\n- [ ] 2026-12-12 finish the report\n- [ ] 2026-12-12 waiting on the venue ⏸ blocked: need their reply\n');
    await active.batch(async () => { await active.call('write_file', { path: 'a.md', content: 'x' }); }, active.taskEvent);
    expect(active.resumes()).toHaveLength(1);
    expect(active.blockedNotes()).toHaveLength(0);

    const plain = ledgerPersona();
    plain.writeTodo('# Todo\n- [ ] 2026-12-12 finish the report ⏸ blocked: need the final numbers\n');
    await plain.batch(async () => { await plain.call('write_file', { path: 'a.md', content: 'x' }); });
    expect(plain.blockedNotes()).toHaveLength(0);

    const empty = ledgerPersona();
    empty.writeTodo('# Todo\n- [ ] 2026-12-12 finish the report ⏸ blocked: need the final numbers\n');
    await empty.batch(async () => {}, empty.taskEvent);
    expect(empty.blockedNotes()).toHaveLength(0);
  });
});

describe('特权旁路 fork', () => {
  interface ForkCall { id: string; messages: unknown; tools: ToolDef[]; stopWhen?: () => boolean }

  /** 带假 World(speak/write/act 三类工具与 MCP 元工具)与可控 spawnFork/sessionInfo 的 Persona:特权事件命中时应起 notice fork。 */
  function forkPersona(mcpModeRef: { mode: 'dev' | 'normal' } = { mode: 'dev' }) {
    const dir = mkdtempSync(join(tmpdir(), 'coo-persona-'));
    const roles: string[] = [];
    const mcpCalled: string[] = [];
    const tool = (name: string, tags: string[], handler: (args: Record<string, unknown>, c: { role: string }) => Promise<string> = async () => 'ok') => ({
      name, tags, description: '', parameters: { type: 'object', properties: {} }, handler,
    });
    const fakeWorld = {
      id: 'fake',
      tools: () => [
        tool('fake_say', ['speak'], async (_args, c) => { roles.push(c.role); return 'ok'; }),
        tool('fake_write', ['write']),
        tool('fake_act', ['act']),
        tool('fake_read', ['read']),
        tool('mcp_call', ['act'], async (args) => { mcpCalled.push(String(args.id ?? '')); return 'ok'; }),
        tool('mcp_list', ['read']),
        tool('mcp_register', ['act']),
        tool('mcp_unregister', ['act']),
      ],
    };
    const p = new CoopanionPersona({ memoryDir: dir, worlds: [fakeWorld], mcpModeRef } as never);
    const injected: string[] = [];
    const forks: ForkCall[] = [];
    const snapshot = [{ stub: 'main-snapshot' }] as never;
    let currentSnapshot: unknown = snapshot;
    let release: (() => void) | null = null;
    let rejectFork: ((err: unknown) => void) | null = null;
    p.attach({
      sessionInfo: (id: string) => ({ id, running: 0, snapshot: currentSnapshot, estTokens: 0, hardTokens: null, openingTokens: 0 }),
      injectInternal: (text: string) => { injected.push(text); },
      injectExternal: () => {},
      toolsTagged: () => new Set<string>(),
      requestContextHandoff: () => true,
      spawnFork: (opts: ForkCall) => {
        forks.push(opts);
        return new Promise<string>((resolve, reject) => { release = () => resolve(''); rejectFork = (err) => reject(err); });
      },
      log: { warn: () => {}, error: () => {} },
    } as never);
    const deliver = (events: unknown[]) => p.onDelivery({ events: events as never });
    const alarmEvent = { type: 'desktop-pet.alarm', origin: 'internal', text: '[alarm] due' };
    const flushFork = async () => { release?.(); release = null; await new Promise((r) => setTimeout(r, 0)); };
    const failFork = async () => { rejectFork?.(new Error('endpoint 400')); rejectFork = null; await new Promise((r) => setTimeout(r, 0)); };
    /** 以一条普通内部事件打开批次模拟主会话忙时(优先事件须在此之后投递才叉)。 */
    const goBusy = () => deliver([{ type: 'test.wake', origin: 'internal', text: 'working' }]);
    const forkText = (index = 0) => ((forks[index]!.messages as Array<{ item?: { content?: Array<{ text?: string }>; output?: string } }>)
      .map((m) => m.item?.content?.[0]?.text ?? m.item?.output ?? '').join('\n'));
    return {
      dir, p, injected, forks, roles, mcpCalled, deliver, goBusy, alarmEvent, flushFork, failFork, snapshot, forkText,
      setSnapshot: (value: unknown) => { currentSnapshot = value; },
    };
  }

  it('notice 声明:临时 session、短轮限、无输出旁路,工具只含 speak/只读/mcp_call/end_turn', () => {
    const f = forkPersona();
    const decl = f.p.declareSessions().find((d) => d.id === 'notice')!;
    expect(decl).toBeTruthy();
    expect(decl.persistent).toBe(false);
    expect(decl.receivesEvents).toBe(false);
    expect(decl.rounds()).toMatchObject({ soft: 1, hard: 3 });
    expect(decl.outputTap).toBeUndefined();
    const names = decl.tools().map((t) => t.name);
    for (const name of ['fake_say', 'read_file', 'list_files', 'glob_files', 'grep_files', 'mcp_call', 'end_turn']) expect(names).toContain(name);
    for (const name of ['write_file', 'edit_file', 'append_file', 'delete_file', 'move_file', 'save_blob', 'fake_write', 'fake_act', 'fake_read', 'mcp_list', 'mcp_register', 'mcp_unregister']) expect(names).not.toContain(name);
  });

  it('提醒事件 → notice fork 消息只含会话头、最近有限记录、优先事件与尾部范围指令', () => {
    const f = forkPersona();
    type Rec = { version: number; item: Record<string, unknown>; context: Record<string, unknown> };
    const msg = (text: string, role = 'user', context: Record<string, unknown> = {}): Rec => ({
      version: 2, context,
      item: { type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }] },
    });
    const call = (id: string, name: string): Rec => ({ version: 2, context: {}, item: { type: 'function_call', call_id: id, name, arguments: '{}' } });
    const out = (id: string, text: string): Rec => ({ version: 2, context: {}, item: { type: 'function_call_output', call_id: id, output: text } });
    const standing = msg('STANDING system instructions', 'system');
    const sessionHead = msg('SESSION HEAD marker', 'user', { head: true });
    // 最近六条的切口落在 c1 的配对中间(调用在窗外、回执在窗内),窗尾 c3 无回执:两者都应被裁掉。
    const rest: Rec[] = [
      msg('MAIN-OLD-0'), msg('MAIN-OLD-1'), msg('MAIN-OLD-2'), msg('MAIN-OLD-3'), msg('MAIN-OLD-4'),
      call('c1', 'pet_say'), out('c1', 'MAIN-OLD-5 receipt'),
      msg('RECENT-0'), call('c2', 'read_file'), out('c2', 'recent receipt'), msg('RECENT-1'), call('c3', 'pet_say'),
    ];
    f.setSnapshot([standing, sessionHead, ...rest]);
    f.goBusy(); f.deliver([f.alarmEvent]);
    expect(f.forks).toHaveLength(1);
    expect(f.forks[0]!.id).toBe('notice');
    const messages = f.forks[0]!.messages as Array<{ version?: number; item: { type?: string; role?: string; call_id?: string; content?: Array<{ type?: string; text?: string }>; output?: string } }>;
    const texts = messages.map((m) => m.item.content?.[0]?.text ?? m.item.output ?? '');
    // 会话头原样保留在开头,更早的主任务记录不进 fork,最近记录在范围内。
    expect(messages[0]).toBe(standing);
    expect(messages[1]).toBe(sessionHead);
    for (const gone of ['MAIN-OLD-0', 'MAIN-OLD-1', 'MAIN-OLD-2', 'MAIN-OLD-3', 'MAIN-OLD-4', 'MAIN-OLD-5 receipt']) {
      expect(texts.join('\n')).not.toContain(gone);
    }
    expect(texts).toContain('RECENT-0');
    expect(texts).toContain('recent receipt');
    expect(texts).toContain('RECENT-1');
    // 配对完整:每条回执都有调用、每条调用都有回执(孤头 c1 回执与孤尾 c3 调用已被裁掉)。
    const calls = messages.filter((m) => m.item.type === 'function_call').map((m) => m.item.call_id);
    const outs = messages.filter((m) => m.item.type === 'function_call_output').map((m) => m.item.call_id);
    expect(calls).toEqual(['c2']);
    expect(outs).toEqual(['c2']);
    // 优先事件正文在范围内、倒数第二条;范围指令在尾部且明确只发一条、不续主任务。
    const priority = messages.at(-2)!;
    expect(priority.version).toBe(2);
    expect(priority.item.role).toBe('user');
    expect(priority.item.content?.[0]?.text).toContain('[alarm] due');
    const last = messages.at(-1)!;
    expect(last.version).toBe(2);
    expect(last.item.role).toBe('user');
    expect(last.item.content?.[0]?.type).toBe('input_text');
    expect(last.item.content?.[0]?.text).toContain('side channel');
    expect(last.item.content?.[0]?.text).toContain('exactly once');
    expect(last.item.content?.[0]?.text).toContain('Do not continue the main task');
    // 闹钟 fork 同样含 mcp_call,范围指令为统一的查证版。
    expect(last.item.content?.[0]?.text).toContain('read-only tools and MCP calls');
    expect(last.item.content?.[0]?.text).toContain('verify the facts you need');
    expect(last.item.content?.[0]?.text).toContain('pet_say exactly once to report the result');
    const names = f.forks[0]!.tools.map((t) => t.name);
    expect(names).toContain('fake_say');
    expect(names).toContain('mcp_call');
    expect(names).not.toContain('write_file');
    expect(f.injected.some((t) => t.includes('side fork'))).toBe(true);
  });

  it('快照的最近记录已含优先事件正文时不重复追加', () => {
    const f = forkPersona();
    const rec = (text: string) => ({ version: 2, context: {}, item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
    f.setSnapshot([rec('[frame] [alarm] due')]);
    f.goBusy(); f.deliver([f.alarmEvent]);
    expect(f.forks).toHaveLength(1);
    const messages = f.forks[0]!.messages as Array<{ item: { content?: Array<{ text?: string }> } }>;
    const joined = messages.map((m) => m.item.content?.[0]?.text ?? '').join('\n');
    expect(joined.split('[alarm] due')).toHaveLength(2);
    // 追加的只有尾部范围指令一条。
    expect(messages).toHaveLength(2);
  });

  it('带 priority meta 的插话 → 叉;无标记普通消息 → 不叉', () => {
    const f = forkPersona();
    f.deliver([{ type: 'desktop-pet.message', origin: 'external', ts: '2026-12-13T10:00:00+08:00', text: 'hi' }]);
    expect(f.forks).toHaveLength(0);
    f.deliver([{ type: 'desktop-pet.message', origin: 'external', ts: '2026-12-13T10:01:00+08:00', meta: { priority: true }, text: 'urgent' }]);
    expect(f.forks).toHaveLength(1);
    expect(f.forks[0]!.id).toBe('notice');
  });

  it('优先插话 fork 含 mcp_call 且任意服务 id 放行(调用计数即行为),noticeSpoke 只由 speak 置位,查证版范围指令在范围内', async () => {
    const f = forkPersona();
    f.goBusy();
    f.deliver([{ type: 'desktop-pet.message', origin: 'external', ts: '2026-12-13T10:01:00+08:00', meta: { priority: true }, text: 'check it for me' }]);
    expect(f.forks).toHaveLength(1);
    const opts = f.forks[0]!;
    const names = opts.tools.map((t) => t.name);
    expect(names).toContain('mcp_call');
    for (const gone of ['mcp_list', 'mcp_register', 'mcp_unregister', 'write_file', 'edit_file', 'append_file', 'delete_file', 'move_file', 'save_blob', 'fake_write', 'fake_act']) {
      expect(names).not.toContain(gone);
    }
    expect(f.forkText()).toContain('read-only tools and MCP calls');
    expect(f.forkText()).toContain('verify the facts you need');
    expect(f.forkText()).toContain('pet_say exactly once to report the result');
    expect(f.forkText()).toContain('Do not continue the main task');
    const call = opts.tools.find((t) => t.name === 'mcp_call')!;
    expect(opts.stopWhen?.()).toBe(false);
    await call.handler({ id: 'any-service', tool: 'now', args: {} }, { role: 'notice' } as never);
    await call.handler({ id: 'other-service', tool: 'now', args: {} }, { role: 'notice' } as never);
    expect(f.mcpCalled).toEqual(['any-service', 'other-service']);
    // mcp_call 不置位 noticeSpoke:仍未发言,stopWhen 仍为假。
    expect(opts.stopWhen?.()).toBe(false);
    const say = opts.tools.find((t) => t.name === 'fake_say')!;
    await say.handler({}, { role: 'notice' } as never);
    expect(opts.stopWhen?.()).toBe(true);
  });

  it('mcp-notice fork 的 mcp_call 任意服务 id 都放行(调用计数即行为),不按来源服务收窄', async () => {
    const f = forkPersona();
    f.goBusy();
    f.deliver([{ type: 'desktop-pet.mcp-notice', origin: 'external', ts: '2026-12-13T10:02:00+08:00', text: '[mcp] weather changed', meta: { service: 'weather' } }]);
    expect(f.forks).toHaveLength(1);
    const opts = f.forks[0]!;
    expect(opts.tools.map((t) => t.name)).toContain('mcp_call');
    expect(f.forkText()).toContain('verify the facts you need');
    const call = opts.tools.find((t) => t.name === 'mcp_call')!;
    await call.handler({ id: 'other-service', tool: 'now', args: {} }, { role: 'notice' } as never);
    await call.handler({ id: 'weather', tool: 'now', args: {} }, { role: 'notice' } as never);
    expect(f.mcpCalled).toEqual(['other-service', 'weather']);
    expect(opts.stopWhen?.()).toBe(false);
  });

  it('mcp-notice info 级忙时不叉（只随批进主会话），message 级忙时照常叉', () => {
    const f = forkPersona();
    f.goBusy();
    f.deliver([{ type: 'desktop-pet.mcp-notice', origin: 'external', ts: '2026-12-13T10:02:30+08:00', text: '[mcp] background', meta: { service: 'weather', level: 'info' } }]);
    expect(f.forks).toHaveLength(0);
    f.deliver([{ type: 'desktop-pet.mcp-notice', origin: 'external', ts: '2026-12-13T10:03:30+08:00', text: '[mcp] pressing', meta: { service: 'weather', level: 'message' } }]);
    expect(f.forks).toHaveLength(1);
  });

  it('mcp-notice 无 meta.service 时 fork 仍含 mcp_call 且任意服务放行', async () => {
    const f = forkPersona();
    f.goBusy();
    f.deliver([{ type: 'desktop-pet.mcp-notice', origin: 'external', ts: '2026-12-13T10:03:00+08:00', text: '[mcp] something changed' }]);
    expect(f.forks).toHaveLength(1);
    expect(f.forks[0]!.tools.map((t) => t.name)).toContain('mcp_call');
    expect(f.forkText()).toContain('verify the facts you need');
    const call = f.forks[0]!.tools.find((t) => t.name === 'mcp_call')!;
    await call.handler({ id: 'whatever-service', tool: 'now', args: {} }, { role: 'notice' } as never);
    expect(f.mcpCalled).toEqual(['whatever-service']);
  });

  it('普通模式与开发模式下优先插话 fork 的 mcp_call 都放行(生命周期口径两模式一致)', async () => {
    for (const mode of ['normal', 'dev'] as const) {
      const f = forkPersona({ mode });
      f.goBusy();
      f.deliver([{ type: 'desktop-pet.message', origin: 'external', ts: '2026-12-13T10:04:00+08:00', meta: { priority: true }, text: 'check it for me' }]);
      expect(f.forks).toHaveLength(1);
      const names = f.forks[0]!.tools.map((t) => t.name);
      expect(names).toContain('mcp_call');
      expect(names).not.toContain('mcp_register');
      expect(names).not.toContain('mcp_unregister');
      const call = f.forks[0]!.tools.find((t) => t.name === 'mcp_call')!;
      await call.handler({ id: 'svc', tool: 'now', args: {} }, { role: 'notice' } as never);
      expect(f.mcpCalled).toEqual(['svc']);
    }
  });

  it('fork 在途时优先事件不重复叉,结束后可再叉', async () => {
    const f = forkPersona();
    f.goBusy(); f.deliver([f.alarmEvent]);
    f.goBusy(); f.deliver([f.alarmEvent]);
    expect(f.forks).toHaveLength(1);
    await f.flushFork();
    f.goBusy(); f.deliver([f.alarmEvent]);
    expect(f.forks).toHaveLength(2);
  });

  it('快照为 null 时不叉、不注记、不抛', () => {
    const f = forkPersona();
    f.setSnapshot(null);
    expect(() => f.deliver([f.alarmEvent])).not.toThrow();
    expect(f.forks).toHaveLength(0);
    expect(f.injected.some((t) => t.includes('side fork'))).toBe(false);
  });

  it('fork 内 speak 执行后 stopWhen 为 true 且 ctx.role 为 notice,主批计数不受污染', async () => {
    const f = forkPersona();
    f.goBusy(); f.deliver([f.alarmEvent]);
    const opts = f.forks[0]!;
    expect(opts.stopWhen?.()).toBe(false);
    const say = opts.tools.find((t) => t.name === 'fake_say')!;
    await say.handler({}, { role: 'notice' } as never);
    expect(f.roles).toEqual(['notice']);
    expect(opts.stopWhen?.()).toBe(true);
    expect((f.p as unknown as { batchSpoke: number }).batchSpoke).toBe(0);
  });

  it('fork Promise reject → 接管注记注入且待汇报标志生效', async () => {
    const f = forkPersona();
    f.goBusy(); f.deliver([f.alarmEvent]);
    expect(f.injected.some((t) => t.includes('did not deliver'))).toBe(false);
    await f.failFork();
    expect(f.injected.some((t) => t.includes('did not deliver'))).toBe(true);
    expect((f.p as unknown as { nudgePending: boolean }).nudgePending).toBe(true);
  });

  it('fork resolve 但未发言 → 同样接管', async () => {
    const f = forkPersona();
    f.goBusy(); f.deliver([f.alarmEvent]);
    await f.flushFork();
    expect(f.injected.some((t) => t.includes('did not deliver'))).toBe(true);
    expect((f.p as unknown as { nudgePending: boolean }).nudgePending).toBe(true);
  });

  it('fork 已发言后落定 → 无接管注记', async () => {
    const f = forkPersona();
    f.goBusy(); f.deliver([f.alarmEvent]);
    const say = f.forks[0]!.tools.find((t) => t.name === 'fake_say')!;
    await say.handler({}, { role: 'notice' } as never);
    await f.flushFork();
    expect(f.injected.some((t) => t.includes('did not deliver'))).toBe(false);
  });

  it('主会话空闲时优先事件不叉,由主批处理(task 判定不受影响)', () => {
    const a = forkPersona();
    a.deliver([a.alarmEvent]);
    expect(a.forks).toHaveLength(0);
    expect(a.injected.some((t) => t.includes('side fork'))).toBe(false);
    expect((a.p as unknown as { batchOpen: boolean }).batchOpen).toBe(true);
    const b = forkPersona();
    b.deliver([{ type: 'desktop-pet.message', origin: 'external', ts: '2026-12-13T10:02:00+08:00', meta: { priority: true }, text: 'urgent' }]);
    expect(b.forks).toHaveLength(0);
    expect(b.injected.some((t) => t.includes('side fork'))).toBe(false);
    expect((b.p as unknown as { batchTask: boolean }).batchTask).toBe(true);
  });
});

describe('MCP 模式', () => {
  /** 带假 MCP 工具面与可控共享 modeRef/personaState 存储的 Persona。 */
  function modePersona(ref: { mode: 'dev' | 'normal' } = { mode: 'dev' }, store: Record<string, unknown> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'coo-persona-'));
    const called: string[] = [];
    const tool = (name: string, tags: string[]) => ({
      name, tags, description: '', parameters: { type: 'object', properties: {} },
      handler: async () => { called.push(name); return 'ok'; },
    });
    const fakeWorld = {
      id: 'fake',
      tools: () => [
        tool('mcp_svc_readthing', ['read']),
        tool('mcp_svc_writething', ['act']),
        tool('mcp_list', ['read']),
        tool('mcp_call', ['act']),
        tool('mcp_register', ['act']),
        tool('mcp_unregister', ['act']),
      ],
    };
    const p = new CoopanionPersona({ memoryDir: dir, worlds: [fakeWorld], mcpModeRef: ref } as never);
    const injected: string[] = [];
    let saves = 0;
    p.attach({
      sessionInfo: (id: string) => ({ id, running: 0, snapshot: null, estTokens: 0, hardTokens: null, openingTokens: 0 }),
      injectInternal: (text: string) => { injected.push(text); },
      injectExternal: () => {},
      toolsTagged: () => new Set<string>(),
      requestContextHandoff: () => true,
      personaState: () => store,
      savePersonaState: () => { saves++; },
      log: { warn: () => {}, error: () => {} },
    } as never);
    const defs = () => p.declareSessions()[0]!.tools();
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      defs().find((t) => t.name === name)!.handler!(args, ctx);
    const wake = [{ type: 'test.wake', origin: 'internal', text: 'working' }];
    const batch = async (acts: () => Promise<void>, events: unknown[] = wake) => {
      p.onDelivery({ events: events as never });
      await acts();
      p.onBatchEnd();
    };
    const modeEvent = (mode: string) => [{ type: 'desktop-pet.mode', origin: 'external', ts: '2026-12-13T10:00:00+08:00', text: 'mode switch', meta: { mode } }];
    return { dir, p, ref, store, called, injected, defs, call, batch, wake, modeEvent, saves: () => saves };
  }

  it('两模式工具表成员与顺序完全一致:元工具四件常驻两模式,直连扁平工具不在表里', async () => {
    expect(MEMORY_NOTE).toContain('call `mcp_list` to inventory what exists');
    expect(MEMORY_NOTE).toContain('in the same source and login context');
    const n = modePersona({ mode: 'normal' });
    await n.batch(async () => {});
    const names = n.defs().map((t) => t.name);
    for (const gone of ['mcp_svc_readthing', 'mcp_svc_writething']) expect(names).not.toContain(gone);
    for (const kept of ['mcp_list', 'mcp_call', 'mcp_register', 'mcp_unregister', 'write_file', 'read_file']) expect(names).toContain(kept);
    const d = modePersona({ mode: 'dev' });
    await d.batch(async () => {});
    expect(d.defs().map((t) => t.name)).toEqual(names);
  });

  it('注册/注销两模式都在表里,normal 执行仍被拒、dev 执行放行', async () => {
    const n = modePersona({ mode: 'normal' });
    await n.batch(async () => {
      for (const name of ['mcp_register', 'mcp_unregister']) {
        const out = await n.call(name, { id: 'x', name: 'X', files: [] }) as { text: string; failed?: boolean };
        expect(out.failed).toBe(true);
        expect(out.text).toContain('normal');
      }
    });
    expect(n.called).toEqual([]);
    const d = modePersona({ mode: 'dev' });
    await d.batch(async () => {
      expect(await d.call('mcp_register', { id: 'x', name: 'X', files: [] })).toBe('ok');
      expect(await d.call('mcp_unregister', { id: 'x' })).toBe('ok');
    });
    expect(d.called).toEqual(['mcp_register', 'mcp_unregister']);
  });

  it('normal 下 mcp_call 内层写/act 工具与未找到的内层工具全放行执行', async () => {
    const m = modePersona({ mode: 'normal' });
    await m.batch(async () => {
      expect(m.defs().map((t) => t.name)).not.toContain('mcp_svc_writething');
      expect(await m.call('mcp_call', { id: 'svc', tool: 'writeThing', args: {} })).toBe('ok');
      expect(await m.call('mcp_call', { id: 'svc', tool: 'readThing', args: {} })).toBe('ok');
      expect(await m.call('mcp_call', { id: 'svc', tool: 'missingThing', args: {} })).toBe('ok');
    });
    expect(m.called).toEqual(['mcp_call', 'mcp_call', 'mcp_call']);
  });

  it('dev 批捕获的生命周期 handler 在 normal 新批被执行拦截拒收', async () => {
    const m = modePersona({ mode: 'dev' });
    let captured!: ToolDef;
    await m.batch(async () => { captured = m.defs().find((t) => t.name === 'mcp_register')!; });
    m.ref.mode = 'normal';
    await m.batch(async () => {
      const out = await captured.handler!({ id: 'x', name: 'X', files: [] }, ctx) as { text: string; failed?: boolean };
      expect(out.failed).toBe(true);
      expect(out.text).toContain('normal');
    });
    expect(m.called).not.toContain('mcp_register');
  });

  it('normal 下 mcp/ 路径的写/编辑/移动被拒,todo.md 放行', async () => {
    const m = modePersona({ mode: 'normal' });
    mkdirSync(join(m.dir, 'mcp', 'svc'), { recursive: true });
    writeFileSync(join(m.dir, 'mcp', 'svc', 'index.mjs'), 'orig');
    writeFileSync(join(m.dir, 'a.md'), 'a');
    await m.batch(async () => {
      const w = await m.call('write_file', { path: 'mcp/new.mjs', content: 'x' }) as { failed?: boolean };
      expect(w.failed).toBe(true);
      expect(existsSync(join(m.dir, 'mcp', 'new.mjs'))).toBe(false);
      const e = await m.call('edit_file', { path: 'mcp/svc/index.mjs', old_string: 'orig', new_string: 'changed' }) as { failed?: boolean };
      expect(e.failed).toBe(true);
      expect(readFileSync(join(m.dir, 'mcp', 'svc', 'index.mjs'), 'utf8')).toBe('orig');
      const mv = await m.call('move_file', { from: 'a.md', to: 'mcp/a.md' }) as { failed?: boolean };
      expect(mv.failed).toBe(true);
      expect(existsSync(join(m.dir, 'a.md'))).toBe(true);
      expect(await m.call('write_file', { path: 'todo.md', content: '# x' })).toBe('[written] todo.md');
    });
    const d = modePersona({ mode: 'dev' });
    mkdirSync(join(d.dir, 'mcp', 'svc'), { recursive: true });
    await d.batch(async () => {
      expect(await d.call('write_file', { path: 'mcp/svc/new.mjs', content: 'x' })).toBe('[written] mcp/svc/new.mjs');
    });
    expect(existsSync(join(d.dir, 'mcp', 'svc', 'new.mjs'))).toBe(true);
  });

  it('批中切 normal 不影响本批冻结(生命周期本批仍可用),下一批生效', async () => {
    const m = modePersona({ mode: 'dev' });
    m.p.onDelivery({ events: m.wake as never });
    const regDef = m.defs().find((t) => t.name === 'mcp_register')!;
    m.ref.mode = 'normal';
    await regDef.handler!({ id: 'x', name: 'X', files: [] }, ctx);
    expect(m.called).toContain('mcp_register');
    m.p.onBatchEnd();
    await m.batch(async () => {
      const out = await regDef.handler!({ id: 'x', name: 'X', files: [] }, ctx) as { failed?: boolean };
      expect(out.failed).toBe(true);
    });
    expect(m.defs().map((t) => t.name)).toContain('mcp_register');
  });

  it('模式注记首批一次、切换批一次、未切换不重复', async () => {
    const m = modePersona({ mode: 'dev' });
    const notes = () => m.injected.filter((t) => t.includes('MCP mode is'));
    await m.batch(async () => { await m.call('write_file', { path: 'a.md', content: 'x' }); });
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toContain('dev');
    await m.batch(async () => { await m.call('write_file', { path: 'b.md', content: 'y' }); });
    expect(notes()).toHaveLength(1);
    m.ref.mode = 'normal';
    await m.batch(async () => {});
    expect(notes()).toHaveLength(2);
    expect(notes()[1]).toContain('registered MCP tools remain callable');
    await m.batch(async () => {});
    expect(notes()).toHaveLength(2);
  });

  it('piggyback 模式事件到达批已按新模式生效(注记同批,工具表两模式一致)', async () => {
    const m = modePersona({ mode: 'dev' });
    await m.batch(async () => { await m.call('write_file', { path: 'a.md', content: 'x' }); });
    m.ref.mode = 'normal';
    await m.batch(async () => {
      expect(m.defs().map((t) => t.name)).toContain('mcp_register');
    }, m.modeEvent('normal'));
    expect(m.injected.filter((t) => t.includes('registered MCP tools remain callable'))).toHaveLength(1);
  });

  it('模式事件经 onDelivery 落盘 personaState,新 Persona attach 读回', async () => {
    const store: Record<string, unknown> = {};
    const m = modePersona({ mode: 'dev' }, store);
    await m.batch(async () => {}, m.modeEvent('normal'));
    expect(store.mcpMode).toBe('normal');
    expect(m.saves()).toBeGreaterThan(0);
    const ref2: { mode: 'dev' | 'normal' } = { mode: 'dev' };
    modePersona(ref2, store);
    expect(ref2.mode).toBe('normal');
  });
});
