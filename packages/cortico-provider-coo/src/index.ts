/**
 * Coo Pet Provider: one Cortico provider module for the model services Coo can talk through. Which
 * service and platform an endpoint is comes from its base URL (`locate`), and the platform decides
 * the protocol (`Site.protocol`): OpenAI-compatible Responses (stateless, past reasoning replayed as
 * plain text, or as the signed blocks for `encryptedReasoning` services) or Chat Completions,
 * Anthropic's Messages API, or the Gemini API. `options.protocol` overrides it; an endpoint on any
 * other URL uses Responses without it. An endpoint is plain Cortico config and nothing else is stored.
 * An endpoint at the ChatGPT plan's base URL has no key: it is signed in with the account, and its
 * availability, sign-in panel and client are the plan's (chatgpt/index.ts).
 *
 * Thinking is a four-step choice: off sends `reasoning.effort = none`, the others low / high /
 * max, each rewritten to the value a service documents where it takes other ones (`effortOf`); the
 * Messages and Gemini APIs get the levels in their own form. Images are sent only when the endpoint
 * is marked multimodal, and on the Gemini API so are audio, video and documents, on Responses services marked `audioInput` audio,
 * which stays in the message or tool result that carries it; tool results may carry images too, which move to a user message after the
 * results on Chat and for `toolOutputText` services on Responses. Every attachment in the context goes out with each request;
 * a request the service rejects for its attachments is sent again without them (Cortico's `AttachmentFallback`). Prices are built in for DeepSeek, OpenAI, Anthropic, Gemini and xAI.
 * Streamed reasoning from services marked `lenientReasoning` is rewritten into standard events
 * (`LenientReasoningAssembly`). `nonStreamingResponses` services use a non-streaming fallback so
 * tools execute only after the complete response has been read and validated. `assistantTextRequired`
 * services are sent no assistant message without text.
 */
import type { BaseProvider, ProviderModule, ProviderInstance } from 'cortico/providers/base.ts';
import { GenerationError } from 'cortico/core/generation.ts';
import type { LLMProviderEntry, ReasoningTier } from 'cortico/core/types.ts';
import type { ConfigGroup } from 'cortico/core/config-schema.ts';
import type { Language } from 'cortico/core/language.ts';
import type { ConnectionLayoutGroup } from 'cortico/providers/webui/types.ts';
import { isContextOverflow } from 'cortico/providers/transport/errors.ts';
import { AttachmentFallback } from 'cortico/providers/transport/attachment-fallback.ts';
import { ModelCatalog } from 'cortico/providers/openai-responses-compat/native.ts';
import { ClaudeProvider } from './anthropic/client.ts';
import { VendorChat } from './chat.ts';
import { GeminiProvider, listGeminiModels } from './gemini/client.ts';
import { geminiInlineMime } from './gemini/wire.ts';
import { vendorPrices } from './pricing.ts';
import { VendorResponses, responsesAudioMime } from './responses.ts';
import { cooText } from './strings.ts';
import { plainRemote } from './address.ts';
import { PAST_REASONING_MODES, adaptiveTurnWindow, receiptBudgetFor, type PastReasoning } from './reasoning.ts';
import { CHATGPT, COO_MODULE, PROTOCOLS, VENDORS, defaultProtocol, effortOf, locate, siteOf, vendorOf, vendorName, type Language as VendorLanguage, type Protocol } from './vendors.ts';
import { SIGN_IN_PANEL, chatgptPlan, type ChatGPTPlan } from './chatgpt/index.ts';

/** vendors.ts spells out Cortico's `Language`; this stops compiling when the two differ. */
const SAME_LANGUAGES: [Language, VendorLanguage] extends [VendorLanguage, Language] ? true : never = true;

type CooText = ReturnType<typeof cooText>;

/** The four thinking levels, labelled from `t`. */
const tiers = (t: CooText['tiers']): ReasoningTier[] => [
  { id: 'off', label: t.off, thinking: false },
  { id: 'low', label: t.low, thinking: true, effort: 'low' },
  { id: 'high', label: t.high, thinking: true, effort: 'high' },
  { id: 'max', label: t.max, thinking: true, effort: 'max' },
];

export interface CooOptions {
  /** Unset: the listed service's own protocol, Responses for any other URL. */
  protocol?: Protocol;
  /** How past reasoning is replayed. Unset: Core's `keepPastThinking` decides, as before. */
  pastReasoning?: PastReasoning;
  /**
   * Steps of reasoning `enhanced` keeps within a turn; unset adapts to the model's window
   * (`adaptiveTurnWindow`), and an explicit value always wins. Approximate: one assistant response
   * with tool calls is one step, and tool results between responses are not counted.
   */
  turnWindow?: number;
  /**
   * Ask the service for several tool calls in one response. Unset or false sends nothing, and a
   * service without support ignores the field.
   */
  parallelToolCalls?: boolean;
  /**
   * Extra attempts at this layer when a request fails with a dropped transport, 429 or 5xx, before
   * the error reaches the loop's own resubmit. Unset or 0 sends the request once.
   */
  retryAttempts?: number;
}

const cooOptions = (entry: LLMProviderEntry): CooOptions => (entry.options ?? {}) as CooOptions;

/** The longest Anthropic model list read; listing stops there. */
const MODELS_MAX = 2000;

export const protocolOf = (entry: LLMProviderEntry): Protocol =>
  cooOptions(entry).protocol ?? defaultProtocol(entry.baseUrl);

/** The mode an endpoint asks for; an unrecognised value reads as unset. */
export const pastReasoningOf = (entry: LLMProviderEntry): PastReasoning | undefined => {
  const value: unknown = cooOptions(entry).pastReasoning;
  return (PAST_REASONING_MODES as readonly unknown[]).includes(value) ? value as PastReasoning : undefined;
};

/**
 * The width for an endpoint: its explicit `turnWindow` when set, else the width the model's window
 * adapts to. Without a window argument the adaptive default falls back to `DEFAULT_TURN_WINDOW`.
 */
export const turnWindowOf = (entry: LLMProviderEntry, windowTokens?: number): number => {
  const value: unknown = cooOptions(entry).turnWindow;
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : adaptiveTurnWindow(windowTokens);
};

/** Whether the endpoint asks for parallel tool calls; anything but `true` leaves the field out. */
export const parallelToolCallsOf = (entry: LLMProviderEntry): boolean => cooOptions(entry).parallelToolCalls === true;

/** Extra provider-layer attempts for a failed request; anything but a finite count >= 0 reads as none, capped at 10. */
export const retryAttemptsOf = (entry: LLMProviderEntry): number => {
  const value: unknown = cooOptions(entry).retryAttempts;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(10, Math.floor(value)) : 0;
};

/** 供应商层重试的退避表(毫秒):与上游传输层同一张 [1s, 4s, 10s],超出后重复末档;次数由入口的 retryAttempts 决定。 */
const RETRY_BACKOFF_MS: readonly number[] = [1_000, 4_000, 10_000];

/** 一次可重试的供应商失败:传输断开(0)、限流(429)与服务端错误(5xx)。 */
function retryableFailure(err: unknown): boolean {
  return err instanceof GenerationError && (err.status === 0 || err.status === 429 || err.status >= 500);
}

function sleepMs(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolveSleep, rejectSleep) => {
    if (signal?.aborted) return rejectSleep(signal.reason ?? new Error('aborted'));
    const onAbort = (): void => {
      clearTimeout(timer);
      rejectSleep(signal?.reason ?? new Error('aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolveSleep();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 供应商层重试:在 loop 的整轮退避之外先在本层按入口选项多试几次。
 * 只重试传输类失败;信号中断立即停手。
 */
async function retryRespond<T>(
  run: () => Promise<T>, attempts: number, signal: AbortSignal | undefined,
  warn: (message: string, err: unknown) => void,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      if (attempt >= attempts || signal?.aborted || !retryableFailure(err)) throw err;
      const delay = RETRY_BACKOFF_MS[Math.min(attempt, RETRY_BACKOFF_MS.length - 1)]!;
      warn(`供应商请求失败,${delay}ms 后重试(${attempt + 1}/${attempts})`, err);
      await sleepMs(delay, signal);
    }
  }
}

/** The Messages API states an oversized prompt as `prompt is too long`, the Gemini API as a token count over the maximum. */
function contextOverflow(error: { status: number; body: string }): boolean {
  return isContextOverflow(error)
    || (error.status === 400 && /prompt is too long|exceeds? the (model's )?context|input token count.*exceeds the maximum/i.test(error.body));
}

/** The module's own fields; the protocol's default is the one the endpoint's address picks. */
function optionsGroup(name: string, entry: LLMProviderEntry, t: CooText): ConfigGroup {
  return {
    id: `llm.coo.${name}`,
    owner: 'provider:coo',
    schema: {
      type: 'object', title: name,
      properties: {
        [`providers.${name}.options.protocol`]: {
          type: 'string', enum: [...PROTOCOLS], default: defaultProtocol(entry.baseUrl), title: t.protocol, description: t.protocolHint,
        },
        [`providers.${name}.options.pastReasoning`]: {
          type: 'string', enum: ['', ...PAST_REASONING_MODES], title: t.pastReasoning, description: t.pastReasoningHint,
        },
        [`providers.${name}.options.turnWindow`]: {
          type: 'integer', nullable: true, minimum: 1, title: t.turnWindow, description: t.turnWindowHint,
        },
        [`providers.${name}.options.parallelToolCalls`]: {
          type: 'boolean', title: t.parallelToolCalls, description: t.parallelToolCallsHint,
        },
        [`providers.${name}.options.retryAttempts`]: {
          type: 'integer', nullable: true, minimum: 0, title: t.retryAttempts, description: t.retryAttemptsHint,
        },
      },
    },
  };
}

/** The endpoint's base URL is the ChatGPT plan's. */
const onPlan = (entry: LLMProviderEntry): boolean => vendorOf(entry.baseUrl) === CHATGPT;

function normalize(entry: LLMProviderEntry): LLMProviderEntry {
  const options: Record<string, unknown> = { ...entry.options };
  // a ChatGPT plan has one address and one route
  const plan = onPlan(entry);
  if (options.protocol === '' || plan) delete options.protocol;
  if (options.pastReasoning === '') delete options.pastReasoning;
  if (options.turnWindow === null) delete options.turnWindow;
  if (options.retryAttempts === null) delete options.retryAttempts;
  return { ...entry, ...(plan ? { baseUrl: siteOf(CHATGPT, 'cn').baseUrl } : {}), options };
}

/**
 * Attachment types an endpoint takes: images when it is marked multimodal, on the Gemini API also audio, video and documents,
 * and on a Responses service with `audioInput` also audio.
 */
function takes(entry: LLMProviderEntry, mime: string): boolean {
  return entry.multimodal === true && (mime.startsWith('image/')
    || (protocolOf(entry) === 'gemini' && geminiInlineMime(mime) !== null)
    || (protocolOf(entry) === 'responses' && vendorOf(entry.baseUrl)?.audioInput === true && responsesAudioMime(mime) !== null));
}

/**
 * The editor's groups: the protocol beside the address; generation, the request knobs (past reasoning,
 * reasoning window, parallel tool calls and retry attempts), the retry wait and the key's variable
 * under advanced. One list for every endpoint: the account panel draws a ChatGPT plan's sign-in and
 * nothing for the others, and Coopanion's editor leaves out what an endpoint has no use for (`inEditor`).
 */
const layout = (t: ReturnType<typeof cooText>): ConnectionLayoutGroup[] => [
  { id: 'connection', title: t.layout.connection, items: [{ field: 'baseUrl' }, { option: 'protocol' }, { field: 'key' }, { panel: SIGN_IN_PANEL }] },
  { id: 'model', title: t.layout.model, items: [{ field: 'model' }, { field: 'reasoning' }, { field: 'serviceTier' }, { field: 'multimodal' }] },
  { id: 'pricing', title: t.layout.pricing, defaultOpen: false, items: [{ field: 'pricing' }] },
  { id: 'advanced', title: t.layout.advanced, defaultOpen: false, items: [
    { caption: t.layout.generation }, { field: 'temperature' }, { field: 'maxTokens' }, { field: 'contextWindow' },
    { caption: t.layout.requests }, { option: 'pastReasoning' }, { option: 'turnWindow' }, { option: 'parallelToolCalls' },
    { option: 'retryAttempts' }, { field: 'maxRetryAfterMs' },
    { caption: t.layout.key }, { field: 'secret' },
  ] },
];

/** The module with `plan` for its ChatGPT endpoints; tests pass one built on local fakes. */
export const cooModule = (plan: ChatGPTPlan = chatgptPlan()) => ({
  id: COO_MODULE,
  title: 'Coo Pet Provider',
  description: 'DeepSeek, Qwen, Kimi, GLM, Doubao, MiniMax, StepFun, Baidu Qianfan, OpenRouter, OpenAI, Anthropic, Gemini and xAI by API key; a ChatGPT plan by signing in.',
  describe: { protocols: ['openai-responses', 'openai-chat', 'anthropic-messages', 'gemini'], auth: ['api-key', 'oauth'], local: false, input: ['text', 'image', 'audio', 'video'] },
  localize: (language) => {
    const t = cooText(language);
    return { description: t.description([...VENDORS, CHATGPT].map((v) => vendorName(v, language))), reasoningTiers: tiers(t.tiers) };
  },
  defaultBaseUrl: siteOf(VENDORS[0]!, 'cn').baseUrl,
  baseUrlSuggestions: VENDORS.flatMap((v) => Object.values(v.sites).map((s) => s.baseUrl)),
  reasoningTiers: tiers(cooText('en').tiers),
  serviceTiers: [],
  normalize,
  availability: (name, entry, language) => (onPlan(entry) ? plan.availability(name, entry, language) : { ready: true }),
  config: (name, entry, language) => (onPlan(entry) ? [] : [optionsGroup(name, entry, cooText(language))]),
  webUi: (host) => ({ ...plan.webUi(host), layout: layout(cooText(host.language)) }),
  onDelete: async (name, entry, stateDir) => { if (onPlan(entry)) await plan.onDelete(name, entry, stateDir); },
  validateEntry: (entry, language) => {
    const { protocol, pastReasoning } = cooOptions(entry);
    if (protocol !== undefined && !PROTOCOLS.includes(protocol))
      throw new Error(cooText(language).badProtocol(PROTOCOLS.join(' / ')));
    if (pastReasoning !== undefined && !(PAST_REASONING_MODES as readonly string[]).includes(pastReasoning))
      throw new Error(cooText(language).badPastReasoning(PAST_REASONING_MODES.join(' / ')));
    const parallel = cooOptions(entry).parallelToolCalls;
    if (parallel !== undefined && typeof parallel !== 'boolean') throw new Error(cooText(language).badParallelToolCalls);
    if (plainRemote(entry.baseUrl)) throw new Error(cooText(language).httpRemote);
  },
  accepts: (entry, _spec, mime) => takes(entry, mime),
  prices: (entry, _request, at) => vendorPrices(vendorOf(entry.baseUrl)?.id, at.startedAt),
  contextOverflow,
  create(name: string, entry: LLMProviderEntry, host): ProviderInstance {
    if (onPlan(entry)) return plan.create(name, entry, host);
    if (plainRemote(entry.baseUrl)) {
      // an endpoint saved before the rule stays listed; each request fails before anything is sent
      const client = new VendorResponses({ baseUrl: entry.baseUrl, log: host.log }, {});
      client.respond = () => Promise.reject(new Error(cooText('en').httpRemote));
      return { client };
    }
    const apiKey = entry.secret ? host.secret(entry.secret) : undefined;
    const current = () => host.currentEntry?.() ?? entry;
    const located = locate(entry.baseUrl);
    const vendor = located?.vendor ?? null;
    const protocol = protocolOf(entry);
    const media = { enabled: () => current().multimodal === true, read: host.readBlob };
    /** `client` behind the attachment fallback, declared so that `ProviderRegistry.bind` adds no second one. */
    const withFallback = (client: BaseProvider) => {
      const wrapped = new AttachmentFallback(client, {
        media, contextOverflow, accepts: (mime) => takes(current(), mime), log: host.log,
      });
      // 供应商层重试包在附件回退之外:整次请求(含回退)按入口选项重试,次数现读当前入口
      const inner = wrapped.respond.bind(wrapped);
      wrapped.respond = (request, options) =>
        retryRespond(() => inner(request, options), retryAttemptsOf(current()), options?.signal, (message, err) => host.log.warn(message, err));
      return { client: wrapped, handlesRefusedAttachments: true };
    };
    const compatibilityKey = () => [vendor?.id ?? 'coo', name, ...(protocol === 'responses' ? [] : [protocol])];
    const stated = (model: string) => vendor?.contextWindows?.[model];
    // the listing carries the windows the vendor table states, so the console fills them in instead of asking
    const withStated = <M extends { id: string; contextWindow?: number }>(models: M[]) =>
      models.map((model) => (stated(model.id) ? { ...model, contextWindow: stated(model.id) } : model));

    if (protocol === 'anthropic') {
      const client = new ClaudeProvider({ baseUrl: entry.baseUrl, apiKey, keepThinking: host.keepThinking, log: host.log, media });
      const windows = new Map<string, number | undefined>();
      return {
        ...withFallback(client), compatibilityKey,
        contextWindow: (model) => stated(model) ?? windows.get(model),
        listModels: async () => {
          const models = [];
          for await (const model of client.client().models.list()) {
            // the SDK pages on while the service says there is more
            if (models.length >= MODELS_MAX) break;
            const row = model as typeof model & { max_input_tokens?: number; max_tokens?: number };
            windows.set(model.id, row.max_input_tokens);
            models.push({ id: model.id, displayName: model.display_name,
              ...(row.max_input_tokens ? { contextWindow: row.max_input_tokens } : {}), ...(row.max_tokens ? { maxOutputTokens: row.max_tokens } : {}) });
          }
          return withStated(models);
        },
      };
    }
    if (protocol === 'gemini') {
      const windows = new Map<string, number | undefined>();
      return {
        ...withFallback(new GeminiProvider({ baseUrl: entry.baseUrl, apiKey, media, keepThinking: host.keepThinking, log: host.log })),
        compatibilityKey,
        contextWindow: (model) => stated(model) ?? windows.get(model),
        listModels: async () => {
          const models = await listGeminiModels(entry.baseUrl, apiKey ?? '');
          for (const model of models) windows.set(model.id, model.contextWindow);
          return withStated(models);
        },
      };
    }
    const effort = (model: string) => (located ? effortOf(located.vendor, located.site, model) : undefined);
    const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
    const catalog = new ModelCatalog(() => ({ baseUrl: entry.baseUrl, headers }));
    if (protocol !== 'chat' && pastReasoningOf(current()) === 'enhanced')
      host.log.warn('pastReasoning enhanced applies to the chat protocol only; this endpoint keeps every past reasoning item');
    return {
      listModels: async () => withStated(await catalog.list()),
      contextWindow: (model) => stated(model) ?? catalog.contextWindow(model),
      compatibilityKey,
      ...withFallback(protocol === 'chat'
        ? new VendorChat({
          baseUrl: entry.baseUrl, apiKey, media, keepThinking: host.keepThinking, log: host.log, effort,
          syntheticReasoning: vendor?.syntheticReasoning,
          pastReasoning: () => pastReasoningOf(current()),
          receiptBudget: (model) => receiptBudgetFor(stated(model) ?? catalog.contextWindow(model)),
          turnWindow: (model) => turnWindowOf(current(), stated(model) ?? catalog.contextWindow(model)),
          parallelToolCalls: () => parallelToolCallsOf(current()),
        })
        : new VendorResponses({
          baseUrl: entry.baseUrl,
          apiKey,
          log: host.log,
          media,
          keepThinking: host.keepThinking,
          reasoningReplay: vendor?.encryptedReasoning ? 'encrypted' : 'plaintext',
          sendSyntheticReasoning: vendor?.syntheticReasoning,
        }, { effort, lenientReasoning: vendor?.lenientReasoning, nonStreamingResponses: vendor?.nonStreamingResponses, toolOutputText: vendor?.toolOutputText,
          assistantTextRequired: vendor?.assistantTextRequired,
          ...(vendor?.audioInput ? { audio: media } : {}) })),
    };
  },
}) satisfies ProviderModule;

export const COO = cooModule();
export default COO;
export { OFF_PEAK } from './pricing.ts';
export { plainRemote } from './address.ts';
export {
  CHATGPT, VENDORS, defaultRegion, localized, siteOf, vendorEntry, vendorName, vendorOf, vendorsFor,
  type Language, type Localized, type Protocol, type Region, type Site, type Vendor,
} from './vendors.ts';
export { VENDOR_ICONS } from './icons.ts';
export { SIGN_IN_PANEL, USAGE_LIMIT, chatgptPlan, moveChatGPTAccounts, signedIn, usageLimited } from './chatgpt/index.ts';
export {
  AUTOSELECT_DEFAULT_PROBE_MS, AutoSelectSelector,
  createAutoSelect, isAutoSelectFailure, parseAutoSelectOrder,
  type AutoSelectConfig, type AutoSelectDeps, type AutoSelectMode, type AutoSelectProbeResult,
  type AutoSelectProviderState, type AutoSelectSnapshot, type AutoSelectTarget,
} from './autoselect.ts';
export { testEndpoint, type ConnectResult, type WebUiCall } from './connect.ts';
