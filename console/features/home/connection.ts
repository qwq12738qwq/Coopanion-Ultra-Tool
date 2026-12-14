/**
 * 首页模型卡的读数合成：自动选择接管时以供应商名单里实际当前条目的真值呈现，未接管时原样
 * 返回手动读数。本文件无运行时导入（状态与名单条目只取结构形状），故节点侧单测可直接引用，
 * 不把浏览器侧模块图拉进主 typecheck。
 */

/** `/api/status` 里首页读到的字段子集（手动模型连接 + 自动选择状态面）。 */
export interface ConnectionStatusLike {
  modelConnection?: { ready: boolean; name: string; model: string | null; module: string; moduleTitle: string; baseUrl?: string } | null;
  autoSelect?: { takeover?: boolean; source?: string; current?: string | null } | null;
}

export type ModelConnection = NonNullable<ConnectionStatusLike['modelConnection']>;

/** One provider-list entry as the home page reads it (`GET /api/providers`). */
export interface ProviderListEntry {
  name?: unknown; model?: unknown; module?: unknown; moduleTitle?: unknown; baseUrl?: unknown;
  readiness?: { state?: unknown };
}

/**
 * 自动选择接管时以供应商名单里实际当前条目的读数为准（ready/模块标题/模型全取名单真值）；
 * 未接管或名单里找不到该条目时原样返回手动读数（`modelConnection`）。
 */
export function effectiveConnection(
  st: ConnectionStatusLike,
  providers: readonly ProviderListEntry[] | undefined,
): ConnectionStatusLike['modelConnection'] {
  const current = st.autoSelect?.takeover === true && typeof st.autoSelect.current === 'string' && st.autoSelect.current
    ? st.autoSelect.current : null;
  if (!current) return st.modelConnection;
  const hit = (providers ?? []).find((p) => p.name === current);
  if (!hit) return st.modelConnection;
  return {
    ready: hit.readiness?.state === 'ready',
    name: current,
    model: typeof hit.model === 'string' ? hit.model : null,
    module: typeof hit.module === 'string' ? hit.module : '',
    moduleTitle: typeof hit.moduleTitle === 'string' ? hit.moduleTitle : current,
    baseUrl: typeof hit.baseUrl === 'string' ? hit.baseUrl : undefined,
  };
}
