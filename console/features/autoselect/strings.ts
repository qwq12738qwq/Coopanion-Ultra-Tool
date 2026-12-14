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

/** LLM 自动选择页的文案：排序、阈值与后端生效/探测恢复语义。 */
const zh = {
  navLabel: '自动选择',
  pageTitle: '自动选择',
  modeNormal: '普通模式',
  modeDev: '开发模式',
  thresholdLabel: '连续失败几次后跳过',
  thresholdHint: '同一个供应商连续失败达到这个次数，就跳过它改用下一个。',
  orderTitle: (mode: string) => `${mode}优先顺序`,
  usingNow: (name: string) => `当前使用：${name}`,
  emptyList: '列表为空：尚未加入任何供应商，请从下方「未加入」区加入。',
  noProviders: '暂无供应商。添加供应商后将在这里列出。',
  inUse: '使用中',
  unavailable: '不可用',
  allUnavailable: '暂无可用供应商：列表中的供应商当前都不可用。',
  moveUp: '上移',
  moveDown: '下移',
  dragReorder: '拖动排序',
  loadFailed: (msg: string) => `供应商列表读取失败：${msg}`,
  backendFailed: (msg: string) => `后端配置同步失败：${msg}`,
  downNote: (failures: number, error: string | null, nextProbe: string | null) => `后端标记失效：连续失败 ${failures} 次${error ? `，${error}` : ''}${nextProbe ? `，${nextProbe} 再探测` : ''}`,
  enabledLabel: '启用自动选择',
  closedManual: '已关闭：按模型供应商页的手动切换',
  fallbackManual: (name: string) => `当前使用（手动回落）：${name}`,
  detailTitle: '当前供应商',
  nextProbeLabel: '下次探测',
  strategyNote: '切换策略：当前模式顺序中第一个可用供应商正在使用；同一供应商连续失败达到阈值后标记失效，顺延到下一个，失效供应商每小时探测一次，恢复后回到原来的位置。关闭顶部开关后全部按手动切换。在左侧列表拖动卡片调整顺序。',
  footnote: (key: string) => `顺序与次数保存在后端配置，按当前模式顺序生效：当前使用第一个可用供应商，连续失败达到次数时顺延到下一个；失效供应商每小时探测一次，恢复后回到原来的位置。顶部开关关闭时，顺序与次数只保存在后端不起作用，一切按模型供应商页的手动切换。本机旧原型（localStorage 键：${key}）只在后端配置为空时一次性迁移，之后不再读取。`,
  loading: '加载中…',
};

export const en: typeof zh = {
  navLabel: 'Auto-select',
  pageTitle: 'Auto-select',
  modeNormal: 'Normal mode',
  modeDev: 'Development mode',
  thresholdLabel: 'Consecutive failures before skipping',
  thresholdHint: 'When the same provider fails this many times in a row, it is skipped and the next one takes over.',
  orderTitle: (mode: string) => `${mode} priority order`,
  usingNow: (name: string) => `In use now: ${name}`,
  emptyList: 'List is empty: add a provider from “Not added” below.',
  noProviders: 'No providers yet. They will appear here once added.',
  inUse: 'In use',
  unavailable: 'Unavailable',
  allUnavailable: 'No provider available: every provider in the list is currently unavailable.',
  moveUp: 'Move up',
  moveDown: 'Move down',
  dragReorder: 'Drag to reorder',
  loadFailed: (msg: string) => `Failed to read the provider list: ${msg}`,
  backendFailed: (msg: string) => `Backend configuration sync failed: ${msg}`,
  downNote: (failures: number, error: string | null, nextProbe: string | null) => `Marked unavailable by the backend: ${failures} consecutive failures${error ? `, ${error}` : ''}${nextProbe ? `, next probe ${nextProbe}` : ''}`,
  enabledLabel: 'Enable automatic selection',
  closedManual: 'Off: the manual switch on the Model connections page applies',
  fallbackManual: (name: string) => `In use now (manual fallback): ${name}`,
  detailTitle: 'Current provider',
  nextProbeLabel: 'Next probe',
  strategyNote: 'Switching policy: the first available provider in the current mode order is in use. When a provider fails that many times in a row it is marked unavailable and the next one takes over; unavailable providers are probed hourly and return to their place once they pass. With the switch at the top off, everything follows the manual choice. Drag cards in the list on the left to reorder.',
  footnote: (key: string) => `Order and threshold live in the backend configuration and apply per mode: the first available provider in the current mode's order is in use, and after that many consecutive failures the next one takes over. Unavailable providers are probed hourly and return to their place once they pass. With the switch at the top off, order and threshold are only kept in the backend and do nothing; the manual switch on the Model connections page applies. The old local prototype (localStorage key: ${key}) is migrated once, only while the backend configuration is empty, and never read again.`,
  loading: 'Loading…',
};

export const S = pick({
  zh, en, 'zh-Hant': zhHant, ja, ko, fr, de, 'es-419': es419, 'pt-BR': ptBR, it, ru,
});
