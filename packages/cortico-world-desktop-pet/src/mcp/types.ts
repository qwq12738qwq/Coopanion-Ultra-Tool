/**
 * MCP 服务的对外形状。传输、注册表、适配器与磁盘记录都用这里定义的类型；
 * 服务端返回的 JSON 一律按不可信数据对待（`Record<string, unknown>`），由 adapter 解释。
 */
import type { ToolTag, ToolOutcome } from 'cortico/core/types.ts';

/** 服务的归属：桌宠自己注册的，或使用者安装的。 */
export type McpOwner = 'pet' | 'user';

/** stdio 子进程，或一个已有的 HTTP 地址。 */
export type McpTransport =
  | { kind: 'stdio'; command: string; args: string[]; env?: Record<string, string>; cwd?: string }
  | { kind: 'http'; url: string };

/** 一条服务记录，即 `plugins.json` 的一项与 `<id>/manifest.json` 的内容。 */
export interface McpServiceRecord {
  /** 小写字母、数字与连字符，首字符不是连字符，最长 32。 */
  id: string;
  owner: McpOwner;
  name: string;
  description?: string;
  transport: McpTransport;
  /** 需要的密钥名；值按 `mcp.<id>.<NAME>` 记录名，实际存在部署密钥里。 */
  secrets?: string[];
  enabled: boolean;
  /** 安装时间，ISO 8601。 */
  installedAt: string;
}

/**
 * 一个服务此刻的状态。
 * - starting：进程已起，正在握手或取工具表
 * - ready：握手完成、工具表已缓存
 * - error：启动失败、崩溃后三次重试都失败，或传输尚未支持
 * - stopped：未启用，或已关闭
 */
export type PluginState = 'starting' | 'ready' | 'error' | 'stopped';

/** 启动停在哪一步：命令没跑起来、握手、取工具表，或就绪后崩溃退出。 */
export type McpFailureStep = 'spawn' | 'initialize' | 'tools_list' | 'crash';

/** 一个服务为什么不可用，按给模型读的形状。 */
export interface McpFailure {
  /** 停在哪一步；`crash` 是曾经就绪、之后退出的子进程。 */
  step: McpFailureStep;
  /** 一句话：发生了什么，进程还在不在。 */
  summary: string;
  /** 子进程自己的 stderr 里说清的成因；没有那句时省略。 */
  diagnosis?: string;
  /** 下一步该查什么；没有明确的下一步时省略。 */
  hint?: string;
  /** 保留的最后几行 stderr，旧的在前；一行都没有时为空串。 */
  stderr: string;
  /** 混进协议流的非 JSON stdout 行尾巴(服务把话写到 stdout 时);没有时省略。 */
  stdout?: string;
}

/** MCP 的工具注解；只读与破坏性两项决定 World 标签。 */
export interface McpAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
  title?: string;
  [key: string]: unknown;
}

/** `tools/list` 的一项。 */
export interface McpToolInfo {
  /** 服务端的工具名。 */
  name: string;
  title?: string;
  description?: string;
  /** 参数的 JSON Schema。 */
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: McpAnnotations;
}

/** `tools/call` 的一条内容；类型字段决定怎么读，其余字段逐项判断。 */
export type McpContentItem = Record<string, unknown>;

/** `tools/call` 的结果。 */
export interface McpCallResult {
  content?: McpContentItem[];
  isError?: boolean;
  [key: string]: unknown;
}

/** 一个工具的两种名字与标签，给面板与 `pet.mcp` 段落读。 */
export interface McpToolView {
  /** 服务端的工具名，原样；`McpRegistry.call` 收的就是它。 */
  name: string;
  /** 与 `name` 相同；面板按这个字段调用，不去反推被规范化过的名字。 */
  serverName: string;
  /** World 里的工具名，`mcp_<id>_<tool>`。 */
  worldName: string;
  description: string;
  tags: ToolTag[];
}

/** 一个服务此刻的全部可见状态；`services()` 返回它。 */
export interface McpServiceState {
  id: string;
  owner: McpOwner;
  name: string;
  description?: string;
  enabled: boolean;
  installedAt: string;
  transport: McpTransport['kind'];
  status: PluginState;
  /** status 为 error 时的原因；其余为 null。 */
  error: string | null;
  /** 同一条原因的拆开版本：停在哪一步、进程是否还在、stderr 尾部；只在 error 时有。 */
  failure?: McpFailure;
  /** 已挂成 World 工具的那些，与 `toolDefs()` 里该服务的条目一一对应。 */
  tools: McpToolView[];
}

/** 注册或注销的结果；失败只带原因，不抛错。 */
export type McpResult = { ok: true; service: McpServiceState } | { ok: false; reason: string };

/** `pet/notify` 通知的等级：info 随批投递，message 合批唤醒；未知值（含曾有的 urgent）一律按 message 处理。 */
export type McpNotifyLevel = 'info' | 'message';

/**
 * 一条清洗后的 `pet/notify` 通知：`text` 即服务原稿（已截断），`level` 缺省或非法时已回落
 * `message`，`key` 只在服务给了非空值时出现（已截断）。
 */
export interface McpNotify {
  text: string;
  level: McpNotifyLevel;
  key?: string;
}

/** 一次调用的回执；与 World 的工具结果同形。 */
export type McpCallOutcome = ToolOutcome;

/**
 * 一次服务调用或一次实际执行的注册表管理操作的生命周期帧：开始一帧，结束一帧
 * （`done` 或 `fail`）。被前置校验拒绝的管理操作没有帧；内部自动重启不发帧。
 * `args` 与结果文本是一期之外的扩展位，此帧不携带。
 */
export type McpCallFrame = {
  t: 'mcp-call';
  /** 本次操作的序号，注册表内单调递增；并发操作靠它配对开始与结束。 */
  seq: number;
  state: 'start' | 'done' | 'fail';
  /** 服务 id（注册表里的那条记录），不从工具名的前缀反推。 */
  service: string;
  /** 服务端的工具名；管理操作填操作名本身（`register`/`install`/`unregister`/`uninstall`）。 */
  tool: string;
};
