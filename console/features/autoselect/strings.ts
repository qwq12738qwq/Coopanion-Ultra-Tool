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

/** LLM 自动选择的原型文案：排序、阈值、冷却与探测的全部用户可见字符串。 */
const zh = {
  navLabel: '自动选择',
  pageTitle: '自动选择',
  modeNormal: '普通模式',
  modeDev: '开发模式',
  thresholdLabel: '连续失败阈值',
  probeEvery: (min: number) => `探测间隔 ${min} 分钟`,
  nextProbeIn: (min: number) => `下次探测 ${min} 分钟后`,
  orderTitle: (mode: string) => `${mode}优先顺序`,
  usingNow: (name: string) => `当前使用：${name}`,
  emptyList: '列表为空：尚未加入任何供应商，请从下方「未加入」区加入。',
  allCooling: '全部冷却中：等待下次探测恢复，或对一行点「立即探测（模拟）」。',
  inUse: '使用中',
  cooling: '冷却中',
  failCount: (n: number, x: number) => `连续失败 ${n}/${x}`,
  simFail: '模拟失败',
  simSuccess: '模拟成功',
  probeNow: '立即探测（模拟）',
  moveUp: '上移',
  moveDown: '下移',
  dragReorder: '拖动排序',
  remove: '移除',
  removeTitle: '只移出自动选择序列，不删除供应商本身',
  add: '加入',
  notJoinedTitle: '未加入',
  notJoinedHint: '加入后排到当前模式列表尾部。',
  allJoined: '全部供应商已加入当前模式。',
  demoData: '原型数据',
  demoFallback: '未读取到供应商列表，显示原型数据。',
  footnote: (key: string) => `原型页：排序、阈值、冷却与探测状态仅保存在本机浏览器（localStorage 键：${key}），未接入后端，不改变供应商配置。正式接入时探测由后端执行，前端只读状态。`,
  loading: '加载中…',
};

export const en: typeof zh = {
  navLabel: 'Auto-select',
  pageTitle: 'Auto-select',
  modeNormal: 'Normal mode',
  modeDev: 'Development mode',
  thresholdLabel: 'Consecutive failures',
  probeEvery: (min: number) => `Probe every ${min} min`,
  nextProbeIn: (min: number) => `Next probe in ${min} min`,
  orderTitle: (mode: string) => `${mode} priority order`,
  usingNow: (name: string) => `In use now: ${name}`,
  emptyList: 'List is empty: add a provider from “Not added” below.',
  allCooling: 'All cooling down: wait for the next probe, or use “Probe now (simulated)” on a row.',
  inUse: 'In use',
  cooling: 'Cooling',
  failCount: (n: number, x: number) => `Failures ${n}/${x} in a row`,
  simFail: 'Simulate failure',
  simSuccess: 'Simulate success',
  probeNow: 'Probe now (simulated)',
  moveUp: 'Move up',
  moveDown: 'Move down',
  dragReorder: 'Drag to reorder',
  remove: 'Remove',
  removeTitle: 'Removes it from auto-select only; the provider itself stays',
  add: 'Add',
  notJoinedTitle: 'Not added',
  notJoinedHint: 'Added providers go to the end of the current mode’s list.',
  allJoined: 'Every provider is already in the current mode.',
  demoData: 'Prototype data',
  demoFallback: 'No provider list could be read; showing prototype data.',
  footnote: (key: string) => `Prototype: order, threshold, cooldown and probe state live only in this browser (localStorage key: ${key}); not connected to a backend and never changes provider configuration. Once connected, probes run on the backend and this page only reads state.`,
  loading: 'Loading…',
};

export const S = pick({
  zh, en, 'zh-Hant': zhHant, ja, ko, fr, de, 'es-419': es419, 'pt-BR': ptBR, it, ru,
});
