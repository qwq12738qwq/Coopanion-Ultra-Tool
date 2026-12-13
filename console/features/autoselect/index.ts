/**
 * 「自动选择」原型页（真实供应商排序预览）：普通/开发双模式各自维护供应商优先顺序，
 * 当前使用是当前模式列表第一项的只读派生徽标。名单只读消费 `GET /api/providers` 的公开路由
 * （仅名称/模型等展示字段），读取失败或为空时只显示失败/空态说明；
 * 顺序、当前页签与计划阈值仅存本机 localStorage，未接后端，不改变供应商配置。
 */
import { get } from '../../base/api.ts';
import { dragList, moveGap, settledBox } from '../../base/drag.ts';
import { cssEasing, measureReflow, slideFrom } from '../../base/motion.ts';
import type { Page, PageContext } from '../../base/page.ts';
import { intro as pageIntro } from '../intro.ts';
import { cssMs } from 'cortico-world-desktop-pet/web/motion-frames.js';
import {
  addTo, currentOf, moveBy, parseStored, removeFrom, seedState, serialize, setOrder,
  DEFAULT_THRESHOLD, STORAGE_KEY,
  type AutoMode, type AutoSelectState,
} from './state.ts';
import { S } from './strings.ts';

/** Only the display fields of a provider entry are consumed. */
interface ProviderLite { name: string; model: string | null; moduleTitle?: string }

interface RowRefs {
  el: HTMLElement;
  nameEl: HTMLElement;
  badgeSlot: HTMLElement;
  sub: HTMLElement;
  up: HTMLButtonElement;
  down: HTMLButtonElement;
}

export function mountAutoSelect(ctx: PageContext): void {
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
  controls.append(ui.field(S.thresholdLabel, thresholdInput), modes.el);

  const orderSheet = ui.sheet({ title: S.orderTitle(S.modeNormal) });
  const orderTitle = orderSheet.el.querySelector('h3')!;
  const currentLine = ui.h('div', 'autoselect-current');
  currentLine.setAttribute('role', 'status');
  const listEl = ui.h('div', 'autoselect-list');
  const emptyEl = ui.placeholder(S.loading);
  listEl.append(emptyEl);
  orderSheet.body.append(currentLine, listEl);

  const notJoinedSheet = ui.sheet({ title: S.notJoinedTitle });
  const notJoinedHint = ui.h('p', 'muted autoselect-hint', S.notJoinedHint);
  const notJoinedEl = ui.h('div', 'autoselect-notjoined');
  notJoinedSheet.body.append(notJoinedHint, notJoinedEl);

  const foot = ui.h('p', 'muted autoselect-foot', S.footnote(STORAGE_KEY));

  root.append(intro, noticeLine, controls, orderSheet.el, notJoinedSheet.el, foot);

  const rows = new Map<string, RowRefs>();
  const rowEls = (): HTMLElement[] =>
    [...listEl.querySelectorAll<HTMLElement>(':scope > .autoselect-row:not(.autoselect-drag-copy)')];

  function createRow(name: string): RowRefs {
    const el = ui.h('div', 'autoselect-row');
    el.dataset.name = name;
    const grip = ui.h('span', 'autoselect-grip', '⠿');
    grip.title = S.dragReorder;
    const main = ui.h('div', 'autoselect-main');
    const nameLine = ui.h('div', 'autoselect-nameline');
    const nameEl = ui.h('span', 'autoselect-name', name);
    const badgeSlot = ui.h('span', 'autoselect-badge');
    nameLine.append(nameEl, badgeSlot);
    const sub = ui.h('div', 'autoselect-sub');
    main.append(nameLine, sub);

    const up = ui.button('↑', { size: 'sm', onClick: () => { if (!state) return; moveBy(state, state.mode, name, -1); save(); paint(); } });
    up.setAttribute('aria-label', S.moveUp);
    up.title = S.moveUp;
    const down = ui.button('↓', { size: 'sm', onClick: () => { if (!state) return; moveBy(state, state.mode, name, 1); save(); paint(); } });
    down.setAttribute('aria-label', S.moveDown);
    down.title = S.moveDown;
    const remove = ui.button(S.remove, { size: 'sm', onClick: () => { if (!state) return; removeFrom(state, state.mode, name); save(); paint(); } });
    remove.title = S.removeTitle;
    const actions = ui.h('div', 'autoselect-actions');
    actions.append(up, down, remove);
    el.append(grip, main, actions);
    return { el, nameEl, badgeSlot, sub, up, down };
  }

  function paint(animate = true): void {
    const st = state;
    if (!st) return;
    const mode = st.mode;
    const m = st.modes[mode];
    const current = currentOf(st, mode);
    const modeLabel = mode === 'normal' ? S.modeNormal : S.modeDev;
    orderTitle.textContent = S.orderTitle(modeLabel);
    if (modes.value !== mode) modes.setValue(mode);
    if (doc.activeElement !== thresholdInput) thresholdInput.value = String(st.threshold);

    currentLine.textContent = current ? S.usingNow(current) : S.emptyList;
    currentLine.classList.toggle('is-empty', !current);

    const reflow = animate ? measureReflow(listEl, ':scope > .autoselect-row', (el) => el.classList.contains('autoselect-drag-copy') ? undefined : el.dataset.name) : null;
    const wanted = new Set(m.order);
    for (const [name, refs] of rows) if (!wanted.has(name)) { refs.el.remove(); rows.delete(name); }
    emptyEl.remove();
    m.order.forEach((name, i) => {
      let refs = rows.get(name);
      if (!refs) { refs = createRow(name); rows.set(name, refs); }
      listEl.append(refs.el);
      const entry = catalog.get(name);
      refs.nameEl.textContent = name;
      refs.sub.textContent = entry?.model ?? entry?.moduleTitle ?? '';
      refs.badgeSlot.replaceChildren(...(current === name ? [ui.pill(S.inUse, 'on')] : []));
      refs.el.classList.toggle('is-current', current === name);
      refs.up.disabled = i === 0;
      refs.down.disabled = i === m.order.length - 1;
    });
    if (!m.order.length) {
      emptyEl.textContent = catalog.size ? S.emptyList : S.noProviders;
      listEl.append(emptyEl);
    }

    const notJoined = [...catalog.keys()].filter((name) => !wanted.has(name));
    notJoinedEl.replaceChildren();
    if (!catalog.size) {
      notJoinedEl.append(ui.placeholder(S.noProviders));
    } else if (!notJoined.length) {
      notJoinedEl.append(ui.placeholder(S.allJoined));
    } else {
      for (const name of notJoined) {
        const entry = catalog.get(name);
        const row = ui.h('div', 'autoselect-row is-notjoined');
        const main = ui.h('div', 'autoselect-main');
        const subLine = ui.h('div', 'autoselect-subline');
        subLine.append(ui.h('span', 'autoselect-sub', entry?.model ?? entry?.moduleTitle ?? ''));
        main.append(ui.h('div', 'autoselect-nameline', name), subLine);
        const add = ui.button(S.add, {
          size: 'sm',
          onClick: () => { if (!state) return; addTo(state, state.mode, name); save(); paint(); },
        });
        row.append(main, add);
        notJoinedEl.append(row);
      }
    }
    reflow?.play();
  }

  // Dragging by the grip reorders the list (console/base/drag.ts, as on the providers page);
  // the reordered rows are reflowed on drop, and the up/down buttons mirror it for keyboards.
  let dragged: HTMLElement | null = null;
  let beforeNames: string[] = [];
  dragList(listEl, {
    pick(target) {
      const grip = target.closest('.autoselect-grip');
      return grip ? grip.closest<HTMLElement>('.autoselect-row') : null;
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
    copyClass: 'autoselect-drag-copy',
  }, signal);

  void (async (): Promise<void> => {
    let list: ProviderLite[] = [];
    let loadError: string | null = null;
    try {
      const data = await get<{ providers?: Array<{ name?: unknown; model?: unknown; moduleTitle?: unknown }> }>('/api/providers', { signal });
      list = (data?.providers ?? []).flatMap((p) => (
        typeof p?.name === 'string' && p.name
          ? [{ name: p.name, model: typeof p.model === 'string' ? p.model : null, moduleTitle: typeof p.moduleTitle === 'string' ? p.moduleTitle : undefined }]
          : []
      ));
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
