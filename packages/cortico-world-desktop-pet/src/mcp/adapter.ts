/**
 * MCP 的形状换成 World 的形状：工具名、标签、`ToolDef`，以及 `tools/call` 的结果换成 `ToolOutcome`。
 *
 * 名字里的 `id` 与工具名先规范化（非 `[a-z0-9_]` 换成 `_`，转小写），全名超过 64 字符时截断并加 4 位
 * 哈希后缀，好让两个只差结尾的长名字不撞在一起。描述与失败原因写给模型读，英文。
 */
import { createHash } from 'node:crypto';
import type { BlobInput, ToolCallContext, ToolDef, ToolOutcome, ToolTag } from 'cortico/core/types.ts';
import type { McpCallResult, McpContentItem, McpToolInfo } from './types.ts';

/** World 工具名的上限；组装层按 64 字符检查。 */
export const WORLD_NAME_MAX = 64;

/** Anything a tool call needs from the registry. */
export interface McpToolTarget {
  call(id: string, tool: string, args: unknown, ctx: ToolCallContext): Promise<ToolOutcome>;
}

/** Lower-case and replace every character outside `[a-z0-9_]` with `_`. */
export function normalizePart(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_]/g, '_');
}

/** The World tool name of `tool` on service `id`: `mcp_<id>_<tool>`, at most `WORLD_NAME_MAX` characters. */
export function worldToolName(id: string, tool: string): string {
  const full = `mcp_${normalizePart(id)}_${normalizePart(tool)}`;
  if (full.length <= WORLD_NAME_MAX) return full;
  const hash = createHash('sha256').update(full).digest('hex').slice(0, 4);
  return `${full.slice(0, WORLD_NAME_MAX - 5)}_${hash}`;
}

/** The World tags of a tool: read when the server says it only reads, act otherwise. */
export function tagsOf(tool: McpToolInfo): ToolTag[] {
  return tool.annotations?.readOnlyHint === true ? ['read'] : ['act'];
}

/** Whether the tool is marked destructive; such a call gets an execution barrier after it. */
export function isDestructive(tool: McpToolInfo): boolean {
  return tool.annotations?.destructiveHint === true;
}

/** The `ToolDef` of one listed tool; `handler` forwards to the owning registry. */
export function toToolDef(id: string, tool: McpToolInfo, target: McpToolTarget): ToolDef {
  const description = tool.description ?? tool.title ?? `MCP tool ${tool.name}.`;
  const def: ToolDef = {
    name: worldToolName(id, tool.name),
    tags: tagsOf(tool),
    description,
    parameters: inputSchemaOf(tool),
    interruptible: true,
    handler: (args, ctx) => target.call(id, tool.name, args, ctx),
  };
  if (isDestructive(tool)) def.barrierAfter = true;
  return def;
}

/** The tool's parameter schema; anything but an object schema is replaced by an empty one. */
function inputSchemaOf(tool: McpToolInfo): Record<string, unknown> {
  const schema = tool.inputSchema;
  if (schema && typeof schema === 'object' && schema.type === 'object') return schema;
  return { type: 'object', properties: {} };
}

/** Decodes a base64 payload; the server's bytes are passed on as they are. */
function bytesOf(data: unknown): Uint8Array | null {
  if (typeof data !== 'string' || data === '') return null;
  return new Uint8Array(Buffer.from(data, 'base64'));
}

/**
 * The `ToolOutcome` of a `tools/call` result: text items concatenated, image and resource payloads
 * attached as blobs, `isError: true` turned into `failed: true`.
 */
export function outcomeOf(result: McpCallResult): ToolOutcome {
  const lines: string[] = [];
  const blobs: BlobInput[] = [];
  const content = Array.isArray(result.content) ? result.content : [];
  for (const item of content) {
    const text = textOf(item, blobs);
    if (text) lines.push(text);
  }
  const outcome: ToolOutcome = { text: lines.join('\n') };
  if (blobs.length > 0) outcome.blobs = blobs;
  if (result.isError === true) outcome.failed = true;
  if (!outcome.text && blobs.length === 0) {
    outcome.text = content.length === 0
      ? '(the MCP server returned no content)'
      : '(the MCP server returned an empty text)';
  }
  return outcome;
}

/**
 * One content item as text, pushing any attachment onto `blobs`.
 * Text is the item's own text; an image or a binary resource contributes a line naming what it is,
 * and its bytes become a `BlobInput`.
 */
function textOf(item: McpContentItem, blobs: BlobInput[]): string {
  const type = typeof item.type === 'string' ? item.type : '';
  if (type === 'text') return typeof item.text === 'string' ? item.text : '';
  if (type === 'image') {
    const mime = typeof item.mimeType === 'string' ? item.mimeType : 'image/png';
    const bytes = bytesOf(item.data);
    if (!bytes) return `[image ${mime} without data]`;
    blobs.push({ bytes, mime, fallbackText: `[image ${mime}]` });
    return `[image ${mime}]`;
  }
  if (type === 'resource') {
    const resource = item.resource && typeof item.resource === 'object' ? (item.resource as Record<string, unknown>) : {};
    const uri = typeof resource.uri === 'string' ? resource.uri : '';
    const mime = typeof resource.mimeType === 'string' ? resource.mimeType : 'application/octet-stream';
    if (typeof resource.text === 'string') return resource.text;
    const bytes = bytesOf(resource.blob);
    if (!bytes) return uri ? `[resource ${uri}]` : '[resource without content]';
    blobs.push({ bytes, mime, fallbackText: uri ? `[resource ${uri}]` : `[resource ${mime}]` });
    return uri ? `[resource ${uri}]` : `[resource ${mime}]`;
  }
  return type ? `[unsupported MCP content: ${type}]` : '';
}
