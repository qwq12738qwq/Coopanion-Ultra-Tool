import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dryMountProvider } from 'cortico/extensions/dry-mount.ts';
import { priceUsage, unknownMeters } from 'cortico/core/generation.ts';
import { snapshotPrice } from 'cortico/providers/pricebook.ts';
import { nullLogger } from 'cortico/core/util.ts';
import { LANGUAGES } from 'cortico/core/language.ts';
import type { LLMProviderEntry } from 'cortico/core/types.ts';
import type { Request } from 'cortico/protocol/open-responses/index.ts';
import { functionCall, functionResult, message, record, type ContextMeta, type ContextRecord } from 'cortico/protocol/open-responses/context.ts';
import { RESERVED_FRAME_NAMES } from 'cortico/core/loop.ts';
import { blobLine } from 'cortico/core/blobs.ts';
import COO, { OFF_PEAK, VENDORS, VENDOR_ICONS, parallelToolCallsOf, pastReasoningOf, protocolOf, retryAttemptsOf, turnWindowOf, vendorEntry, vendorOf } from '../src/index.ts';
import { DEFAULT_TURN_WINDOW, PAST_REASONING_MODES } from '../src/reasoning.ts';
import { PROTOCOLS, endpointName, locate, regionsOf, siteOf } from '../src/vendors.ts';
import { connectVendor, type WebUiCall } from '../src/connect.ts';

const entry = (patch: Partial<LLMProviderEntry> = {}): LLMProviderEntry => ({
  kind: 'coo', baseUrl: 'https://api.deepseek.com', secret: 'KEY',
  spec: { model: 'deepseek-flash', thinking: true, reasoningEffort: 'high' }, multimodal: true, ...patch,
});
const host = (secret = 'sk-test') => ({
  stateDir: mkdtempSync(join(tmpdir(), 'ds-')), secret: () => secret, readBlob: () => null,
  keepThinking: () => true, log: nullLogger(),
});

const AT = { startedAt: '2026-10-08T00:00:00.000Z', requestedServiceTier: null };

let server: Server | null = null;
afterEach(() => { server?.close(); server = null; });

async function stub(): Promise<{ url: string; seen: Array<{ path: string; auth: string | undefined; body: Record<string, unknown> }> }> {
  const seen: Array<{ path: string; auth: string | undefined; body: Record<string, unknown> }> = [];
  server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    seen.push({ path: req.url ?? '', auth: req.headers.authorization, body: JSON.parse(raw) as Record<string, unknown> });
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      id: 'resp_1', object: 'response', model: 'deepseek-flash', status: 'completed', created_at: 1,
      output: [{ type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '你好', annotations: [] }] }],
      usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12, input_tokens_details: { cached_tokens: 4 }, output_tokens_details: { reasoning_tokens: 0 } },
    }));
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(server!.address() as { port: number }).port}`, seen };
}

describe('Coo Pet Provider', () => {
  it('takes http only for this computer and private networks', () => {
    const check = (baseUrl: string) => () => COO.validateEntry!(entry({ baseUrl }), 'en');
    for (const local of ['http://localhost:11434/v1', 'http://127.0.0.1:8080', 'http://[::1]:1234', 'http://192.168.1.20:8000', 'http://10.0.0.5', 'http://172.20.1.1',
      'http://100.101.102.103:11434', 'http://nas.local:8080', 'http://desktop:1234', 'http://[fd12::1]:80', 'https://relay.example.com/v1']) expect(check(local)).not.toThrow();
    for (const remote of ['http://relay.example.com/v1', 'http://8.8.8.8:3000', 'http://172.32.0.1', 'http://100.128.0.1', 'http://[2001:db8::1]'])
      expect(check(remote)).toThrow('https');
  });

  it('an http remote endpoint saved before the rule sends no request: fetch is never called', async () => {
    const calls: unknown[] = [];
    vi.stubGlobal('fetch', async (...args: unknown[]) => { calls.push(args); return new Response('{}'); });
    try {
      const instance = COO.create('relay', entry({ baseUrl: 'http://relay.example.com/v1' }), host() as never);
      const request = { model: 'deepseek-flash', input: [] } as unknown as Request;
      await expect(instance.client.respond(request, {})).rejects.toThrow('https');
      expect(calls).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  /** A stub server that answers 500 for the first `failures` requests, then the usual completed response. */
  async function flakyStub(failures: number): Promise<{ url: string; seen: string[] }> {
    const seen: string[] = [];
    let left = failures;
    server = createServer(async (req, res) => {
      let raw = '';
      for await (const c of req) raw += c;
      seen.push(req.url ?? '');
      if (left-- > 0) {
        res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'boom' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        id: 'resp_1', object: 'response', model: 'deepseek-flash', status: 'completed', created_at: 1,
        output: [{ type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '你好', annotations: [] }] }],
        usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12, input_tokens_details: { cached_tokens: 4 }, output_tokens_details: { reasoning_tokens: 0 } },
      }));
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    return { url: `http://127.0.0.1:${(server!.address() as { port: number }).port}`, seen };
  }

  it('retryAttemptsOf reads the count, unset and junk as none, capped', () => {
    expect(retryAttemptsOf(entry())).toBe(0);
    expect(retryAttemptsOf(entry({ options: { retryAttempts: 3 } }))).toBe(3);
    expect(retryAttemptsOf(entry({ options: { retryAttempts: 99 } }))).toBe(10);
    expect(retryAttemptsOf(entry({ options: { retryAttempts: -1 } }))).toBe(0);
    expect(retryAttemptsOf(entry({ options: { retryAttempts: 'x' } }))).toBe(0);
  });

  it('retryAttempts: 5xx twice then success resolves within the extra attempts', async () => {
    const { url, seen } = await flakyStub(2);
    const instance = COO.create('deepseek', entry({ baseUrl: url, options: { retryAttempts: 2 } }), host() as never);
    const request = { model: 'deepseek-flash', input: [] } as unknown as Request;
    const out = await instance.client.respond(request, {});
    expect(out.response.output[0]).toMatchObject({ type: 'message' });
    expect(seen.length).toBeGreaterThanOrEqual(3);
  }, 30_000);

  it('retryAttempts unset: a persistent 5xx still rejects', async () => {
    const { url } = await flakyStub(99);
    const instance = COO.create('deepseek', entry({ baseUrl: url }), host() as never);
    const request = { model: 'deepseek-flash', input: [] } as unknown as Request;
    await expect(instance.client.respond(request, {})).rejects.toThrow();
  }, 30_000);

  /** A stub server that answers `status` to every request. */
  async function statusStub(status: number): Promise<{ url: string; seen: string[] }> {
    const seen: string[] = [];
    server = createServer(async (req, res) => {
      for await (const _ of req) { /* drain */ }
      seen.push(req.url ?? '');
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: `status ${status}` } }));
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    return { url: `http://127.0.0.1:${(server!.address() as { port: number }).port}`, seen };
  }

  it('a persistent 429 is retried by the transport itself before the provider layer counts it', async () => {
    const { url, seen } = await statusStub(429);
    const instance = COO.create('deepseek', entry({ baseUrl: url }), host() as never);
    const request = { model: 'deepseek-flash', input: [] } as unknown as Request;
    await expect(instance.client.respond(request, {})).rejects.toThrow();
    // 传输层自己的 4 次尝试(退避 1s/4s/10s);retryAttempts 在其上再乘一层
    expect(seen).toHaveLength(4);
  }, 60_000);

  it('retryAttempts: a 401 is not retried, whatever the count', async () => {
    const { url, seen } = await statusStub(401);
    const instance = COO.create('deepseek', entry({ baseUrl: url, options: { retryAttempts: 2 } }), host() as never);
    const request = { model: 'deepseek-flash', input: [] } as unknown as Request;
    await expect(instance.client.respond(request, {})).rejects.toThrow();
    expect(seen).toHaveLength(1);
  }, 30_000);

  it('passes the provider dry mount', () => {
    const report = dryMountProvider(COO, { scratchDir: mkdtempSync(join(tmpdir(), 'ds-dry-')) });
    expect(report.failures).toEqual([]);
  });

  it('posts to /responses with the key, keeps effort none for no thinking, and asks no encrypted reasoning back', async () => {
    const { url, seen } = await stub();
    const instance = COO.create('deepseek', entry({ baseUrl: url }), host() as never);
    const request = { model: 'deepseek-flash', input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: '在吗' }] }], reasoning: { effort: 'none' } } as unknown as Request;
    const out = await instance.client.respond(request, {});
    expect(out.response.output[0]).toMatchObject({ type: 'message' });
    expect(seen).toHaveLength(1);
    expect(seen[0].path).toBe('/responses');
    expect(seen[0].auth).toBe('Bearer sk-test');
    expect(seen[0].body).toMatchObject({ model: 'deepseek-flash', store: false, reasoning: { effort: 'none' } });
    expect(seen[0].body.include).toBeUndefined();
  });

  it('charges double inside the peak windows (UTC 01–04 and 06–10 on workdays)', () => {
    const [flash] = COO.prices(entry(), { model: 'deepseek-flash' }, AT);
    const meters = { ...unknownMeters(), input: 1_000_000, uncachedInput: 1_000_000, cachedInput: 0, output: 0, total: 1_000_000, reasoning: 0 };
    const cost = (at: string) => priceUsage(meters, [snapshotPrice(flash, { startedAt: at, requestedServiceTier: null })])[0].amount;
    expect(cost('2026-09-22T02:30:00.000Z')).toBeCloseTo(OFF_PEAK['deepseek-flash'].uncachedInput * 2, 6); // Tuesday, peak
    expect(cost('2026-09-22T12:00:00.000Z')).toBeCloseTo(OFF_PEAK['deepseek-flash'].uncachedInput, 6); // Tuesday, off-peak
    expect(cost('2026-09-26T02:30:00.000Z')).toBeCloseTo(OFF_PEAK['deepseek-flash'].uncachedInput, 6); // Saturday
  });

  it('accepts images whenever the endpoint is marked multimodal, on models the vendor table does not list too', () => {
    const spec = (model: string) => ({ model, thinking: true });
    expect(COO.accepts!(entry(), spec('deepseek-flash'), 'image/jpeg')).toBe(true);
    expect(COO.accepts!(entry(), spec('deepseek-v4-pro'), 'image/jpeg')).toBe(true);
    expect(COO.accepts!(entry({ multimodal: false }), spec('deepseek-flash'), 'image/png')).toBe(false);
  });

  it('sends each service the thinking level it takes, or none where it documents none', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const reply = { id: 'r', object: 'response', model: 'm', status: 'completed', created_at: 1, output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    try {
      const send = async (id: string, effort: string, model?: string) => {
        const v = VENDORS.find((x) => x.id === id)!;
        const instance = COO.create(id, entry({ baseUrl: siteOf(v, 'cn').baseUrl, spec: { model: model ?? v.model, thinking: true } }), host() as never);
        await instance.client.respond({ model: model ?? v.model, input: [], reasoning: { effort } } as unknown as Request, {});
        return bodies.at(-1)!.reasoning;
      };
      expect(await send('deepseek', 'max')).toEqual({ effort: 'max' });
      expect(await send('qwen', 'high')).toEqual({ effort: 'medium' });
      expect(await send('qwen', 'none')).toEqual({ effort: 'none' });
      expect(await send('kimi', 'none')).toEqual({ effort: 'low' });
      expect(await send('stepfun', 'max')).toEqual({ effort: 'high' });
      expect(await send('glm', 'high', 'glm-4.6v-flashx')).toBeUndefined();
      expect(await send('openai', 'none')).toEqual({ effort: 'none' });
      expect(await send('openai', 'none', 'gpt-6-astra')).toEqual({ effort: 'low' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('sends the screenshots of earlier batches with each request, as it does the newest', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const reply = { id: 'r', object: 'response', model: 'm', status: 'completed', created_at: 1, output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const instance = COO.create('deepseek', entry(), { ...host(), readBlob: () => Buffer.from('jpeg') } as never);
    const [frame] = RESERVED_FRAME_NAMES;
    const shot = (handle: string) => ({ handle, mime: 'image/jpeg', name: 'screen.jpg', fallbackText: '屏幕截图' });
    const shotResult = (callId: string, handle: string) => functionResult(callId, blobLine(shot(handle)), { blobs: [shot(handle)] });
    const context = [
      message('user', '开始'),
      functionCall('f1', frame!, '{}'), functionResult('f1', '[打字] 看看屏幕'),
      functionCall('c1', 'look', '{}'), shotResult('c1', 'blob:a.jpg'),
      functionCall('f2', frame!, '{}'), functionResult('f2', '[打字] 再看看'),
      functionCall('c2', 'look', '{}'), shotResult('c2', 'blob:b.jpg'),
    ];
    try {
      await instance.client.respond({ model: 'deepseek-flash', input: context.map((r) => r.item) } as unknown as Request, { context });
    } finally {
      vi.unstubAllGlobals();
    }
    const outputs = (bodies[0].input as Array<{ type: string; call_id?: string; output?: unknown }>)
      .filter((i) => i.type === 'function_call_output' && (i.call_id === 'c1' || i.call_id === 'c2'));
    expect(outputs[0].output).toContainEqual(expect.objectContaining({ type: 'input_image' }));
    expect(outputs[1].output).toContainEqual(expect.objectContaining({ type: 'input_image' }));
  });

  it('gives DeepSeek over Chat placeholder reasoning on tool calls after the newest user message while thinking is on', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const reply = { id: 'c', model: 'deepseek-flash', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const [frame] = RESERVED_FRAME_NAMES;
    const context = [
      message('user', '开始'),
      functionCall('c0', 'look', '{}'), functionResult('c0', '桌面'),
      message('user', '现在呢'),
      functionCall('f1', frame!, '{}'), functionResult('f1', '[打字] 几点了'),
    ];
    const send = async (thinking: boolean) => {
      const instance = COO.create('deepseek', entry({ options: { protocol: 'chat' }, spec: { model: 'deepseek-flash', thinking, reasoningEffort: 'low' } }), host() as never);
      await instance.client.respond({ model: 'deepseek-flash', input: context.map((r) => r.item), reasoning: { effort: thinking ? 'low' : 'none' } } as unknown as Request, { context });
      const calls = (bodies.at(-1)!.messages as Array<{ tool_calls?: Array<{ id: string }>; reasoning_content?: string }>).filter((m) => m.tool_calls);
      return Object.fromEntries(calls.map((m) => [m.tool_calls![0].id, m.reasoning_content]));
    };
    try {
      // the service answers 400 for a call after the newest user message without reasoning; earlier calls pass
      expect(await send(true)).toEqual({ c0: undefined, f1: '-' });
      expect(await send(false)).toEqual({ c0: undefined, f1: undefined });
      expect(bodies.at(-1)!.reasoning_effort).toBe('none');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('sends Step Plan over Chat under /step_plan with the thinking level it takes, and reads its reasoning', async () => {
    const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
    const reply = { id: 'c', model: 'step-5-preview', choices: [{ index: 0, message: { role: 'assistant', content: 'ok', reasoning_content: '想' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
    vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
      sent.push({ url: String(url), body: JSON.parse(init.body) as Record<string, unknown> });
      return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const v = VENDORS.find((x) => x.id === 'stepfun-plan')!;
    const instance = COO.create(v.id, entry({ baseUrl: siteOf(v, 'cn').baseUrl, spec: { model: v.model, thinking: true, reasoningEffort: 'max' } }), host() as never);
    try {
      const out = await instance.client.respond({ model: v.model, input: [message('user', '在吗').item], reasoning: { effort: 'max' } } as unknown as Request, {});
      expect(sent[0].url).toBe('https://api.stepfun.com/step_plan/v1/chat/completions');
      expect(sent[0].body).toMatchObject({ model: 'step-5-preview', reasoning_effort: 'high' });
      expect(out.response.output[0]).toMatchObject({ type: 'reasoning', content: [{ text: '想' }] });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('moves tool result images into a user message after them for a service whose tool output takes text only', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const reply = { id: 'r', object: 'response', model: 'm', status: 'completed', created_at: 1, output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const shot = { handle: 'blob:a.jpg', mime: 'image/jpeg', name: 'screen.jpg', fallbackText: '屏幕截图' };
    const image = { type: 'input_image', image_url: `data:image/jpeg;base64,${Buffer.from('jpeg').toString('base64')}` };
    const context = [message('user', '看看屏幕'), functionCall('c1', 'look', '{}'), functionResult('c1', blobLine(shot), { blobs: [shot] })];
    const send = async (id: string) => {
      const v = VENDORS.find((x) => x.id === id)!;
      const instance = COO.create(id, entry({ baseUrl: siteOf(v, 'cn').baseUrl, spec: { model: v.model, thinking: true } }), { ...host(), readBlob: () => Buffer.from('jpeg') } as never);
      await instance.client.respond({ model: v.model, input: context.map((r) => r.item) } as unknown as Request, { context });
      const input = bodies.at(-1)!.input as Array<Record<string, unknown>>;
      return input.slice(input.findIndex((i) => i.type === 'function_call_output'));
    };
    try {
      expect(await send('qwen')).toMatchObject([
        { type: 'function_call_output', call_id: 'c1', output: blobLine(shot) },
        { type: 'message', role: 'user', content: [image] },
      ]);
      expect(await send('deepseek')).toMatchObject([
        { type: 'function_call_output', call_id: 'c1', output: [{ type: 'input_text', text: blobLine(shot) }, image] },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('sends DeepSeek placeholder reasoning before a tool call with none recorded, and OpenRouter none', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const reply = { id: 'r', object: 'response', model: 'm', status: 'completed', created_at: 1, output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const context = [message('user', '几点了'), functionCall('c1', 'clock', '{}'), functionResult('c1', '12:00')];
    const types = async (id: string) => {
      const v = VENDORS.find((x) => x.id === id)!;
      const instance = COO.create(id, entry({ baseUrl: siteOf(v, 'cn').baseUrl, spec: { model: v.model, thinking: true } }), host() as never);
      await instance.client.respond({ model: v.model, input: context.map((r) => r.item) } as unknown as Request, { context });
      return (bodies.at(-1)!.input as Array<{ type: string }>).map((i) => i.type);
    };
    try {
      expect(await types('deepseek')).toEqual(['message', 'reasoning', 'function_call', 'function_call_output']);
      expect(await types('openrouter')).toEqual(['message', 'function_call', 'function_call_output']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('leaves blank assistant messages out of what Kimi is sent, and sends them to a service without the quirk', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const reply = { id: 'r', object: 'response', model: 'm', status: 'completed', created_at: 1, output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const blank = message('assistant', '');
    const rest = [message('user', '你好'), message('assistant', '在'), message('user', '往右走'), functionCall('c1', 'pet_move_to', '{}'), functionResult('c1', 'ok')];
    const context = [...rest.slice(0, 3), blank, ...rest.slice(3)];
    const input = async (id: string, records: typeof context) => {
      const v = VENDORS.find((x) => x.id === id)!;
      const instance = COO.create(id, entry({ baseUrl: siteOf(v, 'cn').baseUrl, spec: { model: v.model, thinking: true } }), host() as never);
      await instance.client.respond({ model: v.model, input: records.map((r) => r.item) } as unknown as Request, { context: records });
      return bodies.at(-1)!.input as Array<Record<string, unknown>>;
    };
    try {
      const kimi = await input('kimi', context);
      expect(kimi.some((i) => i.id === blank.item.id)).toBe(false);
      expect(kimi).toEqual(await input('kimi', rest));
      expect((await input('deepseek', context)).filter((i) => i.type === 'message').map((i) => i.id))
        .toEqual([rest[0], rest[1], rest[2], blank].map((r) => r.item.id));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reads the reasoning streams of StepFun and Qwen, which the standard parser rejects', async () => {
    const at = { output_index: 0, item_id: 'rs_1', content_index: 0 };
    const message = { id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '好', annotations: [] }] };
    const tail = [
      { type: 'response.output_item.added', output_index: 1, item: { ...message, status: 'in_progress', content: [] } },
      { type: 'response.content_part.added', output_index: 1, item_id: 'msg_1', content_index: 0, part: { type: 'output_text', text: '', annotations: [] } },
      { type: 'response.output_text.delta', output_index: 1, item_id: 'msg_1', content_index: 0, delta: '好' },
      { type: 'response.output_text.done', output_index: 1, item_id: 'msg_1', content_index: 0, text: '好' },
      { type: 'response.content_part.done', output_index: 1, item_id: 'msg_1', content_index: 0, part: message.content[0] },
      { type: 'response.output_item.done', output_index: 1, item: message },
      { type: 'response.completed', response: { id: 'resp_1', object: 'response', model: 'm', status: 'completed', output: [message], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
    ];
    const reasoning = { id: 'rs_1', type: 'reasoning', summary: [], content: null, encrypted_content: null };
    const streams: Record<string, object[]> = {
      // StepFun's documented stream: vLLM's reasoning_part events; the item closes with null content and
      // is left out of the terminal response
      stepfun: [
        { type: 'response.output_item.added', output_index: 0, item: { ...reasoning, status: 'in_progress' } },
        { type: 'response.reasoning_part.added', ...at, part: { type: 'reasoning_text', text: '' } },
        { type: 'response.reasoning_text.delta', ...at, delta: '想' },
        { type: 'response.reasoning_text.done', ...at, text: '想' },
        { type: 'response.reasoning_part.done', ...at, part: { type: 'reasoning_text', text: '想' } },
        { type: 'response.output_item.done', output_index: 0, item: { ...reasoning, status: 'completed' } },
        ...tail,
      ],
      // Qwen as reported: reasoning deltas with no part added first
      qwen: [
        { type: 'response.output_item.added', output_index: 0, item: { ...reasoning, status: 'in_progress' } },
        { type: 'response.reasoning_text.delta', ...at, delta: '想' },
        { type: 'response.reasoning_text.done', ...at, text: '想' },
        { type: 'response.output_item.done', output_index: 0, item: { ...reasoning, status: 'completed' } },
        ...tail,
      ],
    };
    let events: object[] = [];
    vi.stubGlobal('fetch', async () => {
      const all = [{ type: 'response.created', response: { id: 'resp_1', object: 'response', model: 'm', status: 'in_progress', output: [] } }, ...events];
      const sse = all.map((e, i) => `data: ${JSON.stringify({ ...e, sequence_number: i })}\n\n`).join('');
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    try {
      for (const [id, stream] of Object.entries(streams)) {
        events = stream;
        const v = VENDORS.find((x) => x.id === id)!;
        const instance = COO.create(id, entry({ baseUrl: siteOf(v, 'cn').baseUrl, spec: { model: v.model, thinking: true } }), host() as never);
        const out = await instance.client.respond({ model: v.model, input: [] } as unknown as Request, { onEvent: () => {} });
        expect(out.response.output.map((item) => item.type), id).toEqual(['reasoning', 'message']);
        expect(out.response.output[0], id).toMatchObject({ content: [{ type: 'reasoning_text', text: '想' }] });
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('prices the default model of each service whose price page states per-model prices, and no other service', () => {
    for (const v of VENDORS) {
      const quotes = COO.prices(entry({ baseUrl: siteOf(v, 'cn').baseUrl }), { model: v.model }, AT);
      expect(quotes.some((q) => q.models.includes(v.model)), v.id).toBe(['deepseek', 'openai', 'anthropic', 'gemini', 'xai'].includes(v.id));
    }
  });

  it('tells the service and its platform from the base URL, trailing slash or not, and nothing else', () => {
    for (const v of VENDORS) {
      const sites = regionsOf(v).length ? regionsOf(v).map((r) => [r, siteOf(v, r)] as const) : [[null, siteOf(v, 'cn')] as const];
      for (const [region, site] of sites) {
        expect(locate(site.baseUrl), `${v.id} ${region}`).toMatchObject({ vendor: { id: v.id }, region });
        expect(locate(`${site.baseUrl}/`)?.region).toBe(region);
        expect(vendorEntry(v, v.model, region ?? 'cn')).toMatchObject({ kind: 'coo', baseUrl: site.baseUrl, secret: v.secret, spec: { model: v.model } });
      }
      expect(VENDOR_ICONS[v.id], v.id).toMatch(/^<svg /);
    }
    // every platform of every service has its own endpoint, so each keeps its own key
    const names = VENDORS.flatMap((v) => [endpointName(v, 'cn'), endpointName(v, 'intl')]);
    expect(new Set(names).size).toBe(VENDORS.length + VENDORS.filter((v) => regionsOf(v).length).length);
    expect(VENDORS[0]!.id).toBe('deepseek');
    // Zhipu's mainland Responses endpoint is not under its chat path; Z.ai's chat path is the international platform
    expect(vendorOf('https://open.bigmodel.cn/api/paas/v4')).toBeNull();
    expect(locate('https://api.z.ai/api/paas/v4')).toMatchObject({ vendor: { id: 'glm' }, region: 'intl', site: { protocol: 'chat' } });
    expect(vendorOf('http://127.0.0.1:1234/v1')).toBeNull();
  });

  it("sends each protocol to its own path with its own key header; a listed URL takes its platform's protocol", async () => {
    const seen: Array<{ path: string; headers: IncomingHttpHeaders }> = [];
    const replies: Record<string, object> = {
      '/responses': { id: 'r1', object: 'response', model: 'm', status: 'completed', created_at: 1, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        output: [{ type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ok', annotations: [] }] }] },
      '/chat/completions': { id: 'c1', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
      '/v1/messages': { id: 'msg_1', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn',
        stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } },
      '/models/m:generateContent': { candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } },
    };
    server = createServer(async (req, res) => {
      for await (const _ of req) { /* drain the body */ }
      const path = (req.url ?? '').split('?')[0]!;
      seen.push({ path, headers: req.headers });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(replies[path] ?? {}));
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const url = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
    for (const protocol of PROTOCOLS) {
      const instance = COO.create('x', entry({ baseUrl: url, options: { protocol }, spec: { model: 'm', thinking: false } }), host() as never);
      const out = await instance.client.respond({ model: 'm', input: [] } as unknown as Request, { context: [message('user', '在吗')] });
      expect(out.response.output.find((item) => item.type === 'message'), protocol).toMatchObject({ content: [{ text: 'ok' }] });
    }
    expect(seen.map((s) => s.path)).toEqual(['/responses', '/chat/completions', '/v1/messages', '/models/m:generateContent']);
    expect(seen.map((s) => s.headers.authorization ?? s.headers['x-api-key'] ?? s.headers['x-goog-api-key']))
      .toEqual(['Bearer sk-test', 'Bearer sk-test', 'sk-test', 'sk-test']);
    expect(protocolOf(entry({ baseUrl: url }))).toBe('responses');
    for (const v of VENDORS) for (const r of ['cn', 'intl'] as const) expect(protocolOf(entry({ baseUrl: siteOf(v, r).baseUrl }))).toBe(siteOf(v, r).protocol);
  });
});

describe('connecting a service through the WebUI routes', () => {
  /** A console that knows the endpoints in `existing`, records every call, and tests with `testOk`. */
  function fakeConsole(existing: string[], testOk: boolean) {
    const calls: Array<[string, unknown]> = [];
    const call = (async (path: string, body?: unknown) => {
      calls.push([path, body]);
      if (path === '/api/providers' && body === undefined) return { providers: existing.map((name) => ({ name })) };
      if (path.endsWith('/test')) return testOk ? { ok: true, elapsedMs: 42 } : { ok: false, hint: '密钥无效' };
      if (body === undefined) return { name: path.split('/').pop(), entry: { kind: 'coo', spec: { model: 'mine' } }, revision: 'r1' };
      return {};
    }) as WebUiCall;
    return { call, calls };
  }
  const qwen = VENDORS.find((v) => v.id === 'qwen')!;

  it('creates the endpoint the first time, tests it, makes it active and resumes', async () => {
    const { call, calls } = fakeConsole(['deepseek'], true);
    expect(await connectVendor(call, qwen, 'sk-1')).toEqual({ ok: true, ms: 42, why: null });
    expect(calls.map(([p]) => p)).toEqual(['/api/providers', '/api/providers', '/api/providers/qwen/test', '/api/providers/qwen/activate', '/api/run/resume']);
    expect(calls[1]![1]).toEqual({ name: 'qwen', entry: vendorEntry(qwen), secretValue: 'sk-1' });
  });

  it("keeps an existing endpoint's own settings and only replaces its key", async () => {
    const { call, calls } = fakeConsole(['qwen'], true);
    await connectVendor(call, qwen, 'sk-2');
    expect(calls[2]).toEqual(['/api/providers/qwen/save', { name: 'qwen', entry: { kind: 'coo', spec: { model: 'mine' } }, expectedRevision: 'r1', secretValue: 'sk-2' }]);
  });

  it('sets the model typed in, keeps the saved key when none is typed, and starts a new endpoint on it', async () => {
    const saved = fakeConsole(['qwen'], true);
    await connectVendor(saved.call, qwen, '', 'qwen3.8-plus');
    expect(saved.calls[2]).toEqual(['/api/providers/qwen/save', {
      name: 'qwen', entry: { kind: 'coo', spec: { model: 'qwen3.8-plus' }, multimodal: false }, expectedRevision: 'r1', secretValue: undefined,
    }]);
    const fresh = fakeConsole([], true);
    await connectVendor(fresh.call, qwen, 'sk-3', 'qwen3.8-flash');
    expect(fresh.calls[1]![1]).toEqual({ name: 'qwen', entry: vendorEntry(qwen, 'qwen3.8-flash'), secretValue: 'sk-3' });
  });

  it('does not switch to an endpoint whose test fails', async () => {
    const { call, calls } = fakeConsole([], false);
    expect(await connectVendor(call, qwen, 'bad')).toEqual({ ok: false, ms: null, why: '密钥无效' });
    expect(calls.some(([p]) => p.endsWith('/activate') || p === '/api/run/resume')).toBe(false);
  });
});

describe('audio on a Gemini endpoint', () => {
  const gemini = () => entry({ baseUrl: siteOf(VENDORS.find((v) => v.id === 'gemini')!, 'intl').baseUrl, spec: { model: 'gemini-x-flash', thinking: false } });

  it('accepts audio and video on a multimodal Gemini endpoint and only images elsewhere', () => {
    const spec = (model: string) => ({ model, thinking: true });
    expect(COO.accepts!(gemini(), spec('gemini-x-flash'), 'audio/wav')).toBe(true);
    expect(COO.accepts!(gemini(), spec('gemini-x-flash'), 'video/mp4')).toBe(true);
    expect(COO.accepts!(gemini(), spec('gemini-x-flash'), 'application/zip')).toBe(false);
    expect(COO.accepts!({ ...gemini(), multimodal: false }, spec('gemini-x-flash'), 'audio/wav')).toBe(false);
    expect(COO.accepts!(entry(), spec('deepseek-flash'), 'audio/wav')).toBe(false);
  });

  it('puts heard audio in the request body as inline data, earlier recordings included', async () => {
    const bodies: Array<{ contents: Array<{ role: string; parts: Array<Record<string, any>> }> }> = [];
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
      urls.push(url);
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const wav: Record<string, Buffer> = { 'log:old.wav': Buffer.from('RIFF-old'), 'log:new.wav': Buffer.from('RIFF-new') };
    const instance = COO.create('gemini', gemini(), { ...host(), readBlob: (handle: string) => wav[handle] ?? null } as never);
    const heard = (handle: string, text: string) => {
      const ref = { handle, mime: 'audio/wav', fallbackText: text };
      return { ...message('user', blobLine(ref)), context: { blobs: [ref] } };
    };
    const context = [heard('log:old.wav', 'traffic'), message('assistant', 'heard it'), heard('log:new.wav', 'birds')];
    try {
      await instance.client.respond({ model: 'gemini-x-flash', input: context.map((r) => r.item) } as unknown as Request, { context });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(urls[0]).toContain('/models/gemini-x-flash:generateContent');
    const parts = bodies[0].contents.flatMap((c) => c.parts);
    expect(parts.filter((p) => p.inlineData)).toEqual(['log:old.wav', 'log:new.wav'].map((handle) => ({ inlineData: { mimeType: 'audio/wav', data: wav[handle].toString('base64') } })));
    expect(parts.some((p) => typeof p.text === 'string' && p.text.includes('traffic'))).toBe(true);
  });

});

describe('audio on a Doubao endpoint', () => {
  const doubao = () => entry({ baseUrl: siteOf(VENDORS.find((v) => v.id === 'doubao')!, 'cn').baseUrl, spec: { model: 'doubao-seed-x', thinking: false } });
  const spec = { model: 'doubao-seed-x', thinking: false };

  it('accepts the audio types the service takes on a multimodal Doubao endpoint only', () => {
    expect(COO.accepts!(doubao(), spec, 'audio/wav')).toBe(true);
    expect(COO.accepts!(doubao(), spec, 'audio/mpeg')).toBe(true);
    expect(COO.accepts!(doubao(), spec, 'audio/ogg')).toBe(false);
    expect(COO.accepts!(doubao(), spec, 'video/mp4')).toBe(false);
    expect(COO.accepts!({ ...doubao(), multimodal: false }, spec, 'audio/wav')).toBe(false);
    expect(COO.accepts!(entry(), spec, 'audio/wav')).toBe(false);
  });

  it('sends audio as input_audio in the item that carries it, in a tool result before its images', async () => {
    const bodies: Array<{ input: Array<Record<string, any>> }> = [];
    const reply = { id: 'r', object: 'response', model: 'm', status: 'completed', created_at: 1, output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const bytes: Record<string, Buffer> = { 'log:old.wav': Buffer.from('RIFF-old'), 'log:new.wav': Buffer.from('RIFF-new'), 'log:tool.mp3': Buffer.from('ID3'), 'log:a.jpg': Buffer.from('jpeg') };
    const instance = COO.create('doubao', doubao(), { ...host(), readBlob: (handle: string) => bytes[handle] ?? null } as never);
    const ref = (handle: string, mime: string) => ({ handle, mime, fallbackText: handle });
    const heard = (handle: string) => ({ ...message('user', blobLine(ref(handle, 'audio/wav'))), context: { blobs: [ref(handle, 'audio/wav')] } });
    const both = [ref('log:tool.mp3', 'audio/mpeg'), ref('log:a.jpg', 'image/jpeg')];
    const audio = (handle: string, mime: string) => ({ type: 'input_audio', audio_url: `data:${mime};base64,${bytes[handle]!.toString('base64')}` });
    const ask = [heard('log:old.wav'), message('assistant', 'heard it'), heard('log:new.wav')];
    const tool = [...ask, functionCall('c1', 'listen', '{}'), functionResult('c1', 'clip', { blobs: both })];
    try {
      await instance.client.respond({ model: 'doubao-seed-x', input: ask.map((r) => r.item) } as unknown as Request, { context: ask });
      await instance.client.respond({ model: 'doubao-seed-x', input: tool.map((r) => r.item) } as unknown as Request, { context: tool });
    } finally {
      vi.unstubAllGlobals();
    }
    const audioParts = (input: Array<Record<string, any>>) => input.flatMap((i) => (Array.isArray(i.content) ? i.content : []).filter((p: any) => p.type === 'input_audio'));
    expect(audioParts(bodies[0].input)).toEqual([audio('log:old.wav', 'audio/wav'), audio('log:new.wav', 'audio/wav')]);
    const input = bodies[1].input;
    const at = input.findIndex((i) => i.type === 'function_call_output' && i.call_id === 'c1');
    // the tool result keeps its audio and its image, audio first; nothing follows it
    expect(input[at].output.map((p: any) => p.type).filter((t: string) => t !== 'input_text')).toEqual(['input_audio', 'input_image']);
    expect(input[at].output).toContainEqual(audio('log:tool.mp3', 'audio/mpeg'));
    expect(input.slice(at + 1)).toEqual([]);
  });
});

describe('past reasoning on a Chat endpoint', () => {
  const reply = {
    id: 'c1', model: 'deepseek-flash',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };

  /** A real HTTP endpoint that records every Chat body and answers with a plain completion. */
  async function chatStub(): Promise<{ url: string; bodies: Array<Record<string, unknown>> }> {
    const bodies: Array<Record<string, unknown>> = [];
    server = createServer(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      bodies.push(JSON.parse(raw) as Record<string, unknown>);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    return { url: `http://127.0.0.1:${(server!.address() as { port: number }).port}`, bodies };
  }

  let serial = 0;
  const thought = (text: string, context: ContextMeta = {}): ContextRecord => record({
    type: 'reasoning', id: `rs_${++serial}`, summary: [], status: 'completed',
    content: [{ type: 'reasoning_text', text }],
  } as never, context);
  /** One model response: its reasoning and the tool call it made, in the same response group. */
  const response = (reasoning: string, callId: string, name = 'look'): ContextRecord[] => {
    const responseId = `r${++serial}`;
    return [thought(reasoning, { responseId }), functionCall(callId, name, '{}', { responseId })];
  };
  const oneStep = (n: number): ContextRecord[] => [...response(`想 ${n}`, `w${n}`), functionResult(`w${n}`, 'ok')];

  const send = async (
    url: string, bodies: Array<Record<string, unknown>>, context: ContextRecord[],
    options: Record<string, unknown>, keepThinking = true,
  ): Promise<Record<string, unknown>> => {
    const instance = COO.create('local', entry({ baseUrl: url, options: { protocol: 'chat', ...options } }), { ...host(), keepThinking: () => keepThinking } as never);
    await instance.client.respond({ model: 'deepseek-flash', input: context.map((r) => r.item), reasoning: { effort: 'high' } } as unknown as Request, { context });
    return bodies.at(-1)!;
  };
  const chatReasonings = (body: Record<string, unknown>): Array<string | undefined> =>
    (body.messages as Array<Record<string, unknown>>).filter((m) => m.role === 'assistant').map((m) => m.reasoning_content as string | undefined);

  const crossTurn = (): ContextRecord[] => [
    message('user', '第一轮'),
    ...response('旧一想', 'c1'), functionResult('c1', '桌面'),
    ...response('旧二想', 'c2'), functionResult('c2', '好'),
    ...response('收尾想', 'end1', 'end_turn'), functionResult('end1', '[turn ended]'),
    message('user', '第二轮'),
    ...response('新想', 'c3'), functionResult('c3', '好'),
  ];

  it('drops the reasoning before the current turn and keeps the tool pairs', async () => {
    const { url, bodies } = await chatStub();
    const body = await send(url, bodies, crossTurn(), { pastReasoning: 'enhanced' });
    const messages = body.messages as Array<Record<string, unknown>>;
    const assistants = messages.filter((m) => m.role === 'assistant');
    expect(assistants.map((m) => m.reasoning_content)).toEqual([undefined, undefined, undefined, '新想']);
    expect(assistants[0]?.content).toBe('');
    expect(assistants[0]?.tool_calls).toEqual([{ id: 'c1', type: 'function', function: { name: 'look', arguments: '{}' } }]);
    const receipts = messages.filter((m) => m.role === 'tool');
    const calls = assistants.flatMap((m) => (m.tool_calls as Array<{ id: string }> | undefined) ?? []);
    expect(receipts.map((m) => m.tool_call_id)).toEqual(calls.map((c) => c.id));
    expect(receipts[0]?.content).toBe('桌面');
  });

  it('keeps the body byte-identical when no mode is set, and leaves the old keepThinking branch alone', async () => {
    const { url, bodies } = await chatStub();
    const untouched = await send(url, bodies, crossTurn(), {});
    const keep = await send(url, bodies, crossTurn(), { pastReasoning: 'keep' });
    expect(JSON.stringify(untouched)).toBe(JSON.stringify(keep));

    // with keepThinking false the default still drops everything before the newest user message,
    // including the reasoning of an earlier step in the same turn
    const midTurn = [
      message('user', '第一轮'),
      ...response('旧想', 'c1'), functionResult('c1', '好'),
      ...response('收尾想', 'end1', 'end_turn'), functionResult('end1', '[turn ended]'),
      message('user', '第二轮'),
      ...response('本轮一想', 'c2'), functionResult('c2', '好'),
      message('user', '[system] 3 new events, 12:00.'),
      ...response('本轮二想', 'c3'), functionResult('c3', '好'),
    ];
    expect(chatReasonings(await send(url, bodies, midTurn, {}, false))).toEqual([undefined, undefined, undefined, '本轮二想']);
    expect(chatReasonings(await send(url, bodies, midTurn, { pastReasoning: 'enhanced' }))).toEqual([undefined, undefined, '本轮一想', '本轮二想']);
  });

  it('lets Core\'s switch win: with keepThinking false an endpoint mode replays nothing', async () => {
    const { url, bodies } = await chatStub();
    expect(chatReasonings(await send(url, bodies, crossTurn(), { pastReasoning: 'enhanced' }, false)).filter(Boolean)).toEqual([]);
    expect(chatReasonings(await send(url, bodies, crossTurn(), { pastReasoning: 'keep' }, false)).filter(Boolean)).toEqual([]);
  });

  it('keeps the reasoning of the head message', async () => {    const { url, bodies } = await chatStub();
    const context = [
      record({ type: 'reasoning', id: 'rs_head', summary: [], status: 'completed', content: [{ type: 'reasoning_text', text: '风格锚' }] } as never, { head: true, responseId: 'h' }),
      functionCall('h1', 'style', '{}', { head: true, responseId: 'h' }),
      functionResult('h1', 'ok'),
      message('user', '第一轮'), ...oneStep(1),
      ...response('收尾想', 'end1', 'end_turn'), functionResult('end1', '[turn ended]'),
      message('user', '第二轮'), ...oneStep(2),
    ];
    const body = await send(url, bodies, context, { pastReasoning: 'enhanced' });
    expect(chatReasonings(body)).toEqual(['风格锚', undefined, undefined, '想 2']);
  });

  it('keeps about the last two windows of steps and moves the boundary only at a multiple of the width', async () => {
    const { url, bodies } = await chatStub();
    const oneTurn = (count: number): ContextRecord[] => {
      const records: ContextRecord[] = [message('user', '一个回合')];
      for (let n = 1; n <= count; n++) records.push(...oneStep(n));
      return records;
    };
    const reasoningsAt = async (count: number, turnWindow?: number): Promise<Array<string | undefined>> =>
      chatReasonings(await send(url, bodies, oneTurn(count), { pastReasoning: 'enhanced', ...(turnWindow === undefined ? {} : { turnWindow }) }));

    const kept = await reasoningsAt(20);
    expect(kept.slice(0, DEFAULT_TURN_WINDOW - 1).every((reasoning) => reasoning === undefined)).toBe(true);
    expect(kept.slice(DEFAULT_TURN_WINDOW - 1)).toEqual(
      Array.from({ length: 20 - DEFAULT_TURN_WINDOW + 1 }, (_, k) => `想 ${k + DEFAULT_TURN_WINDOW}`),
    );
    expect(kept.filter(Boolean).length).toBeGreaterThan(DEFAULT_TURN_WINDOW);
    expect(kept.filter(Boolean).length).toBeLessThanOrEqual(2 * DEFAULT_TURN_WINDOW);

    const narrow = await reasoningsAt(20, 4);
    expect(narrow.slice(0, 15).every((reasoning) => reasoning === undefined)).toBe(true);
    expect(narrow.slice(15)).toEqual(['想 16', '想 17', '想 18', '想 19', '想 20']);

    expect((await reasoningsAt(15)).every((reasoning) => reasoning !== undefined)).toBe(true);
    const atSixteen = await reasoningsAt(16);
    expect(atSixteen[0]).toBeUndefined();
    expect(atSixteen[DEFAULT_TURN_WINDOW - 1]).toBe(`想 ${DEFAULT_TURN_WINDOW}`);
    expect((await reasoningsAt(17)).slice(0, 16)).toEqual(atSixteen);
  });
});

describe('the pastReasoning setting', () => {
  it('is offered in the protocol block, validated and normalized', () => {
    const group = COO.config('x', entry(), 'zh')[0]!;
    const property = group.schema.properties!['providers.x.options.pastReasoning'];
    expect(property).toMatchObject({ type: 'string', enum: ['', ...PAST_REASONING_MODES] });
    expect(property.title).toBe('过往推理');
    expect(() => COO.validateEntry!(entry({ options: { pastReasoning: 'Enhanced' } }), 'en')).toThrow('off / keep / enhanced');
    expect(COO.normalize!(entry({ options: { pastReasoning: '', protocol: '' } })).options).toEqual({});
    expect(pastReasoningOf(entry({ options: { pastReasoning: 'enhanced' } }))).toBe('enhanced');
    expect(pastReasoningOf(entry({ options: { pastReasoning: 'nope' } }))).toBeUndefined();
    expect(turnWindowOf(entry({ options: { turnWindow: 4 } }))).toBe(4);
    expect(turnWindowOf(entry())).toBe(DEFAULT_TURN_WINDOW);
  });

  it('lets an explicit turnWindow win over the model window, and adapts when unset', () => {
    const explicit = entry({ options: { turnWindow: 4 } });
    expect(turnWindowOf(explicit, 260_000)).toBe(4);
    expect(turnWindowOf(explicit, 8_000)).toBe(4);
    expect(turnWindowOf(entry(), 260_000)).toBe(8);
    expect(turnWindowOf(entry(), 100_000)).toBe(6);
    expect(turnWindowOf(entry(), 50_000)).toBe(4);
    expect(turnWindowOf(entry(), 8_000)).toBe(2);
    expect(turnWindowOf(entry())).toBe(DEFAULT_TURN_WINDOW);
    expect(turnWindowOf(entry(), undefined)).toBe(DEFAULT_TURN_WINDOW);
  });

  it('offers parallel tool calls, a boolean that is only sent when true', async () => {
    const group = COO.config('x', entry(), 'zh')[0]!;
    const property = group.schema.properties!['providers.x.options.parallelToolCalls'];
    expect(property).toMatchObject({ type: 'boolean' });
    expect(parallelToolCallsOf(entry({ options: { parallelToolCalls: true } }))).toBe(true);
    expect(parallelToolCallsOf(entry())).toBe(false);
    expect(() => COO.validateEntry!(entry({ options: { parallelToolCalls: 'yes' } as never }), 'en')).toThrow();
    for (const language of LANGUAGES) {
      const p = COO.config('x', entry(), language)[0]!.schema.properties!['providers.x.options.parallelToolCalls'];
      expect(p.title, language).toBeTruthy();
      expect(p.description, language).toBeTruthy();
    }
  });

  it('has a title and a description in every language', () => {
    for (const language of LANGUAGES) {
      const group = COO.config('x', entry(), language)[0]!;
      const property = group.schema.properties!['providers.x.options.pastReasoning'];
      expect(property.title, language).toBeTruthy();
      expect(property.description, language).toBeTruthy();
    }
  });
});
