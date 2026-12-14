import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  navLabel: '自動選択',
  pageTitle: '自動選択',
  modeNormal: '通常モード',
  modeDev: '開発モード',
  thresholdLabel: '計画しきい値',
  orderTitle: (mode: string) => `${mode}の優先順序`,
  usingNow: (name: string) => `使用中：${name}`,
  emptyList: 'リストが空です。「未追加」からプロバイダーを追加してください。',
  noProviders: 'プロバイダーはまだありません。追加されるとここに表示されます。',
  inUse: '使用中',
  moveUp: '上へ移動',
  moveDown: '下へ移動',
  dragReorder: 'ドラッグで並べ替え',
  loadFailed: (msg: string) => `プロバイダーリストの読み込みに失敗しました：${msg}`,
  footnote: (key: string) => `プロトタイプページ：プロバイダーの並び順のプレビューのみで、プロバイダー設定は変更されず、バックエンド接続後に有効になります——連続失敗が計画しきい値に達すると次のプロバイダーに移り、1時間ごとの探査で回復します。探査はバックエンドが実行し、このページは状態を読むだけです。並び順としきい値はこのブラウザー（localStorage キー：${key}）にのみ保存されます。`,
  loading: '読み込み中…',
};
