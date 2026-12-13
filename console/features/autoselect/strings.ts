import { pick } from '../../base/language.ts';
import { S as zhHant } from './strings.zh-Hant.ts';
import { S as ja } from './strings.ja.ts';
import { S as ko } from './strings.ko.ts';
import { S as fr } from './strings.fr.ts';
import { S as de } from './strings.de.ts';
import { S as es419 } from './strings.es-419.ts';
import { S as ptBR } from './strings.pt-BR.ts';
import { S as it } from './strings.it.ts';
import { S as ru } from './strings.ru.ts';

/** LLM 自动选择预览页的文案：排序、加入/移除与接入后端后的生效语义。 */
const zh = {
  navLabel: '自动选择',
  pageTitle: '自动选择',
  modeNormal: '普通模式',
  modeDev: '开发模式',
  thresholdLabel: '计划阈值',
  orderTitle: (mode: string) => `${mode}优先顺序`,
  usingNow: (name: string) => `当前使用：${name}`,
  emptyList: '列表为空：尚未加入任何供应商，请从下方「未加入」区加入。',
  noProviders: '暂无供应商。添加供应商后将在这里列出。',
  inUse: '使用中',
  moveUp: '上移',
  moveDown: '下移',
  dragReorder: '拖动排序',
  remove: '移除',
  removeTitle: '只移出自动选择序列，不删除供应商本身',
  add: '加入',
  notJoinedTitle: '未加入',
  notJoinedHint: '加入后排到当前模式列表尾部。',
  allJoined: '全部供应商已加入当前模式。',
  loadFailed: (msg: string) => `供应商列表读取失败：${msg}`,
  footnote: (key: string) => `原型页：仅预览供应商排序，不改变供应商配置，接后端后生效——连续失败达到计划阈值时顺延到下一个供应商，每小时探测恢复，探测由后端执行、前端只读状态。排序与阈值仅存本机浏览器（localStorage 键：${key}）。`,
  loading: '加载中…',
};

export const en: typeof zh = {
  navLabel: 'Auto-select',
  pageTitle: 'Auto-select',
  modeNormal: 'Normal mode',
  modeDev: 'Development mode',
  thresholdLabel: 'Planned threshold',
  orderTitle: (mode: string) => `${mode} priority order`,
  usingNow: (name: string) => `In use now: ${name}`,
  emptyList: 'List is empty: add a provider from “Not added” below.',
  noProviders: 'No providers yet. They will appear here once added.',
  inUse: 'In use',
  moveUp: 'Move up',
  moveDown: 'Move down',
  dragReorder: 'Drag to reorder',
  remove: 'Remove',
  removeTitle: 'Removes it from auto-select only; the provider itself stays',
  add: 'Add',
  notJoinedTitle: 'Not added',
  notJoinedHint: 'Added providers go to the end of the current mode’s list.',
  allJoined: 'Every provider is already in the current mode.',
  loadFailed: (msg: string) => `Failed to read the provider list: ${msg}`,
  footnote: (key: string) => `Prototype: previews provider order only, never changes provider configuration, and takes effect once connected — after the planned number of consecutive failures it moves to the next provider, providers recover on an hourly probe, and probes run on the backend while this page only reads state. Order and threshold live only in this browser (localStorage key: ${key}).`,
  loading: 'Loading…',
};

export const S = pick({
  zh, en, 'zh-Hant': zhHant, ja, ko, fr, de, 'es-419': es419, 'pt-BR': ptBR, it, ru,
});
