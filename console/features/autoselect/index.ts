/**
 * 「自动选择」：模型供应商下的二级真实供应商排序预览页。普通/开发双模式各自维护供应商优先顺序，
 * 当前使用是当前模式列表第一个可用条目的只读派生徽标（卡片的 is-active 与状态行同源于供应商卡的呈现）。
 * 名单只读消费 `GET /api/providers` 的公开路由（名称/模型/模块标题与 readiness 展示字段），读取失败或为空时
 * 只显示失败/空态说明；顺序、当前模式与跳过阈值仅存本机 localStorage，未接后端，不改变供应商配置。
 * 行渲染复用供应商页的 connection-card 卡片类名与结构（见 advanced/features/providers），
 * 专有控件（手柄、上下移、页签、阈值）只加 autoselect.css 的最小规则。
 */
import { get } from '../../base/api.ts';
import { dragList, moveGap, settledBox } from '../../base/drag.ts';
import { cssEasing, measureReflow, slideFrom } from '../../base/motion.ts';
import type { Page, PageContext } from '../../base/page.ts';
import { pageIntro } from '../../base/ui/page.ts';
import { cssMs } from 'cortico-world-desktop-pet/web/motion-frames.js';
import {
  currentOf, moveBy, parseStored, seedState, serialize, setOrder,
  DEFAULT_THRESHOLD, STORAGE_KEY,
  type AutoMode, type AutoSelectState,
} from './state.ts';
import { S } from './strings.ts';

/**
 * Only the display fields of a provider entry are consumed. `failed` mirrors the providers
 * page's readiness tone: the entry's readiness state is not 'ready'. An entry without a
 * readiness field counts as available. `failReason` is the readiness reason when present.
 */
interface ProviderLite { name: string; model: string | null; moduleTitle?: string; failed: boolean; failReason: string | null }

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
  const readStored = (): string | null => { try { return storage?.getItem(STORAGE_KEY) ?? null; } catch { return null; } };
  const save = (): void => { if (!state) return; try { storage?.setItem(STORAGE_KEY, serialize(state)); } catch { /* Storage may be unavailable. */ } };

  let catalog = new Map<string, ProviderLite>();

  const intro = pageIntro(ui, S.pageTitle);
  const noticeLine = ui.msgline('', true);
  noticeLine.hidden = true;

  const thresholdInput = ui.input({
    type: 'number',
    value: String(DEFAULT_THRESHOLD),
    onChange: (v) => {
      if (!state) return;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1) { thresholdInput.value = String(state.threshold); return; }
      state.threshold = n;
      save();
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
      save();
      paint();
    },
  });
  const controls = ui.h('div', 'autoselect-controls');
  controls.append(modes.el, thresholdField, thresholdHint);
  intro.append(controls);

  const orderSection = ui.section(S.orderTitle(S.modeNormal), S.loading);
  const orderHeading = orderSection.querySelector('h4')!;
  const orderDesc = orderSection.querySelector('.sectiondesc')!;
  const listEl = ui.h('div', 'connection-cards');
  const emptyEl = ui.placeholder(S.loading);
  listEl.append(emptyEl);

  const foot = ui.h('p', 'muted autoselect-foot', S.footnote(STORAGE_KEY));

  root.append(intro, noticeLine, orderSection, listEl, foot);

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

    const up = ui.button('↑', { size: 'sm', onClick: () => { if (!state) return; moveBy(state, state.mode, name, -1); save(); paint(); } });
    up.setAttribute('aria-label', S.moveUp);
    up.title = S.moveUp;
    const down = ui.button('↓', { size: 'sm', onClick: () => { if (!state) return; moveBy(state, state.mode, name, 1); save(); paint(); } });
    down.setAttribute('aria-label', S.moveDown);
    down.title = S.moveDown;
    const actions = ui.h('div', 'autoselect-actions');
    actions.append(up, down);
    el.append(title, facts, status, note, actions);
    return { el, nameText, kindValue, modelValue, status, note, up, down };
  }

  function paint(animate = true): void {
    const st = state;
    if (!st) return;
    const mode = st.mode;
    const m = st.modes[mode];
    const unavailable = new Set([...catalog.values()].filter((p) => p.failed).map((p) => p.name));
    const current = currentOf(st, mode, unavailable);
    const allUnavailable = catalog.size > 0 && unavailable.size === catalog.size;
    const modeLabel = mode === 'normal' ? S.modeNormal : S.modeDev;
    orderHeading.textContent = S.orderTitle(modeLabel);
    orderDesc.textContent = current ? S.usingNow(current) : allUnavailable ? S.allUnavailable : catalog.size ? S.emptyList : S.noProviders;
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
      const failed = entry?.failed ?? false;
      const active = current === name;
      refs.status.dataset.tone = failed ? 'error' : active ? 'active' : '';
      refs.status.textContent = failed ? `! ${S.unavailable}` : active ? `● ${S.inUse}` : '';
      refs.note.textContent = failed ? (entry?.failReason ?? '') : '';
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
      save();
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
      const data = await get<{ providers?: Array<{ name?: unknown; model?: unknown; moduleTitle?: unknown; readiness?: unknown }> }>('/api/providers', { signal });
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
        }];
      });
    } catch (err) {
      loadError = err instanceof Error ? err.message : String(err);
    }
    if (signal.aborted) return;
    catalog = new Map(list.map((p) => [p.name, p]));
    const names = list.map((p) => p.name);
    state = parseStored(readStored(), names) ?? seedState(names);
    noticeLine.hidden = !loadError;
    noticeLine.textContent = loadError ? S.loadFailed(loadError) : '';
    save();
    paint(false);
  })();
}

export const autoselectPage: Page = {
  route: 'autoselect',
  label: S.navLabel,
  icon: 'sliders',
  mount: mountAutoSelect,
};
