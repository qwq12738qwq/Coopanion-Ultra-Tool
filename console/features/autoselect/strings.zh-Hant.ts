import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  navLabel: '自動選擇',
  pageTitle: '自動選擇',
  modeNormal: '一般模式',
  modeDev: '開發模式',
  thresholdLabel: '連續失敗幾次後跳過',
  thresholdHint: '同一個供應商連續失敗達到這個次數，就跳過它改用下一個。只保存數值，接後端後生效。',
  orderTitle: (mode: string) => `${mode}優先順序`,
  usingNow: (name: string) => `目前使用：${name}`,
  emptyList: '清單為空：尚未加入任何供應商，請從下方「未加入」區加入。',
  noProviders: '暫無供應商。加入供應商後將在此列出。',
  inUse: '使用中',
  unavailable: '不可用',
  allUnavailable: '暫無可用供應商：清單中的供應商目前都不可用。',
  moveUp: '上移',
  moveDown: '下移',
  dragReorder: '拖動排序',
  loadFailed: (msg: string) => `供應商清單讀取失敗：${msg}`,
  footnote: (key: string) => `原型頁：僅預覽供應商排序，不改變供應商配置，接後端後生效——連續失敗達到上述次數時順延到下一個供應商，每小時探測恢復，探測由後端執行、前端只讀狀態。排序與次數僅存本機瀏覽器（localStorage 鍵：${key}）。`,
  loading: '載入中…',
};
