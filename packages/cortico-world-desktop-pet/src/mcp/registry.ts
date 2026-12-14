/**
 * 实例级注册表：一个 World 实例持有一个，`DesktopPetWorld` 重建时跟着重建，死实例的工具不会留在表里。
 *
 * 工具表是缓存，`toolDefs()` 同步读，只在服务状态或记录变化时重建（`rebuild`）。与 World 自带工具或
 * CUA 重名的 MCP 工具在重建时丢弃并记一条 warn，不抛错：`tools()` 抛错会让整个 World 被卸下。
 *
 * `start()` 从不抛：一个服务起不来只让它自己进 error，其余照常。桌宠注册的服务写在 `<id>/`，
 * 使用者安装的记录写在 `plugins.json`。服务从自己的目录 `<dir>/<id>/` 运行，代码与运行态同处一目录。
 */
import { mkdirSync, readdirSync } from 'node:fs';
import type { Logger, ToolCallContext, ToolDef, ToolOutcome } from 'cortico/core/types.ts';
import { toToolDef, worldToolName, tagsOf } from './adapter.ts';
import { McpService, describeFailure } from './client.ts';
import {
  absolutizeArgs, isServiceId, readPetRecord, readRecords, removePetDir, secretKey as secretName, serviceDir, writePetFile,
  writePetRecord, writeRecords,
} from './store.ts';
import type { McpCallFrame, McpNotify, McpResult, McpServiceRecord, McpServiceState, McpToolInfo, McpToolView, PluginState } from './types.ts';

export interface McpRegistryOptions {
  /** The MCP directory, already resolved by the embedding app. */
  dir: string;
  log: Logger;
  /** Whether a World or CUA tool already has this name; such an MCP tool is dropped. */
  toolNameTaken: (name: string) => boolean;
  /** Called after the tool table is rebuilt: a service started, stopped, failed or came back. */
  onChange?: () => void;
  /** Values of declared secrets, by `mcp.<id>.<NAME>`; absent means no secret is set. */
  secret?: (name: string) => string;
  /** Request deadline of every service; 120 s when absent. */
  timeoutMs?: number;
  /** Deadline of each service's handshake and tool listing; its request deadline when absent. */
  startTimeoutMs?: number;
  /** Restart delays after a crash; only tests pass one. */
  restartDelays?: readonly number[];
  /**
   * 调用与注册表管理操作的生命周期帧：实际开始才发开始帧，结束发 done/fail 收尾；
   * 被前置校验拒绝的管理操作不发帧。帧的发送失败不影响操作本身：这里吞掉它的异常，
   * 结果与异常原样透传；没有这个回调就不发帧。
   */
  onCall?: (frame: McpCallFrame) => void;
  /**
   * Called with the writing service's id for each `pet/notify` notification a service process
   * writes on its own. Like `onCall`, a sink that throws loses only that notification.
   */
  onNotify?: (serviceId: string, notify: McpNotify) => void;
}

/** One service and the tools it contributed to the last build. */
interface Entry {
  service: McpService;
  tools: McpToolView[];
}

export class McpRegistry {
  private readonly entries = new Map<string, Entry>();
  private readonly records = new Map<string, McpServiceRecord>();
  private defs: ToolDef[] = [];
  private startPromise: Promise<void> | null = null;
  /** Set by `stop()`: the owner is discarding the registry, so its later rebuilds are not a change of the World's tools. */
  private stopping = false;
  /** 调用与管理操作的单调序号，注册表内共用；被前置校验拒绝的管理操作不占号。 */
  private callSeq = 0;

  constructor(private readonly opts: McpRegistryOptions) {}

  /** Reads the directory and starts every enabled service; failures stay inside their own service. */
  start(): Promise<void> {
    this.startPromise ??= this.startAll();
    return this.startPromise;
  }

  private async startAll(): Promise<void> {
    this.stopping = false;
    try {
      mkdirSync(this.opts.dir, { recursive: true });
      for (const record of this.loadRecords()) {
        this.records.set(record.id, record);
        this.entries.set(record.id, { service: this.newService(record), tools: [] });
      }
    } catch (err) {
      this.opts.log.error('MCP 目录读取失败，本轮不挂任何 MCP 工具', err);
      this.rebuild();
      return;
    }
    await Promise.all([...this.entries.values()].map(async ({ service }) => {
      if (!service.record.enabled) return;
      try {
        await service.start();
      } catch (err) {
        this.opts.log.warn(`MCP 服务 ${service.id} 启动失败`, err);
      }
    }));
    this.rebuild();
  }

  /**
   * The World tools of every ready service; a sync read of the cache.
   * A name already taken by a World, CUA or earlier MCP tool is left out.
   */
  toolDefs(): ToolDef[] {
    return this.defs;
  }

  /** Every service's visible state, for a panel; records that never started show as stopped. */
  services(): McpServiceState[] {
    return [...this.records.values()].map((record) => this.stateOf(record));
  }

  /**
   * Registers a pet service: writes its directory and manifest, starts it, and keeps it only if the
   * handshake and the tool listing both worked. An existing pet service of the same id is replaced;
   * a user-installed one is refused.
   */
  async register(record: McpServiceRecord, opts: { entry?: string; files?: Record<string, string | Uint8Array> } = {}): Promise<McpResult> {
    const problem = this.problemWith(record);
    if (problem) return { ok: false, reason: problem };
    const existing = this.records.get(record.id);
    if (existing?.owner === 'user') {
      return { ok: false, reason: `The service ${record.id} was installed by the user, so it can only be called, not changed.` };
    }
    return this.frameOperation(record.id, 'register', async () => {
      if (existing) await this.closeEntry(record.id);
      const pet: McpServiceRecord = { ...record, owner: 'pet' };
      try {
        writePetRecord(this.opts.dir, pet);
        for (const [name, body] of Object.entries(opts.files ?? {})) writePetFile(this.opts.dir, pet.id, name, body);
        if (opts.entry) writePetFile(this.opts.dir, pet.id, 'entry.mjs', opts.entry);
      } catch (err) {
        removePetDir(this.opts.dir, pet.id);
        return { ok: false, reason: `Writing the service directory failed: ${message(err)}` };
      }
      this.records.set(pet.id, pet);
      const service = this.newService(pet);
      this.entries.set(pet.id, { service, tools: [] });
      await service.start();
      if (service.state !== 'ready') {
        // read before closing: `closeEntry` drops the service, and with it the failure it carries
        const failure = service.failure;
        await this.closeEntry(pet.id);
        // The files stay on disk: the bot reads back exactly what it wrote and fixes one line, instead of
        // writing the whole service again from memory. The next start lists it as unavailable.
        this.rebuild();
        return { ok: false, reason: `The service ${pet.id} did not start: ${failure ? describeFailure(failure) : 'the process would not run and left no reason'}` };
      }
      this.rebuild();
      return { ok: true, service: this.stateOf(pet) };
    });
  }

  /**
   * Stops a pet service and deletes its directory — code and whatever it wrote while running.
   * A user-installed one is refused.
   */
  async unregister(id: string): Promise<McpResult> {
    const record = this.records.get(id);
    if (!record) return { ok: false, reason: `There is no service with id ${id}.` };
    if (record.owner !== 'pet') {
      return { ok: false, reason: `The service ${id} was installed by the user, so it can only be called, not changed.` };
    }
    return this.frameOperation(id, 'unregister', async () => {
      const state = this.stateOf(record);
      await this.closeEntry(id);
      try {
        removePetDir(this.opts.dir, id);
      } catch (err) {
        this.opts.log.warn(`MCP 服务 ${id} 的目录没删干净`, err);
      }
      this.rebuild();
      return { ok: true, service: { ...state, status: 'stopped', tools: [] } };
    });
  }

  /** Turns one service on or off; a change of `enabled` is written to disk before it takes effect. */
  async setEnabled(id: string, enabled: boolean): Promise<McpResult> {
    const record = this.records.get(id);
    if (!record) return { ok: false, reason: `There is no service with id ${id}.` };
    const next: McpServiceRecord = { ...record, enabled };
    this.records.set(id, next);
    this.persist(next);
    if (!enabled) {
      await this.stopEntry(id);
      this.rebuild();
      return { ok: true, service: this.stateOf(next) };
    }
    const entry = this.entries.get(id);
    if (entry) {
      entry.service = this.newService(next);
      await entry.service.start();
    } else {
      this.entries.set(id, { service: this.newService(next), tools: [] });
      await this.entries.get(id)!.service.start();
    }
    this.rebuild();
    return { ok: true, service: this.stateOf(next) };
  }

  /**
   * Installs a user-owned service: writes its record and starts it. Fetching a package is the
   * caller's step; this only records a transport that is already runnable.
   */
  async install(record: McpServiceRecord): Promise<McpResult> {
    const problem = this.problemWith(record);
    if (problem) return { ok: false, reason: problem };
    if (this.records.has(record.id)) return { ok: false, reason: `The service ${record.id} is already installed.` };
    return this.frameOperation(record.id, 'install', async () => {
      const user: McpServiceRecord = { ...record, owner: 'user' };
      try {
        writeRecords(this.opts.dir, [...this.userRecords(), user]);
      } catch (err) {
        return { ok: false, reason: `Writing plugins.json failed: ${message(err)}` };
      }
      this.records.set(user.id, user);
      const service = this.newService(user);
      this.entries.set(user.id, { service, tools: [] });
      await service.start();
      this.rebuild();
      return { ok: true, service: this.stateOf(user) };
    });
  }

  /** Removes a user-installed service, or a pet service found without its directory. */
  async uninstall(id: string): Promise<McpResult> {
    const record = this.records.get(id);
    if (!record) return { ok: false, reason: `There is no service with id ${id}.` };
    return this.frameOperation(id, 'uninstall', async () => {
      const state = this.stateOf(record);
      await this.closeEntry(id);
      const remaining = this.userRecords().filter((r) => r.id !== id);
      try {
        writeRecords(this.opts.dir, remaining);
        removePetDir(this.opts.dir, id);
      } catch (err) {
        return { ok: false, reason: `Removing it failed: ${message(err)}` };
      }
      this.rebuild();
      return { ok: true, service: { ...state, status: 'stopped', tools: [] } };
    });
  }

  /**
   * Calls one tool on one service; never throws. This is the one exit every service call passes
   * through — the World tools built by `adapter`, `mcp_call` and the panel's manual call all land
   * here — so each call is framed with a start frame and a done/fail frame around it.
   *
   * The MCP mode boundary does not live here: normal mode isolates service lifecycle
   * (register/unregister and service-code writes, enforced at the Persona and World handler
   * layers); calls to already-registered tools pass through unconditionally, whatever their
   * annotations say. Do not re-add tag-based gating at this exit.
   */
  async call(id: string, tool: string, args: unknown, ctx: ToolCallContext): Promise<ToolOutcome> {
    const seq = ++this.callSeq;
    this.emitCall({ t: 'mcp-call', seq, state: 'start', service: id, tool });
    try {
      const entry = this.entries.get(id);
      const outcome: ToolOutcome = !entry
        ? { text: `There is no MCP service with id ${id}.`, failed: true }
        : await entry.service.call(tool, args, { signal: ctx.signal });
      this.emitCall({ t: 'mcp-call', seq, state: outcome.failed ? 'fail' : 'done', service: id, tool });
      return outcome;
    } catch (err) {
      this.emitCall({ t: 'mcp-call', seq, state: 'fail', service: id, tool });
      throw err;
    }
  }

  /**
   * 在一对开始/结束帧之间执行一次管理操作，与 `call()` 共用 `seq` 计数器，`tool` 填操作名本身。
   * 调用方已在帧外做完前置校验拒绝（不占号、不发帧）；帧内任何出口都发终态帧：回执成功发 done、
   * 回执失败发 fail、抛错发 fail 后原样抛出。
   */
  private async frameOperation(service: string, tool: string, run: () => Promise<McpResult>): Promise<McpResult> {
    const seq = ++this.callSeq;
    this.emitCall({ t: 'mcp-call', seq, state: 'start', service, tool });
    try {
      const result = await run();
      this.emitCall({ t: 'mcp-call', seq, state: result.ok ? 'done' : 'fail', service, tool });
      return result;
    } catch (err) {
      this.emitCall({ t: 'mcp-call', seq, state: 'fail', service, tool });
      throw err;
    }
  }

  /** 发一帧调用生命周期；发送方的失败不改变调用本身。 */
  private emitCall(frame: McpCallFrame): void {
    try {
      this.opts.onCall?.(frame);
    } catch {
      // 帧发不出去只丢这一帧
    }
  }

  /** 转发一条服务通知；接收方的失败只丢这一条，不影响服务与其余调用。 */
  private emitNotify(serviceId: string, notify: McpNotify): void {
    try {
      this.opts.onNotify?.(serviceId, notify);
    } catch {
      // 通知送不出去只丢这一条
    }
  }

  /** The value key of a declared secret, `mcp.<id>.<NAME>`; the value itself is kept by the World. */
  secretKey(id: string, name: string): string {
    return secretName(id, name);
  }

  /** Where a service's own directory is; throws for an id that may not be turned into a path. */
  dirOf(id: string): string {
    return serviceDir(this.opts.dir, id);
  }

  /** Stops every service; the records stay, so a panel still shows what is installed. */
  async stop(): Promise<void> {
    // the table going away is the World's own removal, which the owner hears of by other means
    this.stopping = true;
    const ids = [...this.entries.keys()];
    await Promise.all(ids.map((id) => this.stopEntry(id).catch(() => {})));
    this.entries.clear();
    this.defs = [];
    this.startPromise = null;
  }

  /** The records on disk: `plugins.json` first, then every service directory it does not already name. */
  private loadRecords(): McpServiceRecord[] {
    const out = readRecords(this.opts.dir);
    const known = new Set(out.map((r) => r.id));
    for (const name of readdirSync(this.opts.dir)) {
      if (!isServiceId(name) || known.has(name)) continue;
      const record = readPetRecord(this.opts.dir, name);
      if (record) out.push(record);
    }
    return out;
  }

  /**
   * A record as its service starts: a pet service runs from its own directory, so `cwd` is read from
   * where that directory is now rather than from the record, which keeps the path of the moment it
   * was written, and its relative args are made absolute against that directory. A user service
   * keeps the transport as recorded.
   */
  private prepared(record: McpServiceRecord): McpServiceRecord {
    if (record.transport.kind !== 'stdio' || record.owner !== 'pet') return record;
    const dir = serviceDir(this.opts.dir, record.id);
    return { ...record, transport: { ...record.transport, cwd: dir, args: absolutizeArgs(dir, record.transport.args) } };
  }

  private userRecords(): McpServiceRecord[] {
    return [...this.records.values()].filter((r) => r.owner === 'user');
  }

  private newService(record: McpServiceRecord): McpService {
    return new McpService(this.prepared(record), {
      log: this.opts.log.child(`mcp.${record.id}`),
      ...(this.opts.secret ? { secret: this.opts.secret } : {}),
      ...(this.opts.timeoutMs !== undefined ? { timeoutMs: this.opts.timeoutMs } : {}),
      ...(this.opts.startTimeoutMs !== undefined ? { startTimeoutMs: this.opts.startTimeoutMs } : {}),
      ...(this.opts.restartDelays ? { restartDelays: this.opts.restartDelays } : {}),
      onChange: () => this.rebuild(),
      onNotify: (serviceId, notify) => this.emitNotify(serviceId, notify),
    });
  }

  /** Stops a service and drops its tools; the record stays, so the service can be shown as stopped. */
  private async stopEntry(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    await entry.service.stop();
  }

  /** Stops a service and forgets both its tools and its record. */
  private async closeEntry(id: string): Promise<void> {
    await this.stopEntry(id);
    this.records.delete(id);
  }

  private stateOf(record: McpServiceRecord): McpServiceState {
    const entry = this.entries.get(record.id);
    const status: PluginState = !record.enabled ? 'stopped' : entry?.service.state ?? 'stopped';
    return {
      id: record.id,
      owner: record.owner,
      name: record.name,
      ...(record.description ? { description: record.description } : {}),
      enabled: record.enabled,
      installedAt: record.installedAt,
      transport: record.transport.kind,
      status,
      error: status === 'error' ? entry?.service.error ?? null : null,
      ...(status === 'error' && entry?.service.failure ? { failure: entry.service.failure } : {}),
      tools: entry?.tools ?? [],
    };
  }

  /** Rebuilds the cached tool table from the services that are ready now, then tells the owner it changed. */
  private rebuild(): void {
    const defs: ToolDef[] = [];
    const used = new Set<string>();
    for (const [id, entry] of this.entries) {
      entry.tools = [];
      if (entry.service.state !== 'ready') continue;
      for (const tool of entry.service.tools()) {
        const name = worldToolName(id, tool.name);
        if (used.has(name) || this.opts.toolNameTaken(name)) {
          this.opts.log.warn(`MCP 工具 ${name}（服务 ${id}）与已有工具重名，已丢弃`);
          continue;
        }
        used.add(name);
        defs.push(toToolDef(id, tool, this));
        entry.tools.push(viewOf(id, tool));
      }
    }
    this.defs = defs;
    if (!this.stopping) this.opts.onChange?.();
  }

  /** Why a record cannot be registered at all, or null. */
  private problemWith(record: McpServiceRecord): string | null {
    if (!isServiceId(record.id)) return `The service id ${JSON.stringify(record.id)} is invalid: lower-case letters, digits and hyphens only, at most 32 characters.`;
    if (!record.name || !record.name.trim()) return 'The service name cannot be empty.';
    if (record.transport.kind === 'http') return `The service ${record.id} uses HTTP transport, which is not supported yet; only stdio services can be registered.`;
    if (!record.transport.command) return `The service ${record.id} has no start command.`;
    return null;
  }

  /** Writes a record where its owner keeps it: a pet service next to its entry, a user one in `plugins.json`. */
  private persist(record: McpServiceRecord): void {
    try {
      if (record.owner === 'pet') writePetRecord(this.opts.dir, record);
      else writeRecords(this.opts.dir, this.userRecords());
    } catch (err) {
      this.opts.log.warn(`MCP 服务 ${record.id} 的记录没写成`, err);
    }
  }
}

function viewOf(id: string, tool: McpToolInfo): McpToolView {
  return {
    name: tool.name,
    serverName: tool.name,
    worldName: worldToolName(id, tool.name),
    description: tool.description ?? tool.title ?? `MCP tool ${tool.name}.`,
    tags: tagsOf(tool),
  };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
