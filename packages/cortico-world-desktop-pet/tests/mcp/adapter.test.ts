/**
 * 适配器：工具名生成与截断、标签映射、结果转换（text / image / resource / isError / 空内容）。
 */
import { describe, expect, it } from 'vitest';
import { isDestructive, normalizePart, outcomeOf, tagsOf, toToolDef, worldToolName, WORLD_NAME_MAX } from '../../src/mcp/adapter.ts';
import type { McpToolInfo } from '../../src/mcp/types.ts';

const tool = (patch: Partial<McpToolInfo> = {}): McpToolInfo => ({
  name: 'read_file',
  description: 'Read a file.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
  ...patch,
});

const target = { call: async () => ({ text: 'called' }) };

describe('工具名', () => {
  it('落成 mcp_<id>_<tool>，非 [a-z0-9_] 换成 _ 并转小写', () => {
    expect(worldToolName('Files', 'Read.File')).toBe('mcp_files_read_file');
    expect(worldToolName('my-service', 'list-things')).toBe('mcp_my_service_list_things');
    expect(normalizePart('A b-c.d')).toBe('a_b_c_d');
  });

  it('超过 64 字符时截断并加 4 位哈希，两个长名字不撞', () => {
    const long = 'x'.repeat(80);
    const a = worldToolName('svc', `${long}a`);
    const b = worldToolName('svc', `${long}b`);
    expect(a.length).toBeLessThanOrEqual(WORLD_NAME_MAX);
    expect(a).toMatch(/_[0-9a-f]{4}$/);
    expect(a).not.toBe(b);
  });
});

describe('标签映射', () => {
  it('readOnlyHint 为 true 时是 read，其余是 act', () => {
    expect(tagsOf(tool({ annotations: { readOnlyHint: true } }))).toEqual(['read']);
    expect(tagsOf(tool({ annotations: { readOnlyHint: false } }))).toEqual(['act']);
    expect(tagsOf(tool())).toEqual(['act']);
  });

  it('destructiveHint 为 true 时带执行屏障，其余不带', () => {
    expect(isDestructive(tool({ annotations: { destructiveHint: true } }))).toBe(true);
    expect(isDestructive(tool({ annotations: { destructiveHint: false } }))).toBe(false);
    expect(isDestructive(tool())).toBe(false);
  });
});

describe('ToolDef', () => {
  it('可中断、永不 streamsOutput，参数用服务端的 schema', () => {
    const def = toToolDef('svc', tool(), target);
    expect(def.name).toBe('mcp_svc_read_file');
    expect(def.tags).toEqual(['act']);
    expect(def.interruptible).toBe(true);
    expect(def.streamsOutput).toBeUndefined();
    expect(def.barrierAfter).toBeUndefined();
    expect(def.parameters).toEqual({ type: 'object', properties: { path: { type: 'string' } } });
  });

  it('破坏性工具加 barrierAfter', () => {
    const def = toToolDef('svc', tool({ annotations: { destructiveHint: true } }), target);
    expect(def.barrierAfter).toBe(true);
  });

  it('没有描述时回落到 title，再回落到工具名', () => {
    expect(toToolDef('svc', tool({ description: undefined, title: 'A title' }), target).description).toBe('A title');
    expect(toToolDef('svc', tool({ description: undefined, title: undefined }), target).description).toBe('MCP tool read_file.');
  });

  it('不是对象 schema 时换成空对象 schema', () => {
    const def = toToolDef('svc', tool({ inputSchema: { type: 'string' } as never }), target);
    expect(def.parameters).toEqual({ type: 'object', properties: {} });
  });

  it('handler 把调用交给注册表，原样传工具名与参数', async () => {
    const calls: Array<{ id: string; tool: string }> = [];
    const def = toToolDef('svc', tool(), { call: async (id, name) => { calls.push({ id, tool: name }); return { text: 'ok' }; } });
    const ctx = { role: 'main' } as never;
    await def.handler({ path: '/tmp/a' }, ctx);
    expect(calls).toEqual([{ id: 'svc', tool: 'read_file' }]);
  });
});

describe('结果转换', () => {
  it('text 逐段拼接', () => {
    expect(outcomeOf({ content: [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }] })).toEqual({ text: 'one\ntwo' });
  });

  it('image 的 base64 变成 BlobInput，正文里留一行说明', () => {
    const png = Buffer.from('png-bytes').toString('base64');
    const outcome = outcomeOf({ content: [{ type: 'image', mimeType: 'image/png', data: png }] });
    expect(outcome.text).toBe('[image image/png]');
    expect(outcome.blobs).toHaveLength(1);
    const blob = outcome.blobs![0] as { bytes: Uint8Array; mime: string; fallbackText: string };
    expect(blob.mime).toBe('image/png');
    expect(Buffer.from(blob.bytes).toString()).toBe('png-bytes');
    expect(blob.fallbackText).toBe('[image image/png]');
    expect(outcome.failed).toBeUndefined();
  });

  it('resource 的文本内容当正文，二进制内容转 BlobInput', () => {
    expect(outcomeOf({ content: [{ type: 'resource', resource: { uri: 'file:///a.txt', text: 'file body' } }] }).text).toBe('file body');
    const binary = outcomeOf({ content: [{ type: 'resource', resource: { uri: 'file:///a.bin', mimeType: 'application/octet-stream', blob: Buffer.from('raw').toString('base64') } }] });
    expect(binary.text).toBe('[resource file:///a.bin]');
    expect(Buffer.from((binary.blobs![0] as { bytes: Uint8Array }).bytes).toString()).toBe('raw');
  });

  it('isError: true 变成 failed: true，正文保留', () => {
    expect(outcomeOf({ content: [{ type: 'text', text: 'the tool refused' }], isError: true })).toEqual({ text: 'the tool refused', failed: true });
  });

  it('没有内容时给一行说明；失败的仍然是失败', () => {
    expect(outcomeOf({ content: [] })).toEqual({ text: '(the MCP server returned no content)' });
    expect(outcomeOf({ content: [], isError: true }).failed).toBe(true);
  });

  it('没有正文但带了内容项时另说一句：服务端回的是空文本', () => {
    expect(outcomeOf({ content: [{ type: 'text', text: '' }] })).toEqual({ text: '(the MCP server returned an empty text)' });
    expect(outcomeOf({ content: [{ type: 'text' }] }).text).toBe('(the MCP server returned an empty text)');
    expect(outcomeOf({ content: [{ type: 'text', text: '' }], isError: true }).failed).toBe(true);
  });

  it('未知内容类型留一行说明，不抛错', () => {
    expect(outcomeOf({ content: [{ type: 'audio', data: 'x' }] }).text).toBe('[unsupported MCP content: audio]');
  });
});
