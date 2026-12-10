/**
 * 「MCP 工具」面板：一个 MCP 服务一张卡，工具默认折叠。数据全部来自本面板的方法
 * （`state` / `install` / `uninstall` / `enable` / `disable` / `call` / `setSecret`），
 * MCP 客户端跑在 World 进程里，面板不连接任何服务。
 *
 * 归属决定能做什么：`owner: 'pet'` 是桌宠自己注册的，可以卸载；`owner: 'user'` 是使用者装的，
 * 只能启停和调用。这条规则后端也拒，这里只是不画那颗按钮。
 *
 * 读与写的分工：读失败显示在页顶并保留上一次的卡片；动作失败显示在发起它的那颗按钮旁。
 * 重复读到的状态原样合并进已有的卡片，所以展开状态和输入中的密钥不会被轮询冲掉。
 */
import { actionProblem, listProblem } from '../../../../shared/ui/problem.ts';
import type { WebUiPanel, WebUiPanelContext } from 'cortico/web/shared/client-panel.ts';
import { petText, type PetText } from '../i18n/index.ts';
import './mcp-panel.css';

export type McpStatus = 'ready' | 'starting' | 'error' | 'stopped';

export interface McpToolState {
  /**
   * 工具在 World 里的全名 `mcp_<id>_<tool>`（后端就按这个给），或服务端的原名。
   * 两者都认：以 `mcp_<id>_` 开头的就是全名，否则按同一条规则拼出来。
   */
  name: string;
  /** 后端显式给出全名时的字段；给了就用它的。 */
  worldName?: string;
  description?: string;
  /** World 标签（`read` / `act`），面板不显示，留给以后的筛选。 */
  tags?: string[];
}

export interface McpServiceState {
  id: string;
  name: string;
  description?: string;
  owner: 'pet' | 'user';
  status: McpStatus;
  /** `status: 'error'` 时的一句话原因。后端叫 `error`，两种都认。 */
  reason?: string;
  error?: string | null;
  /** npm 包名，或桌宠注册的 `mcp-<id>`；缺席时按 id 显示 `mcp-<id>`。 */
  spec?: string;
  enabled: boolean;
  tools: McpToolState[];
  /** 需要填写但还没填的密钥名；省略表示没有待填项。已填的值不回来。 */
  secrets?: string[];
  /** 注册后工具还没进本轮的工具表。 */
  reloadPending?: boolean;
}

export interface McpState {
  services: McpServiceState[];
}

/** `call` 的回执，与 World 侧工具调用的结果同一个形状。 */
export interface McpCallResult {
  text?: string;
  failed?: boolean;
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** 一次调用最多画多少字：服务可能回一整页，抽屉里够读就行。 */
const RESULT_MAX = 20_000;

/** 停用是使用者的意图：运行时的事故不该盖过它，所以停用的服务一律读作「已停止」。 */
function statusOf(service: McpServiceState, text: PetText['mcpPanel']): { state: McpStatus; label: string } {
  if (!service.enabled) return { state: 'stopped', label: text.status.stopped };
  return { state: service.status, label: text.status[service.status] ?? service.status };
}

/** `error` 与 `reason` 是同一条原因的两个字段名。 */
const reasonOf = (service: McpServiceState): string => service.reason ?? service.error ?? '';

/**
 * 工具在 World 里的名字 `mcp_<id>_<tool>`，与 World 侧的命名规则一致：非 `[a-z0-9_]` 换成 `_` 并转小写。
 * 后端已经在 `name` 里给了全名时原样用它，面板不猜。
 */
function worldNameOf(service: McpServiceState, tool: McpToolState): string {
  if (tool.worldName) return tool.worldName;
  const clean = (text: string) => text.toLowerCase().replace(/[^a-z0-9_]/g, '_');
  const full = `mcp_${clean(service.id)}_${clean(tool.name)}`;
  return tool.name.startsWith(`mcp_${service.id}_`) ? tool.name : full;
}

/** 发回后端的工具名：服务端的原名。`mcp_<id>_` 前缀在传输前摘掉。 */
function serverToolName(service: McpServiceState, tool: McpToolState): string {
  const prefix = `mcp_${service.id}_`;
  if (tool.worldName) return tool.name;
  return tool.name.startsWith(prefix) ? tool.name.slice(prefix.length) : tool.name;
}

const mcpPanel: WebUiPanel = {
  mount(ctx: WebUiPanelContext) {
    const { ui, root, signal } = ctx;
    const t = petText(ctx.language).mcpPanel;
    const doc = root.ownerDocument;
    const problem = actionProblem(ui, doc, signal);

    const head = ui.h('div', 'mcp-head');
    const title = ui.h('h2', 'mcp-title', t.title);
    const add = ui.button(t.add, { size: 'sm', variant: 'primary' });
    head.append(title, add);
    const readError = ui.h('div', 'mcp-readerror');
    // 注册后工具还没进本轮工具表：后端的 `reloadPending`；代发 reload-prefix 不归面板管
    const pending = ui.h('p', 'mcp-note warn');
    pending.hidden = true;
    const list = ui.h('div', 'mcp-list');
    // 一个自己的容器：面板槽给直接子元素设了宽度与外边距，卡片列表不该被那些规则重新排版
    const panel = ui.h('div', 'mcp-panel');
    panel.append(head, ui.h('div', 'mcp-rule'), readError, pending, list);
    root.append(panel);

    /** 展开的服务，按 id 记：轮询重画时保留。 */
    const open = new Set<string>();
    /** 服务 id 到它的卡片。只增删在 `state` 里出现的服务。 */
    const cards = new Map<string, ReturnType<typeof cardFor>>();

    const invoke = <T,>(method: string, args: unknown[] = []): Promise<T> => ctx.invoke<T>(method, args);

    const show = (state: McpState): void => {
      render(state);
      readError.replaceChildren();
    };
    const failed = (err: unknown, anchor?: HTMLElement): void => {
      if (signal.aborted) return;
      if (anchor) problem(anchor, errText(err));
      else readError.replaceChildren(listProblem(doc, errText(err)));
    };
    const refresh = async (): Promise<void> => {
      try { show(await invoke<McpState>('state')); } catch (err) { failed(err); }
    };
    /** 除 `state` 外的方法都返回整份状态：拿回来直接重画，不做乐观更新。 */
    const act = async (method: string, args: unknown[], anchor: HTMLElement): Promise<void> => {
      const lock = ui.disable(anchor as HTMLButtonElement);
      try { show(await invoke<McpState>(method, args)); } catch (err) { failed(err, anchor); } finally { lock.dispose(); }
    };

    /* ---------- 卡片 ---------- */

    function cardFor(service: McpServiceState) {
      // 归属色挂在卡片上：它是全卡唯一的着色点（那枚小标签），菜单也以卡片为定位上下文。
      const card = ui.h('div', 'mcp-card');
      card.dataset.owner = service.owner;
      const line = ui.h('div', 'mcp-head-line');
      const name = ui.h('span', 'mcp-name');
      const sep = ui.h('span', 'mcp-sep', '·');
      const owner = ui.h('span', 'mcp-owner', t.owner[service.owner]);
      const status = ui.h('span', 'mcp-status');
      const dot = ui.h('span', 'mcp-dot');
      const statusText = ui.h('span');
      status.append(dot, statusText);
      line.append(name, sep, owner, status);
      const desc = ui.h('p', 'mcp-desc');
      const meta = ui.h('p', 'mcp-meta');
      const spec = ui.h('span', 'mcp-spec');
      const count = ui.h('span', 'mcp-count');
      meta.append(spec, doc.createTextNode(' · '), count);
      const reason = ui.h('p', 'mcp-reason');
      const actions = ui.h('div', 'mcp-actions');
      const toolsBtn = ui.button(t.tools, { size: 'sm' });
      toolsBtn.setAttribute('aria-expanded', 'false');
      const moreBtn = ui.button('⋯', { size: 'sm' });
      moreBtn.title = t.more;
      moreBtn.setAttribute('aria-label', t.more);
      moreBtn.setAttribute('aria-haspopup', 'true');
      actions.append(toolsBtn, moreBtn);
      const menu = ui.h('div', 'mcp-menu');
      menu.hidden = true;
      menu.setAttribute('role', 'menu');
      const toolsWrap = ui.h('div', 'mcp-tools');
      const toolsClip = ui.h('div', 'mcp-toolsclip');
      toolsWrap.append(toolsClip);
      card.append(line, desc, meta, reason, actions, menu, toolsWrap);

      let current = service;
      /** 上次画工具表和服务时的指纹：没变就不重画，否则每 2 秒会把展开的列表换一遍。 */
      let toolsKey = '';
      let menuKey = '';
      let secretsKey = '';

      const applyOpen = (): void => {
        const on = open.has(current.id);
        card.classList.toggle('is-open', on);
        toolsBtn.setAttribute('aria-expanded', String(on));
        // 折叠时高度是 0，里面的按钮不该还能用 Tab 走到
        if (on) toolsClip.removeAttribute('inert');
        else toolsClip.setAttribute('inert', '');
      };
      toolsBtn.addEventListener('click', () => {
        if (open.has(current.id)) open.delete(current.id);
        else open.add(current.id);
        applyOpen();
      }, { signal });

      // 「⋯」的菜单贴着按钮右缘落下，点别处或按 Esc 收起
      const closeMenu = (): void => { menu.hidden = true; };
      moreBtn.addEventListener('click', () => {
        if (!menu.hidden) { closeMenu(); return; }
        menu.hidden = false;
        menu.style.top = `${moreBtn.offsetTop + moreBtn.offsetHeight + 4}px`;
      }, { signal });
      doc.addEventListener('pointerdown', (e) => {
        if (menu.hidden) return;
        const target = e.target as Node;
        if (menu.contains(target) || moreBtn.contains(target)) return;
        closeMenu();
      }, { signal });
      doc.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) closeMenu(); }, { signal });

      function renderTools(): void {
        const fingerprint = JSON.stringify(current.tools);
        if (fingerprint === toolsKey) return;
        toolsKey = fingerprint;
        toolsClip.replaceChildren();
        for (const tool of current.tools) {
          const row = ui.h('div', 'mcp-tool');
          const toolName = ui.h('span', 'mcp-toolname', worldNameOf(current, tool));
          const about = ui.h('span', 'mcp-tooldesc', tool.description ?? '');
          const run = ui.button(t.run, { size: 'sm' });
          run.classList.add('mcp-call');
          run.addEventListener('click', () => openCall(current, tool, run), { signal });
          row.append(toolName, about, run);
          toolsClip.append(row);
        }
      }

      function renderSecrets(): void {
        // 待填的名单没变就不碰这几行：轮询每 2 秒一次，重画会把正在输入的密钥清掉
        const missing = current.secrets ?? [];
        const fingerprint = missing.join('\n');
        if (fingerprint === secretsKey) return;
        secretsKey = fingerprint;
        for (const node of [...card.querySelectorAll('.mcp-secret')]) node.remove();
        for (const name of missing) {
          const row = ui.h('div', 'mcp-secret');
          const label = ui.h('span', 'mcp-secretname', name);
          label.title = t.secretNeeds(name);
          const value = ui.input({ type: 'password', placeholder: t.secretNeeds(name) });
          value.autocomplete = 'off';
          const save = ui.button(t.secretSave, { size: 'sm' });
          save.classList.add('mcp-secret-save');
          save.addEventListener('click', () => {
            const text = value.value;
            if (!text) return;
            value.value = '';
            void act('setSecret', [{ id: current.id, name, value: text }], save);
          }, { signal });
          row.append(label, value, save);
          card.insertBefore(row, actions);
        }
      }

      function renderMenu(): void {
        // 菜单内容只在启停与归属变了时重建：每 2 秒重建会把正指着的项换掉
        const key = `${current.enabled}|${current.owner}|${current.name}`;
        if (key === menuKey) return;
        menuKey = key;
        menu.replaceChildren();
        const item = (label: string, run: () => void, danger = false): void => {
          const b = ui.h('button', 'mcp-menuitem');
          b.type = 'button';
          b.textContent = label;
          b.setAttribute('role', 'menuitem');
          if (danger) b.classList.add('danger');
          b.addEventListener('click', () => { closeMenu(); run(); }, { signal });
          menu.append(b);
        };
        item(current.enabled ? t.disable : t.enable, () => void act(current.enabled ? 'disable' : 'enable', [{ id: current.id }], moreBtn));
        // 桌宠管不了使用者装的包：这颗按钮根本不该出现
        if (current.owner === 'pet') {
          item(t.uninstall, () => {
            void ui.confirm({ title: t.uninstallTitle(current.name), body: t.uninstallBody, danger: true })
              .then((ok) => { if (ok) void act('uninstall', [{ id: current.id }], moreBtn); });
          }, true);
        }
      }

      return {
        el: card,
        render(next: McpServiceState): void {
          current = next;
          name.textContent = next.name;
          const st = statusOf(next, t);
          status.dataset.state = st.state;
          statusText.textContent = st.label;
          desc.textContent = next.description ?? '';
          desc.hidden = !next.description;
          // 包的来源在束高的一段等宽字里：npm 包名，或桌宠注册的 mcp-<id>
          spec.textContent = next.spec ?? `mcp-${next.id}`;
          count.textContent = t.toolCount(next.tools.length);
          const why = reasonOf(next);
          reason.textContent = why;
          reason.hidden = !why || st.state !== 'error';
          renderTools();
          renderSecrets();
          renderMenu();
          applyOpen();
        },
      };
    }

    /* ---------- 列表 ---------- */

    function render(state: McpState): void {
      const services = state.services ?? [];
      const seen = new Set<string>();
      let index = 0;
      for (const service of services) {
        if (seen.has(service.id)) continue;
        seen.add(service.id);
        let card = cards.get(service.id);
        if (!card) {
          card = cardFor(service);
          cards.set(service.id, card);
        }
        card.render(service);
        // 顺序跟状态走；已经在位置上的不动，免得重排时滚动位置跳
        if (list.children[index] !== card.el) list.insertBefore(card.el, list.children[index] ?? null);
        index++;
      }
      for (const [id, card] of [...cards]) {
        if (seen.has(id)) continue;
        card.el.remove();
        cards.delete(id);
        open.delete(id);
      }
      const empty = list.querySelector<HTMLElement>('.placeholder');
      if (services.length === 0) {
        if (!empty) list.append(ui.placeholder(t.empty));
      } else empty?.remove();
      const reloading = services.some((s) => s.reloadPending === true);
      pending.hidden = !reloading;
      pending.textContent = reloading ? t.reloadPending : '';
    }

    /* ---------- 添加 ---------- */

    function openAdd(): void {
      const body = ui.h('div', 'mcp-form');
      const specField = ui.h('label', null, t.specLabel);
      const spec = ui.input({ placeholder: t.specPlaceholder, cls: 'mono' });
      specField.append(spec);
      const argsField = ui.h('label', null, t.argsLabel);
      const args = ui.input({ placeholder: t.argsPlaceholder, cls: 'mono' });
      argsField.append(args);
      const error = ui.h('p', 'mcp-form-error');
      const bar = ui.h('div', 'mcp-form-bar');
      const cancel = ui.button(t.cancel, { size: 'sm' });
      const ok = ui.button(t.install, { size: 'sm', variant: 'primary' });
      bar.append(cancel, ok);
      body.append(specField, argsField, ui.h('p', 'mcp-form-note', t.argsNote), error, bar);
      const drawer = ui.drawer(t.addTitle, body);
      cancel.addEventListener('click', () => drawer.dispose(), { signal });
      ok.addEventListener('click', () => {
        const text = spec.value.trim();
        if (!text) { error.textContent = t.specLabel; spec.focus(); return; }
        // 参数原样转给服务进程：空白切开，连续空白不算一个参数
        const parts = args.value.split(/\s+/).filter((a) => a !== '');
        error.textContent = '';
        const lock = ui.disable(ok, cancel, spec, args);
        void (async () => {
          try {
            show(await invoke<McpState>('install', [{ spec: text, args: parts }]));
            drawer.dispose();
          } catch (err) {
            if (!signal.aborted) error.textContent = errText(err);
          } finally { lock.dispose(); }
        })();
      }, { signal });
      spec.focus();
    }
    add.addEventListener('click', openAdd, { signal });

    /* ---------- 调用 ---------- */

    function openCall(service: McpServiceState, tool: McpToolState, anchor: HTMLElement): void {
      const body = ui.h('div', 'mcp-form');
      const field = ui.h('label', null, t.callArgsLabel);
      const args = ui.textarea({ rows: 6, cls: 'mono mcp-form-args' });
      args.value = t.callArgsPlaceholder;
      field.append(args);
      const error = ui.h('p', 'mcp-form-error');
      const result = ui.h('pre', 'mcp-result');
      const bar = ui.h('div', 'mcp-form-bar');
      const close = ui.button(t.cancel, { size: 'sm' });
      const runBtn = ui.button(t.run, { size: 'sm', variant: 'primary' });
      bar.append(close, runBtn);
      body.append(field, error, result, bar);
      const drawer = ui.drawer(t.callTitle(`${service.name} · ${tool.name}`), body);
      close.addEventListener('click', () => drawer.dispose(), { signal });
      runBtn.addEventListener('click', () => {
        let parsed: unknown;
        try {
          // 实参是工具的 arguments 对象，先在这里对上 JSON：语法错误不该被读成服务失败
          parsed = args.value.trim() === '' ? {} : JSON.parse(args.value);
        } catch {
          error.textContent = t.callArgsBadJson;
          return;
        }
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          error.textContent = t.callArgsNotObject;
          return;
        }
        error.textContent = '';
        result.textContent = '';
        result.classList.remove('bad');
        const lock = ui.disable(runBtn, args);
        void (async () => {
          try {
            const out = await invoke<McpCallResult>('call', [{ id: service.id, tool: serverToolName(service, tool), args: parsed }]);
            const text = out?.text ?? '';
            result.textContent = text.length > RESULT_MAX ? `${text.slice(0, RESULT_MAX)}…` : text;
            result.classList.toggle('bad', out?.failed === true);
            if (!result.textContent) result.textContent = out?.failed ? t.callNoResultBad : t.callNoResult;
          } catch (err) {
            if (signal.aborted) return;
            error.textContent = errText(err);
            problem(anchor, errText(err));
          } finally { lock.dispose(); }
        })();
      }, { signal });
      args.focus();
    }

    void refresh();
    ctx.interval(() => void refresh(), 2000);
  },
};

export default mcpPanel;
