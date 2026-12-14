/**
 * 首页模型卡读数（console/features/home/connection.ts 的 `effectiveConnection`）：自动选择接管时以
 * 供应商名单里实际当前条目的真值呈现，未接管或名单缺条目时原样返回手动读数。
 */
import { describe, expect, it } from 'vitest';
import { effectiveConnection, type ConnectionStatusLike } from '../console/features/home/connection.ts';

const manual: ConnectionStatusLike = {
  modelConnection: { ready: true, name: 'manual-a', model: 'model-a', module: 'coo', moduleTitle: 'Manual A', baseUrl: 'https://a.invalid' },
};
const list = [
  { name: 'manual-a', model: 'model-a', module: 'coo', moduleTitle: 'Manual A', baseUrl: 'https://a.invalid', readiness: { state: 'ready' } },
  { name: 'auto-b', model: 'model-b', module: 'openai', moduleTitle: 'Auto B', baseUrl: 'https://b.invalid', readiness: { state: 'ready' } },
  { name: 'auto-c', model: 'model-c', module: 'anthropic', moduleTitle: 'Auto C', readiness: { state: 'needs-setup' } },
];

describe('effectiveConnection', () => {
  it('未接管时原样返回手动读数（开关关、或接管中但无当前名）', () => {
    expect(effectiveConnection(manual, list)).toEqual(manual.modelConnection);
    expect(effectiveConnection({ ...manual, autoSelect: { takeover: true, current: null } }, list)).toEqual(manual.modelConnection);
    expect(effectiveConnection({ ...manual, autoSelect: { takeover: false, current: 'auto-b' } }, list)).toEqual(manual.modelConnection);
  });

  it('接管时以名单里实际当前条目的读数覆盖（name/模型/模块/标题/就绪全取真值）', () => {
    const st: ConnectionStatusLike = { ...manual, autoSelect: { takeover: true, source: 'autoSelect', current: 'auto-b' } };
    expect(effectiveConnection(st, list)).toEqual({
      ready: true, name: 'auto-b', model: 'model-b', module: 'openai', moduleTitle: 'Auto B', baseUrl: 'https://b.invalid',
    });
  });

  it('实际当前条目未就绪时 ready 为 false；名单缺条目或无名单时回落手动读数', () => {
    const st: ConnectionStatusLike = { ...manual, autoSelect: { takeover: true, current: 'auto-c' } };
    expect(effectiveConnection(st, list)?.ready).toBe(false);
    expect(effectiveConnection(st, list)?.name).toBe('auto-c');
    expect(effectiveConnection({ ...manual, autoSelect: { takeover: true, current: 'ghost' } }, list)).toEqual(manual.modelConnection);
    expect(effectiveConnection(st, undefined)).toEqual(manual.modelConnection);
  });
});
