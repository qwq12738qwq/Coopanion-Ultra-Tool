import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ToolDef } from 'cortico/core/types.ts';
import { CORMINI_CONTEXT_DEFAULTS, Cormini } from '../vendor/cortico/bots/cormini/persona/persona.ts';
import { gitInstalled } from '../vendor/cortico/bots/cormini/persona/workspaceGit.ts';
import { ARCHIVE_DIR, AUTHOR_COO, PARTNER_DIR, PARTNER_FILE, PARTNER_NOTE, SNAPSHOT_TAG, arrangePartner, coopanionPersona, deliveryLine, lastUserInstruction } from '../core/persona.ts';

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
    p.snapshot('1.0.0');
    // a blob committed before blobs/ was ignored, and a change made while the app was not running
    mkdirSync(join(dir, 'blobs'));
    writeFileSync(join(dir, 'blobs', 'cat.png'), 'png');
    git(dir, 'add', '-f', 'blobs/cat.png');
    git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'blob');
    writeFileSync(join(dir, 'hand-edit.md'), 'edited by hand');
    p.snapshot('1.0.1');
    expect(git(dir, 'tag', '--list')).toContain(SNAPSHOT_TAG('1.0.1'));
    expect(git(dir, 'ls-files')).not.toContain('blobs/cat.png');
    expect(readFileSync(join(dir, 'blobs', 'cat.png'), 'utf8')).toBe('png');
    expect(git(dir, 'show', `${SNAPSHOT_TAG('1.0.1')}:hand-edit.md`)).toBe('edited by hand');
    // the same version again commits what changed since and makes no second tag
    writeFileSync(join(dir, 'hand-edit.md'), 'again');
    p.snapshot('1.0.1');
    expect(git(dir, 'tag', '--list').split('\n').filter((t) => t === SNAPSHOT_TAG('1.0.1'))).toHaveLength(1);
    expect(git(dir, 'status', '--porcelain')).toBe('');
  });

  it('keeps the MCP services out of the repository, also one committed before', async () => {
    const { dir, p } = persona();
    p.snapshot('1.0.0');
    const service = join(dir, 'mcp', 'weather', 'index.mjs');
    mkdirSync(dirname(service), { recursive: true });
    writeFileSync(service, 'export const a = 1;\n');
    expect(git(dir, 'status', '--porcelain', '--', 'mcp')).toBe('');
    // a workspace that had one in the repository before the directory was ignored
    git(dir, 'add', '-f', 'mcp/weather/index.mjs');
    git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'service');
    p.snapshot('1.0.1');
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

  it.skipIf(!gitInstalled())('commits the arranging after the start tag, so the tag keeps the workspace as it was', () => {
    const { dir, p } = persona();
    writeFileSync(join(dir, PARTNER_DIR), 'old notes');
    p.snapshot('2.0.0');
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

  it('交接后只保留最近 3 份交接笔记,刚写的那份在内', async () => {
    const { dir, p } = persona();
    const handoffs = join(dir, 'handoffs');
    mkdirSync(handoffs, { recursive: true });
    for (let k = 1; k <= 12; k++) {
      const file = join(handoffs, `old-${String(k).padStart(2, '0')}.md`);
      writeFileSync(file, `note ${k}`);
      const when = new Date(Date.UTC(2026, 0, k, 12, 0, 0));
      utimesSync(file, when, when);
    }
    attachFake(p, []);
    await p.onHandoff([], { hardTokens: null });
    const names = readdirSync(handoffs);
    expect(names).toHaveLength(3);
    const fresh = (p as unknown as { lastHandoffFile: string }).lastHandoffFile.split('/').pop();
    expect(names).toContain(fresh);
    expect(existsSync(join(handoffs, 'old-01.md'))).toBe(false);
    expect(existsSync(join(handoffs, 'old-10.md'))).toBe(false);
    expect(existsSync(join(handoffs, 'old-11.md'))).toBe(true);
    expect(existsSync(join(handoffs, 'old-12.md'))).toBe(true);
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

  it('只读不触发,收到用户消息且没回答则触发', async () => {
    const g = gatedPersona();
    writeFileSync(join(g.dir, 'a.md'), 'x');
    await g.batch(async () => { await g.call('read_file', { path: 'a.md' }); });
    expect(g.reminders()).toHaveLength(0);
    await g.batch(async () => { await g.call('read_file', { path: 'a.md' }); }, [{ type: 'desktop-pet.message' }]);
    expect(g.reminders()).toHaveLength(1);
    expect(g.reminders()[0]).toContain('said nothing back');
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

  const capOf = (maxTokens: number) => Math.max(1500, Math.min(8000, Math.floor(maxTokens * 3 * 0.75 / 16)));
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

  it('部署级阶段预算(128000)同样启用截断', async () => {
    const { call } = receiptPersona(128_000);
    const out = outcomeOf(await call('fake_write', { text: 'a'.repeat(9000) }));
    expect(out.text).toContain('truncated 1000 of 9000 chars');
    expect(out.text.length).toBeLessThan(9000);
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
