// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import bundle from '../packages/cortico-world-desktop-pet/src/webui/client.ts';
import { petText } from '../packages/cortico-world-desktop-pet/src/i18n/index.ts';
import { createConsoleUi } from '../console/base/ui/index.ts';

const S = petText('zh').mcpPanel;

let life;
afterEach(() => { life?.abort(); document.body.replaceChildren(); vi.restoreAllMocks(); });

const svc = (over = {}) => ({
  id: 'weather', name: 'weather', description: '按城市取当前天气', owner: 'pet',
  status: 'ready', spec: 'mcp-weather', enabled: true,
  tools: [{ name: 'forecast', description: '未来三天' }, { name: 'now', description: '当前' }],
  ...over,
});

async function mount(invoke) {
  life = new AbortController();
  const root = document.createElement('div');
  document.body.append(root);
  bundle.panels.mcp.mount({
    pageId: 'world:desktop-pet', panelId: 'mcp', language: 'zh', root, signal: life.signal,
    ui: createConsoleUi({ doc: document, overlayHost: document.body, signal: life.signal, memo: { get: (_, fallback) => fallback, set() {} } }),
    invoke,
    interval: () => ({ dispose() {} }),
    own: (d) => d,
    stream: () => ({ dispose() {}, send() {}, open: false }),
  });
  return root;
}

describe('the MCP panel', () => {
  it('draws one card per service with its owner, status and tools folded away', async () => {
    const root = await mount(async () => ({ services: [svc(), svc({ id: 'fs', name: 'filesystem', owner: 'user', spec: '@modelcontextprotocol/server-filesystem' })] }));
    await vi.waitFor(() => expect(root.querySelectorAll('.mcp-card').length).toBe(2));

    const [pet, user] = root.querySelectorAll('.mcp-card');
    expect(pet.querySelector('.mcp-name').textContent).toBe('weather');
    expect(pet.querySelector('.mcp-owner').textContent).toBe(S.owner.pet);
    expect(pet.dataset.owner).toBe('pet');
    expect(pet.querySelector('.mcp-status').dataset.state).toBe('ready');
    expect(pet.querySelector('.mcp-status').textContent).toContain(S.status.ready);
    expect(pet.querySelector('.mcp-meta').textContent).toContain('mcp-weather');
    expect(pet.querySelector('.mcp-meta').textContent).toContain(S.toolCount(2));
    expect(user.querySelector('.mcp-owner').textContent).toBe(S.owner.user);
  });

  it('folds the tools away until the card says to open them', async () => {
    const root = await mount(async () => ({ services: [svc()] }));
    await vi.waitFor(() => expect(root.querySelectorAll('.mcp-card').length).toBe(1));
    const card = root.querySelector('.mcp-card');
    const toggle = [...card.querySelectorAll('button')].find((el) => el.textContent === S.tools);
    // the rows sit in the collapsed box (the height animates from 0fr); the state the button reports is the fold
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(card.classList.contains('is-open')).toBe(false);
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(card.classList.contains('is-open')).toBe(true);
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('lists a tool under its World name and calls it with the arguments typed in', async () => {
    const calls = [];
    const root = await mount(async (method, args) => {
      if (method === 'state') return { services: [svc()] };
      calls.push([method, args]);
      return { text: '晴，21 度', failed: false };
    });
    await vi.waitFor(() => expect(root.querySelectorAll('.mcp-card').length).toBe(1));

    const tools = [...root.querySelectorAll('button')].find((el) => el.textContent === S.tools);
    tools.click();
    const row = root.querySelector('.mcp-tool');
    expect(row.querySelector('.mcp-toolname').textContent).toBe('mcp_weather_forecast');
    expect(row.querySelector('.mcp-tooldesc').textContent).toBe('未来三天');

    row.querySelector('.mcp-call').click();
    const area = document.querySelector('.modal textarea, .modal .mcp-form-args');
    expect(area).not.toBeNull();
    area.value = '{"city":"上海"}';
    const run = [...document.querySelectorAll('.modal button')].find((el) => el.textContent === S.run);
    run.click();
    await vi.waitFor(() => expect(document.querySelector('.mcp-result').textContent).toBe('晴，21 度'));
    expect(calls).toEqual([['call', [{ id: 'weather', tool: 'forecast', args: { city: '上海' } }]]]);
  });

  it('offers 卸载 for a service the pet registered and not for one the person installed', async () => {
    const root = await mount(async () => ({ services: [svc(), svc({ id: 'fs', name: 'filesystem', owner: 'user' })] }));
    await vi.waitFor(() => expect(root.querySelectorAll('.mcp-card').length).toBe(2));
    const [pet, user] = root.querySelectorAll('.mcp-card');

    const open = (card) => [...card.querySelectorAll('button')].find((el) => el.textContent === '⋯').click();
    open(pet);
    expect([...pet.querySelectorAll('.mcp-menuitem')].map((b) => b.textContent)).toEqual([S.disable, S.uninstall]);
    open(user);
    expect([...user.querySelectorAll('.mcp-menuitem')].map((b) => b.textContent)).toEqual([S.disable]);
  });

  it('reads a disabled service as stopped even while its runtime says error', async () => {
    const root = await mount(async () => ({ services: [svc({ enabled: false, status: 'error', reason: 'spawn failed' })] }));
    await vi.waitFor(() => expect(root.querySelector('.mcp-status')).not.toBeNull());
    const status = root.querySelector('.mcp-status');
    expect(status.dataset.state).toBe('stopped');
    expect(status.textContent).toContain(S.status.stopped);
    // the reason belongs to a failure that is showing
    expect(root.querySelector('.mcp-reason').hidden).toBe(true);
  });

  it('says so when the read fails and keeps the cards it had', async () => {
    let ok = true;
    life = new AbortController();
    const root = document.createElement('div');
    document.body.append(root);
    let tick = () => {};
    bundle.panels.mcp.mount({
      pageId: 'world:desktop-pet', panelId: 'mcp', language: 'zh', root, signal: life.signal,
      ui: createConsoleUi({ doc: document, overlayHost: document.body, signal: life.signal, memo: { get: (_, fallback) => fallback, set() {} } }),
      invoke: async () => { if (!ok) throw new Error('面板不可用'); return { services: [svc()] }; },
      interval: (fn) => { tick = fn; return { dispose() {} }; },
      own: (d) => d,
      stream: () => ({ dispose() {}, send() {}, open: false }),
    });
    await vi.waitFor(() => expect(root.querySelectorAll('.mcp-card').length).toBe(1));
    ok = false;
    tick();
    await vi.waitFor(() => expect(root.querySelector('.mcp-readerror').textContent).toContain('面板不可用'));
    expect(root.querySelector('.mcp-card .mcp-name').textContent).toBe('weather');
    ok = true;
    tick();
    await vi.waitFor(() => expect(root.querySelector('.mcp-readerror').textContent).toBe(''));
  });

  it('installs what the add form names, its parameters split on whitespace', async () => {
    const calls = [];
    const services = [];
    const root = await mount(async (method, args) => {
      if (method === 'state') return { services };
      calls.push([method, args]);
      services.push(svc({ id: 'fs', name: 'filesystem', owner: 'user', spec: '@modelcontextprotocol/server-filesystem', tools: [] }));
      return { services };
    });
    await vi.waitFor(() => expect(root.querySelector('.placeholder')).not.toBeNull());
    expect(root.querySelector('.placeholder').textContent).toBe(S.empty);

    [...root.querySelectorAll('button')].find((el) => el.textContent === S.add).click();
    const inputs = [...document.querySelectorAll('.modal input')];
    inputs[0].value = '@modelcontextprotocol/server-filesystem';
    inputs[1].value = '  /tmp/docs   --readonly ';
    [...document.querySelectorAll('.modal button')].find((el) => el.textContent === S.install).click();
    await vi.waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0]).toEqual(['install', [{ spec: '@modelcontextprotocol/server-filesystem', args: ['/tmp/docs', '--readonly'] }]]);
    // the reply is the new state: the card appears and the empty text goes
    await vi.waitFor(() => expect(root.querySelectorAll('.mcp-card').length).toBe(1));
    expect(root.querySelector('.placeholder')).toBeNull();
  });

  it('draws the state the World really returns: the World name in `name`, error in place of reason', async () => {
    // src/world.ts mcpState(): the tools' `name` is already the World name, the failure is `reason`
    const calls = [];
    const root = await mount(async (method, args) => {
      if (method === 'state' || method === 'call') {
        if (method === 'call') calls.push([method, args]);
        if (method === 'call') return { text: '读完了', failed: false };
      }
      return {
        services: [{
          id: 'fs', owner: 'user', name: 'filesystem', description: 'MCP server for filesystem access',
          enabled: true, status: 'error', reason: 'handshake timed out', spec: 'mcp-fs',
          tools: [{ name: 'mcp_fs_read_file', description: '读一个文件', tags: ['read'] }],
        }],
      };
    });
    await vi.waitFor(() => expect(root.querySelectorAll('.mcp-card').length).toBe(1));
    const card = root.querySelector('.mcp-card');
    expect(card.querySelector('.mcp-status').dataset.state).toBe('error');
    expect(card.querySelector('.mcp-reason').textContent).toBe('handshake timed out');
    expect(card.querySelector('.mcp-reason').hidden).toBe(false);
    expect(card.querySelector('.mcp-spec').textContent).toBe('mcp-fs');
    expect(card.querySelector('.mcp-toolname').textContent).toBe('mcp_fs_read_file');
  });

  it('sends the tool call by the name the service knows, whichever name the state carried', async () => {
    const calls = [];
    const root = await mount(async (method, args) => {
      if (method === 'call') { calls.push(args[0]); return { text: 'ok' }; }
      return {
        services: [{
          id: 'fs', owner: 'user', name: 'filesystem', enabled: true, status: 'ready',
          spec: 'mcp-fs', tools: [{ name: 'mcp_fs_read_file', description: '读一个文件' }],
        }],
      };
    });
    await vi.waitFor(() => expect(root.querySelectorAll('.mcp-card').length).toBe(1));
    [...root.querySelectorAll('button')].find((el) => el.textContent === S.tools).click();
    root.querySelector('.mcp-call').click();
    [...document.querySelectorAll('.modal button')].find((el) => el.textContent === S.run).click();
    await vi.waitFor(() => expect(calls.length).toBe(1));
    // `mcp_fs_` is the World's prefix; the registry calls the tool by its server name
    expect(calls[0]).toEqual({ id: 'fs', tool: 'read_file', args: {} });
  });

  it('keeps a half-typed secret across a poll and sends it with setSecret', async () => {
    const calls = [];
    let tick = () => {};
    const root = document.createElement('div');
    document.body.append(root);
    life = new AbortController();
    const services = [svc({ secrets: ['WEATHER_KEY'] })];
    bundle.panels.mcp.mount({
      pageId: 'world:desktop-pet', panelId: 'mcp', language: 'zh', root, signal: life.signal,
      ui: createConsoleUi({ doc: document, overlayHost: document.body, signal: life.signal, memo: { get: (_, fallback) => fallback, set() {} } }),
      invoke: async (method, args) => {
        calls.push([method, args]);
        if (method === 'state') return { services };
        services[0] = { ...services[0], secrets: [] };
        return { services };
      },
      interval: (fn) => { tick = fn; return { dispose() {} }; },
      own: (d) => d,
      stream: () => ({ dispose() {}, send() {}, open: false }),
    });
    await vi.waitFor(() => expect(root.querySelector('.mcp-secret')).not.toBeNull());
    const input = root.querySelector('.mcp-secret input');
    input.value = '前半';
    tick();
    await vi.waitFor(() => expect(root.querySelectorAll('.mcp-secret').length).toBe(1));
    // the same box, with what was typed: a poll does not wipe a secret being entered
    expect(root.querySelector('.mcp-secret input')).toBe(input);
    expect(input.value).toBe('前半');
    input.value = 'sk-1';
    root.querySelector('.mcp-secret .mcp-secret-save').click();
    await vi.waitFor(() => expect(calls.at(-1)).toEqual(['setSecret', [{ id: 'weather', name: 'WEATHER_KEY', value: 'sk-1' }]]));
    await vi.waitFor(() => expect(root.querySelector('.mcp-secret')).toBeNull());
  });
});
