// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { chatgptEntry } from 'cortico-provider-coo/src/vendors.ts';
import { createConsoleUi } from '../console/base/ui/index.ts';
import { createConnectionButton } from '../console/advanced/features/live/status.ts';

afterEach(() => document.body.replaceChildren());

it('opens the current connection while the page is up and stops listening once it goes', () => {
  const life = new AbortController();
  const ui = createConsoleUi({ doc: document, overlayHost: document.body, signal: life.signal, memo: { get: (_, f) => f, set() {} } });
  const opened = [];
  const button = createConnectionButton(ui, (name) => opened.push(name));
  document.body.append(button.el);
  expect(button.el.className).toBe('live-connection');
  button.render({ modelConnection: { name: 'main', model: 'm', module: 'x', moduleTitle: 'X', baseUrl: 'https://example.test' } });
  button.el.click();
  expect(opened).toEqual(['main']);
  life.abort();
  button.el.click();
  expect(opened).toEqual(['main']);
});

it('shows the automatic-selection current provider while it takes over, and the manual endpoint otherwise', () => {
  const life = new AbortController();
  const ui = createConsoleUi({ doc: document, overlayHost: document.body, signal: life.signal, memo: { get: (_, f) => f, set() {} } });
  const opened = [];
  const button = createConnectionButton(ui, (name) => opened.push(name));
  document.body.append(button.el);
  const value = () => button.el.querySelector('.live-connection-value').textContent;

  button.render({
    modelConnection: { name: 'manual-a', model: 'model-a', module: 'coo', moduleTitle: 'Manual A', baseUrl: 'https://a.invalid', ready: true },
    autoSelect: { enabled: true, takeover: true, source: 'autoSelect', mode: 'normal', probeMs: 3600000, current: 'auto-b', currentModel: 'model-b', currentModule: 'coo', currentModuleTitle: 'Auto B', currentBaseUrl: 'https://b.invalid' },
  });
  expect(value()).toBe('auto-b · model-b');
  expect(button.el.title).toBe('Auto B (coo)\nhttps://b.invalid');
  button.el.click();
  expect(opened).toEqual(['auto-b']);

  // 模型缺失回 '-'
  button.render({ autoSelect: { enabled: true, takeover: true, source: 'autoSelect', mode: 'normal', probeMs: 1, current: 'auto-b' } });
  expect(value()).toBe('auto-b · -');

  // 未接管:逐字保持原行为
  button.render({ modelConnection: { name: 'manual-a', model: 'model-a', module: 'coo', moduleTitle: 'Manual A', baseUrl: 'https://a.invalid', ready: true }, autoSelect: { enabled: false, takeover: false, source: 'manual', mode: 'normal', probeMs: 1, current: null } });
  expect(value()).toBe('manual-a · model-a');
  expect(button.el.title).toBe('Manual A (coo)\nhttps://a.invalid');
  life.abort();
});
it('names a ChatGPT plan without the address that marks it; any other connection shows its module and address', () => {
  const life = new AbortController();
  const ui = createConsoleUi({ doc: document, overlayHost: document.body, signal: life.signal, memo: { get: (_, f) => f, set() {} } });
  const button = createConnectionButton(ui, () => {});
  const { kind, baseUrl } = chatgptEntry();
  button.render({ modelConnection: { name: 'main', model: 'm', module: kind, moduleTitle: 'X', baseUrl } });
  expect(button.el.title).toBe('ChatGPT');
  button.render({ modelConnection: { name: 'main', model: 'm', module: kind, moduleTitle: 'X', baseUrl: 'https://example.test' } });
  expect(button.el.title).toBe(`X (${kind})\nhttps://example.test`);
  life.abort();
});
