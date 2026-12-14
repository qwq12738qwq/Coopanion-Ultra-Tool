/**
 * 「自动选择」：模型供应商下的二级供应商排序页。普通/开发双模式各自维护供应商优先顺序，
 * 当前使用是当前模式列表第一个可用条目的只读派生徽标（卡片的 is-active 与状态行同源于供应商卡的呈现）。
 * 名单只读消费 `GET /api/providers` 的公开路由（名称/模型/模块标题与 readiness 展示字段），读取失败或为空时
 * 只显示失败/空态说明；顺序与跳过阈值存后端 companion 配置组（`GET`/`POST /api/config`），载入以后端为准；
 * 主开关关时顺序与阈值只保存在后端不起作用，一切按模型供应商页的手动当前端点，
 * 本机 localStorage 原型仅在后端配置为空时作一次性迁移源。失效状态读后端状态面（`/api/status` 的
 * `autoSelect` 字段）：失效集合为 readiness 失效与后端标记失效的并集，原因优先后端的计数/错误/下次探测。
 * 行渲染复用供应商页的 connection-card 卡片类名与结构（见 advanced/features/providers），
 * 专有控件（手柄、上下移、页签、阈值）只加 autoselect.css 的最小规则。
 */
import { get, setConfig } from '../../base/api.ts';
import { dragList, moveGap, settledBox } from '../../base/drag.ts';
import { cssEasing, measureReflow, slideFrom } from '../../base/motion.ts';
import type { Page, PageContext } from '../../base/page.ts';
import { pageIntro } from '../../base/ui/page.ts';
import { cssMs } from 'cortico-world-desktop-pet/web/motion-frames.js';
import {
  AUTOSELECT_GROUP, DEV_ORDER_KEY, ENABLED_KEY, NORMAL_ORDER_KEY, THRESHOLD_KEY,
  backendState, currentOf, downFromStatus, enabledOf, mergeUnavailable, moveBy,
  parseBackendOrder, parseStored, setOrder,
  DEFAULT_THRESHOLD, STORAGE_KEY,
  type AutoMode, type AutoSelectState, type BackendDownInfo,
} from './state.ts';
import { S } from './strings.ts';

/** 后端失效状态的轮询间隔：挂载时读一次，页面打开期间定时刷新。 */
const STATUS_POLL_MS = 30_000;

/**
 * Only the display fields of a provider entry are consumed. `failed` mirrors the providers
 * page's readiness tone: the entry's readiness state is not 'ready'. An entry without a
 * readiness field counts as available. `failReason` is the readiness reason when present.
 */
interface ProviderLite { name: string; model: string | null; moduleTitle?: string; failed: boolean; failReason: string | null; active: boolean }

interface RowRefs {
  el: HTMLElement;
  nameText: HTMLElement;
  kindValue: HTMLElement;
  modelValue: HTMLElement;
  status: HTMLElement;
  note: HTMLElement;
  up: HTMLButtonElement;
  down: HTMLButtonElement;
}

export function mountAutoSelect(ctx: Pick<PageContext, 'root' | 'ui' | 'signal'>): void {
  const { ui, root, signal } = ctx;
  const doc = root.ownerDocument;
  const storage = doc.defaultView?.localStorage;
  let state: AutoSelectState | null = null;
  let backendDown = new Map<string, BackendDownInfo>();
  /** 主开关的页面读数：载入取后端配置，轮询与状态面同步；开关写入在途时不被轮询回正。 */
  let autoEnabled = false;
  let switchPending = false;
  /** 各模式后端顺序是否非空（接管与否按它分界；页面显示排列恒为全量，写入后随之更新）。 */
  const orderLive: Record<AutoMode, boolean> = { normal: false, dev: false };
  const readStored = (): string | null => { try { return storage?.getItem(STORAGE_KEY) ?? null; } catch { return null; } };
  const clearStored = (): void => { try { storage?.removeItem(STORAGE_KEY); } catch { /* Storage may be unavailable. */ } };

  let catalog = new Map<string, ProviderLite>();

  const intro = pageIntro(ui, S.pageTitle);
  const noticeLine = ui.msgline('', true);
  noticeLine.hidden = true;
  const notice = (msg: string | null): void => {
    noticeLine.hidden = !msg;
    noticeLine.textContent = msg ?? '';
  };
  const errMsg = (err: unknown): string => err instanceof Error ? err.message : String(err);

  /** 把顺序或阈值写回后端配置；失败只提示一行，不回滚页面上的显示（下次载入以后端为准）。 */
  const persist = (values: Record<string, unknown>): void => {
    void setConfig(AUTOSELECT_GROUP, values, { signal })
      .then(() => { if (!signal.aborted) notice(null); })
      .catch((err: unknown) => { if (!signal.aborted) notice(S.backendFailed(errMsg(err))); });
  };
  const saveOrder = (): void => {
    if (!state) return;
    const key = state.mode === 'dev' ? DEV_ORDER_KEY : NORMAL_ORDER_KEY;
    orderLive[state.mode] = state.modes[state.mode].order.length > 0;
    persist({ [key]: state.modes[state.mode].order.join(',') });
  };
  const saveThreshold = (): void => { if (state) persist({ [THRESHOLD_KEY]: state.threshold }); };

  const thresholdInput = ui.input({
    type: 'number',
    value: String(DEFAULT_THRESHOLD),
    onChange: (v) => {
      if (!state) return;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1) { thresholdInput.value = String(state.threshold); return; }
      state.threshold = n;
      saveThreshold();
    },
  });
  thresholdInput.min = '1';
  thresholdInput.classList.add('autoselect-threshold');
  const thresholdField = ui.field(S.thresholdLabel, thresholdInput);
  thresholdField.classList.add('autoselect-threshold-field');
  const thresholdHint = ui.h('p', 'muted autoselect-threshold-hint', S.thresholdHint);
  const modes = ui.segmented([
    { value: 'normal', label: S.modeNormal },
    { value: 'dev', label: S.modeDev },
  ], {
    size: 'sm',
    value: 'normal',
    onSelect: (v) => {
      if (!state || (v as AutoMode) === state.mode) return;
      state.mode = v as AutoMode;
      paint();
    },
  });
  // 主开关：乐观更新页面读数并写入后端，失败回正开关与读数并提示一行。
  const autoSwitch = ui.checkbox(S.enabledLabel, {
    checked: false,
    onChange: (on) => {
      const prev = autoEnabled;
      autoEnabled = on;
      paint(false);
      switchPending = true;
      void setConfig(AUTOSELECT_GROUP, { [ENABLED_KEY]: on }, { signal })
        .then(() => { switchPending = false; if (!signal.aborted) notice(null); })
        .catch((err: unknown) => {
          switchPending = false;
          if (signal.aborted) return;
          autoEnabled = prev;
          autoSwitch.setChecked(prev);
          notice(S.backendFailed(errMsg(err)));
          paint(false);
        });
    },
  });
  const controls = ui.h('div', 'autoselect-controls');
  controls.append(autoSwitch.el, modes.el, thresholdField, thresholdHint);
  intro.append(controls);

  const orderSection = ui.section(S.orderTitle(S.modeNormal), S.loading);
  const orderHeading = orderSection.querySelector('h4')!;
  const orderDesc = orderSection.querySelector('.sectiondesc')!;
  const listEl = ui.h('div', 'connection-cards');
  const emptyEl = ui.placeholder(S.loading);
  listEl.append(emptyEl);

  // 双列与供应商设置 pane 同构：左索引列（标题区 + 卡片滚动列表，拖动仍是纵向列表语义），
  // 右详情列（当前供应商读数 + 策略说明）。hub/index/detail 类在 styles.css 全局命中；
  // pane 高度链与 --provider-edge 由 autoselect.css 按设置 pane 的规则补齐（见该文件头）。
  const indexCol = ui.h('div', 'connection-index');
  indexCol.append(orderSection, listEl);
  const detailSection = ui.section(S.detailTitle, S.loading);
  const detailDesc = detailSection.querySelector('.sectiondesc')!;
  const detailEl = ui.h('div', 'connection-detail autoselect-detail');
  detailEl.append(detailSection);
  const hub = ui.h('div', 'connection-hub autoselect-hub');
  hub.append(indexCol, detailEl);

  const foot = ui.h('p', 'muted autoselect-foot', S.footnote(STORAGE_KEY));

  root.append(intro, noticeLine, hub, foot);

  const rows = new Map<string, RowRefs>();
  const rowEls = (): HTMLElement[] =>
    [...listEl.querySelectorAll<HTMLElement>(':scope > .connection-card:not(.connection-drag-copy)')];

  /** The providers page's fact cell: a kv box whose label is the key as written there. */
  const fact = (parent: HTMLElement, cls: string, label: string): HTMLElement => {
    const box = ui.h('span', `kv kv-${cls}`);
    const value = ui.h('span', 'kv-v');
    box.append(ui.h('span', 'kv-k', label), value);
    parent.append(box);
    return value;
  };

  // 详情列读数格：与卡片同一 fact 形状；策略说明静态文案在格下。
  const detailFacts = ui.h('div', 'connection-facts autoselect-detail-facts');
  const detailNameValue = fact(detailFacts, 'name', 'name');
  const detailKindValue = fact(detailFacts, 'kind', 'kind');
  const detailModelValue = fact(detailFacts, 'model', 'model');
  const detailProbeValue = fact(detailFacts, 'probe', S.nextProbeLabel);
  detailSection.append(detailFacts, ui.h('p', 'muted autoselect-strategy', S.strategyNote));

  function createRow(name: string): RowRefs {
    const el = ui.h('article', 'connection-card');
    el.dataset.name = name;
    const grip = ui.h('span', 'autoselect-grip', '⠿');
    grip.title = S.dragReorder;
    const nameText = ui.h('span', null, name);
    const title = ui.h('div', 'connection-name');
    title.append(grip, nameText);
    const facts = ui.h('div', 'connection-facts');
    const kindValue = fact(facts, 'kind', 'kind');
    const modelValue = fact(facts, 'model', 'model');
    const status = ui.h('div', 'connection-status');
    const note = ui.h('div', 'connection-secondary');

    const up = ui.button('↑', { size: 'sm', onClick: () => { if (!state) return; moveBy(state, state.mode, name, -1); saveOrder(); paint(); } });
    up.setAttribute('aria-label', S.moveUp);
    up.title = S.moveUp;
    const down = ui.button('↓', { size: 'sm', onClick: () => { if (!state) return; moveBy(state, state.mode, name, 1); saveOrder(); paint(); } });
    down.setAttribute('aria-label', S.moveDown);
    down.title = S.moveDown;
    const actions = ui.h('div', 'autoselect-actions');
    actions.append(up, down);
    el.append(title, facts, status, note, actions);
    return { el, nameText, kindValue, modelValue, status, note, up, down };
  }

  /** 下次探测时刻的显示：时刻串读成时分，读不出的原样留下。 */
  const probeTime = (iso: string | null): string | null => {
    if (!iso) return null;
    const at = new Date(iso);
    return Number.isNaN(at.getTime()) ? iso : at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  function paint(animate = true): void {
    const st = state;
    if (!st) return;
    const mode = st.mode;
    const m = st.modes[mode];
    const readinessFailed = new Set([...catalog.values()].filter((p) => p.failed).map((p) => p.name));
    const unavailable = mergeUnavailable(readinessFailed, backendDown);
    // 当前来源：主开关开且该模式后端顺序非空时由顺序接管（跳过失效并集的第一个）；
    // 其余情形（关、或开但该模式无顺序）回落模型供应商页的手动当前端点，徽标与状态行都注明手动。
    const live = autoEnabled && orderLive[mode];
    const manualCurrent = [...catalog.values()].find((p) => p.active)?.name ?? null;
    const current = live ? currentOf(st, mode, unavailable) : manualCurrent;
    const allUnavailable = live && m.order.length > 0 && m.order.every((name) => unavailable.has(name));
    const modeLabel = mode === 'normal' ? S.modeNormal : S.modeDev;
    orderHeading.textContent = S.orderTitle(modeLabel);
    orderDesc.textContent = !catalog.size ? S.noProviders
      : !autoEnabled ? S.closedManual
        : live ? (current ? S.usingNow(current) : allUnavailable ? S.allUnavailable : S.emptyList)
          : manualCurrent ? S.fallbackManual(manualCurrent) : S.noProviders;
    if (modes.value !== mode) modes.setValue(mode);
    if (doc.activeElement !== thresholdInput) thresholdInput.value = String(st.threshold);

    const reflow = animate ? measureReflow(listEl, ':scope > .connection-card', (el) => el.classList.contains('connection-drag-copy') ? undefined : el.dataset.name) : null;
    const wanted = new Set(m.order);
    for (const [name, refs] of rows) if (!wanted.has(name)) { refs.el.remove(); rows.delete(name); }
    emptyEl.remove();
    m.order.forEach((name, i) => {
      let refs = rows.get(name);
      if (!refs) { refs = createRow(name); rows.set(name, refs); }
      listEl.append(refs.el);
      const entry = catalog.get(name);
      refs.nameText.textContent = name;
      refs.kindValue.textContent = entry?.moduleTitle ?? '—';
      refs.modelValue.textContent = entry?.model ?? '—';
      const failed = unavailable.has(name);
      const active = current === name;
      refs.status.dataset.tone = failed ? 'error' : active ? 'active' : '';
      refs.status.textContent = failed ? `! ${S.unavailable}` : active ? `● ${S.inUse}` : '';
      // 原因优先后端的标记失效读数（计数/错误摘要/下次探测），没有时用 readiness 的原因。
      const downInfo = backendDown.get(name);
      refs.note.textContent = downInfo
        ? S.downNote(downInfo.failures, downInfo.lastError, probeTime(downInfo.nextProbeAt))
        : failed ? (entry?.failReason ?? '') : '';
      refs.note.hidden = !refs.note.textContent;
      refs.el.classList.toggle('is-unavailable', failed);
      refs.el.classList.toggle('is-active', active && !failed);
      refs.up.disabled = i === 0;
      refs.down.disabled = i === m.order.length - 1;
    });
    if (!m.order.length) {
      emptyEl.textContent = catalog.size ? S.emptyList : S.noProviders;
      listEl.append(emptyEl);
    }
    // 详情列：实际当前供应商的读数（接管时为顺序首个可用者，未接管时为手动当前端点）。
    const currentEntry = current ? catalog.get(current) : undefined;
    const currentDown = current ? backendDown.get(current) : undefined;
    detailNameValue.textContent = current ?? '—';
    detailKindValue.textContent = currentEntry?.moduleTitle ?? '—';
    detailModelValue.textContent = currentEntry?.model ?? '—';
    detailProbeValue.textContent = currentDown ? (probeTime(currentDown.nextProbeAt) ?? '—') : '—';
    detailDesc.textContent = currentDown
      ? S.downNote(currentDown.failures, currentDown.lastError, probeTime(currentDown.nextProbeAt))
      : orderDesc.textContent;
    reflow?.play();
  }

  // Dragging reorders the cards (console/base/drag.ts, wired exactly as on the providers page:
  // a press anywhere on the card lifts it, controls excluded; the grip is the visible handle).
  // The up/down buttons mirror it for keyboards.
  let dragged: HTMLElement | null = null;
  let beforeNames: string[] = [];
  dragList(listEl, {
    pick(target) {
      if (target.closest('button, a, input, select, textarea')) return null;
      return target.closest<HTMLElement>('.connection-card');
    },
    lifted(el) { dragged = el; beforeNames = state ? [...state.modes[state.mode].order] : []; },
    locate(y) {
      if (!dragged) return;
      const others = rowEls().filter((el) => el !== dragged);
      const over = others.find((el) => { const box = settledBox(el); return y >= box.top && y <= box.bottom; })
        ?? others.find((el) => settledBox(el).top > y);
      const next = !over ? null
        : y > settledBox(over).top + settledBox(over).height / 2 && y <= settledBox(over).bottom
          ? over.nextElementSibling
          : over;
      moveGap(dragged, listEl, next, rowEls());
    },
    drop(el, copyTop) {
      dragged = null;
      if (!state) return;
      setOrder(state, state.mode, rowEls().map((row) => row.dataset.name!));
      saveOrder();
      paint();
      const delta = copyTop - el.getBoundingClientRect().top;
      slideFrom([[el, 0, delta]], {
        duration: cssMs(el, '--motion-base', 200),
        easing: cssEasing(doc.defaultView, '--motion-out', 'cubic-bezier(.32,.72,0,1)'),
        axis: 'y',
      });
    },
    cancel() {
      const gap = dragged;
      dragged = null;
      if (!gap) return;
      const nextName = beforeNames[beforeNames.indexOf(gap.dataset.name!) + 1];
      const nextEl = nextName ? rowEls().find((el) => el.dataset.name === nextName) ?? null : null;
      moveGap(gap, listEl, nextEl, rowEls());
    },
    layer: listEl,
    scroller: listEl,
    copyClass: 'connection-drag-copy',
  }, signal);

  void (async (): Promise<void> => {
    let list: ProviderLite[] = [];
    let loadError: string | null = null;
    try {
      const data = await get<{ providers?: Array<{ name?: unknown; model?: unknown; moduleTitle?: unknown; readiness?: unknown; active?: unknown }> }>('/api/providers', { signal });
      list = (data?.providers ?? []).flatMap((p) => {
        if (typeof p?.name !== 'string' || !p.name) return [];
        const readiness = p.readiness && typeof p.readiness === 'object'
          ? p.readiness as { state?: unknown; reason?: unknown } : null;
        return [{
          name: p.name,
          model: typeof p.model === 'string' ? p.model : null,
          moduleTitle: typeof p.moduleTitle === 'string' ? p.moduleTitle : undefined,
          failed: readiness !== null && typeof readiness.state === 'string' && readiness.state !== 'ready',
          failReason: typeof readiness?.reason === 'string' && readiness.reason ? readiness.reason : null,
          active: p.active === true,
        }];
      });
    } catch (err) {
      loadError = err instanceof Error ? err.message : String(err);
    }
    if (signal.aborted) return;
    catalog = new Map(list.map((p) => [p.name, p]));
    const names = list.map((p) => p.name);

    // 顺序与阈值以后端 companion 配置为准；读取失败时按空配置显示名单原序并提示一行。
    let values: { enabled?: unknown; normalOrder?: unknown; devOrder?: unknown; threshold?: unknown } | null = null;
    let configError: string | null = null;
    try {
      const data = await get<{ groups?: Array<{ group?: { id?: unknown }; values?: Record<string, unknown> }> }>('/api/config', { signal });
      const entry = data?.groups?.find((g) => g.group?.id === AUTOSELECT_GROUP);
      const v = entry?.values ?? {};
      values = { enabled: v[ENABLED_KEY], normalOrder: v[NORMAL_ORDER_KEY], devOrder: v[DEV_ORDER_KEY], threshold: v[THRESHOLD_KEY] };
    } catch (err) {
      configError = errMsg(err);
    }
    if (signal.aborted) return;
    if (values) {
      autoEnabled = values.enabled === true;
      autoSwitch.setChecked(autoEnabled);
      orderLive.normal = parseBackendOrder(values.normalOrder).length > 0;
      orderLive.dev = parseBackendOrder(values.devOrder).length > 0;
    }

    // 一次性迁移：后端两条顺序皆空且本机原型有存档时，把原型顺序与阈值写入后端一次，
    // 成功后删除本地存档；之后一律以后端为准。后端非空（哪怕只配了一条）不再看本地存档。
    const prototype = parseStored(readStored(), names);
    const backendEmpty = values !== null
      && parseBackendOrder(values.normalOrder).length === 0
      && parseBackendOrder(values.devOrder).length === 0;
    if (backendEmpty && prototype) {
      prototype.mode = 'normal';
      state = prototype;
      try {
        await setConfig(AUTOSELECT_GROUP, {
          [NORMAL_ORDER_KEY]: prototype.modes.normal.order.join(','),
          [DEV_ORDER_KEY]: prototype.modes.dev.order.join(','),
          [THRESHOLD_KEY]: prototype.threshold,
        }, { signal });
        clearStored();
        orderLive.normal = prototype.modes.normal.order.length > 0;
        orderLive.dev = prototype.modes.dev.order.length > 0;
      } catch (err) {
        if (!signal.aborted) notice(S.backendFailed(errMsg(err)));
      }
    } else {
      state = backendState(values ?? {}, names);
    }
    if (signal.aborted) return;
    if (loadError) notice(S.loadFailed(loadError));
    else if (configError) notice(S.backendFailed(configError));
    paint(false);

    // 后端失效状态：挂载读一次，页面打开期间每 STATUS_POLL_MS 刷新一次；读失败保留上一份读数。
    const refreshStatus = async (): Promise<void> => {
      try {
        const data = await get<{ autoSelect?: unknown }>('/api/status', { signal });
        if (signal.aborted) return;
        backendDown = downFromStatus((data?.autoSelect as { providers?: unknown } | undefined)?.providers);
        const en = enabledOf(data?.autoSelect);
        if (en !== null && !switchPending && en !== autoEnabled) {
          autoEnabled = en;
          autoSwitch.setChecked(en);
        }
        paint(false);
      } catch { /* keep the last reading; the next poll retries */ }
    };
    void refreshStatus();
    const timer = setInterval(() => { if (!signal.aborted) void refreshStatus(); }, STATUS_POLL_MS);
    signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  })();
}

export const autoselectPage: Page = {
  route: 'autoselect',
  label: S.navLabel,
  icon: 'sliders',
  mount: mountAutoSelect,
};
