import type { Language } from 'cortico/core/language.ts';
import { cooText as zhHant } from './strings.zh-Hant.ts';
import { cooText as ja } from './strings.ja.ts';
import { cooText as ko } from './strings.ko.ts';
import { cooText as fr } from './strings.fr.ts';
import { cooText as de } from './strings.de.ts';
import { cooText as es419 } from './strings.es-419.ts';
import { cooText as ptBR } from './strings.pt-BR.ts';
import { cooText as it } from './strings.it.ts';
import { cooText as ru } from './strings.ru.ts';

/** What the console shows of this provider: its description, the thinking levels, the protocol and past reasoning settings, and their errors. */
const zh = {
  /** `names`: the services' names in the console's language. */
  description: (names: readonly string[]) => `一个模块接 ${names.join('、')};按接口地址识别是哪一家、走哪种协议。思考可调节四档。`,
  tiers: { off: '不思考', low: '思考 · 快', high: '思考 · 标准', max: '思考 · 最深' },
  protocol: '协议',
  protocolHint: '默认按地址选:列出的服务用它自己的协议,其他地址用 responses。responses:POST <地址>/responses;chat:POST <地址>/chat/completions;anthropic:Messages API,地址填写 /v1 之前的部分;gemini:Gemini API,地址填写 /models 之前的部分。',
  badProtocol: (protocols: string) => `协议只能是 ${protocols}`,
  pastReasoning: '过往推理',
  pastReasoningHint: '留空时跟随 Core 的 keepPastThinking。off:不回传过往推理;keep:全部回传;enhanced:只回传当前回合的推理,回合内再只留最近约两个窗口的步数。只对 chat 协议生效。',
  badPastReasoning: (modes: string) => `过往推理只能是 ${modes}`,
  turnWindow: '推理窗口',
  turnWindowHint: 'enhanced 在回合内保留的步数窗口,默认 8。步数是估算:一条带工具调用的模型响应算一步,工具回执不单独计数。',
  parallelToolCalls: '并行工具调用',
  parallelToolCallsHint: '打开后请求带上 parallel_tool_calls,模型可以在一次响应里给出多个互不依赖的工具调用;服务不支持这个字段时忽略它。',
  retryAttempts: '重试次数',
  retryAttemptsHint: '留空或填 0 只发一次。传输断开、429 与 5xx 时按此次数在供应商层重试(退避 1 秒、4 秒、10 秒,之后重复 10 秒);之后整轮请求仍可由应用再退避重试。',
  badParallelToolCalls: 'parallelToolCalls 只能是 true 或 false。',
  httpRemote: "远程地址只能用 https:http 不加密，API Key 和对话会明文传输。本机和局域网的地址可以用 http。",
  layout: { connection: '连接', model: '模型', pricing: '成本与计价', advanced: '高级设置', generation: '生成参数', requests: '请求', key: '密钥' },
  chatgpt: {
    /** The sign-in section's title in the endpoint editor. */
    panel: 'ChatGPT 账号',
    /** Why the endpoint is not ready. */
    signedOut: '未登录 ChatGPT',
    /** The browser's page after the sign-in comes back. */
    returnToApp: '登录结果在应用里显示，可以关闭这个页面。',
    /** The account section's sign-in button (OpenAI's own label), quota note and account line. */
    go: '使用 ChatGPT 继续',
    quota: '请求计入该账号的 ChatGPT 套餐用量，请自行留意额度。',
    waiting: '请在浏览器中完成登录…',
    saveFirst: '保存后才能登录',
    signOut: '退出登录',
    failed: (why: string) => `登录失败：${why}`,
    /** What the sign-in's failure codes mean; any other code is shown as it is. */
    reasons: { access_denied: '没有同意授权', plan_not_granted: '这个账号没有授权使用 ChatGPT 套餐', invalid_token_response: '服务已应答，但响应格式不兼容', unsupported_country_region_territory: '所在地区不受该服务支持；支持的地区见 https://developers.openai.com/api/docs/supported-countries', timeout: '浏览器里的登录超时了' } as Record<string, string>,
  },
};

export const en: typeof zh = {
  description: (names: readonly string[]) => `One module for ${names.join(', ')}; the base URL tells which service it is and which protocol it takes. Thinking has four levels.`,
  tiers: { off: 'No thinking', low: 'Thinking · fast', high: 'Thinking · standard', max: 'Thinking · deepest' },
  protocol: 'Protocol',
  protocolHint: 'By default it follows the URL: a listed service uses its own protocol, any other URL uses responses. responses: POST <URL>/responses; chat: POST <URL>/chat/completions; anthropic: the Messages API, with the URL before /v1; gemini: the Gemini API, with the URL before /models.',
  badProtocol: (protocols: string) => `The protocol must be one of ${protocols}`,
  pastReasoning: 'Past reasoning',
  pastReasoningHint: "Unset follows Core's keepPastThinking. off: no past reasoning is replayed; keep: all of it; enhanced: the current turn only, and within it only the most recent two windows of steps. Chat protocol only.",
  badPastReasoning: (modes: string) => `Past reasoning must be one of ${modes}`,
  turnWindow: 'Reasoning window',
  turnWindowHint: 'Steps of reasoning enhanced keeps within a turn; 8 by default. Steps are approximate: one model response with tool calls is one step, and tool results are not counted.',
  parallelToolCalls: 'Parallel tool calls',
  parallelToolCallsHint: 'Sends parallel_tool_calls, so the model may give several independent tool calls in one response; a service that does not support the field ignores it.',
  retryAttempts: 'Retry attempts',
  retryAttemptsHint: 'Unset or 0 sends once. On a dropped transport, 429 or 5xx the request is retried at this layer up to this many times (backoff 1s, 4s, then 10s repeated); the app may then still resubmit the round.',
  badParallelToolCalls: 'parallelToolCalls is either true or false.',
  httpRemote: "A remote address must use https: http is not encrypted, so the API Key and the conversation would travel in plain text. Addresses on this computer or the local network may use http.",
  layout: { connection: 'Connection', model: 'Model', pricing: 'Pricing', advanced: 'Advanced settings', generation: 'Generation', requests: 'Requests', key: 'Key' },
  chatgpt: {
    panel: 'ChatGPT account',
    signedOut: 'Not signed in to ChatGPT',
    returnToApp: 'The app shows how the sign-in went. You can close this tab.',
    go: 'Continue with ChatGPT',
    quota: "Requests count toward the account's ChatGPT plan; keep an eye on its quota.",
    waiting: 'Finish signing in in the browser…',
    saveFirst: 'Save the connection to sign in',
    signOut: 'Sign out',
    failed: (why: string) => `Sign-in failed: ${why}`,
    reasons: { access_denied: 'access was not granted', plan_not_granted: 'the account did not allow use of its ChatGPT plan', invalid_token_response: 'the service answered, but the response format is incompatible', unsupported_country_region_territory: 'your region is not supported by this service; supported regions: https://developers.openai.com/api/docs/supported-countries', timeout: 'the browser sign-in timed out' },
  },
};

/**
 * The texts in `language`: its own over the base table (Chinese for zh-Hant, English for the rest), as
 * Cortico's `pick` does. Kept here so the browser panel (`webui/client.ts`) carries no framework code.
 */
function pick<T extends object>(language: Language, table: { zh: T; en: T } & Partial<Record<Language, Partial<T>>>): T {
  const base = table[language === 'zh' || language === 'zh-Hant' ? 'zh' : 'en'];
  const own = Object.entries(table[language] ?? {}).filter(([, value]) => value !== undefined);
  return { ...base, ...Object.fromEntries(own) };
}

export const cooText = (language: Language) => pick(language, {
  zh, en, 'zh-Hant': zhHant, ja, ko, fr, de, 'es-419': es419, 'pt-BR': ptBR, it, ru,
});

/** A sign-in failure code (`SignInStatus.reason`) in `language`: the known ones in words, any other as it is. */
export const signInReason = (code: string, language: Language): string => cooText(language).chatgpt.reasons[code] ?? code;
