import type { en } from './strings.ts';

export const cooText: Partial<typeof en> = {
  description: (names: readonly string[]) => `Один модуль для ${names.join(', ')}; по базовому URL определяется, какой это сервис и какой протокол он использует. У рассуждения четыре уровня.`,
  tiers: { off: 'Без рассуждения', low: 'Рассуждение · быстро', high: 'Рассуждение · стандартно', max: 'Рассуждение · максимально' },
  protocol: 'Протокол',
  protocolHint: 'Если не задано, сервис из списка использует свой протокол, а любой другой URL использует responses. responses: POST <URL>/responses; chat: POST <URL>/chat/completions; anthropic: Messages API, URL до /v1; gemini: Gemini API, URL до /models.',
  badProtocol: (protocols: string) => `Протокол должен быть одним из: ${protocols}`,
  pastReasoning: 'Прошлые рассуждения',
  pastReasoningHint: 'Если не задано, используется keepPastThinking из Core. off: прошлые рассуждения не отправляются; keep: отправляются все; enhanced: только текущий ход, и внутри него только последние примерно два окна шагов. Только для протокола chat.',
  badPastReasoning: (modes: string) => `Прошлые рассуждения должны быть одним из: ${modes}`,
  turnWindow: 'Окно рассуждений',
  turnWindowHint: 'Сколько шагов рассуждений enhanced сохраняет внутри хода; по умолчанию 8. Шаги приблизительны: один ответ модели с вызовами инструментов считается одним шагом, результаты инструментов не считаются.',
  parallelToolCalls: 'Параллельные вызовы инструментов',
  parallelToolCallsHint: 'Отправляет parallel_tool_calls, чтобы модель могла вернуть несколько независимых вызовов инструментов в одном ответе; сервис без поддержки игнорирует это поле.',
  retryAttempts: 'Число повторов',
  retryAttemptsHint: 'Пусто или 0 — одна отправка. При обрыве, 429 или 5xx — повтор на уровне поставщика до этого числа (пауза от 1 с с удвоением, потолок 60 с); затем приложение может повторить весь раунд.',
  badParallelToolCalls: 'parallelToolCalls — только true или false.',
  httpRemote: "Удалённый адрес должен использовать https: http не шифруется, и API Key вместе с разговором пойдут открытым текстом. Адреса этого компьютера и локальной сети могут использовать http.",
  chatgpt: {
    panel: 'Аккаунт ChatGPT',
    description: 'Вход через аккаунт ChatGPT; запросы учитываются в тарифе ChatGPT этого аккаунта.',
    signedOut: 'Вход в ChatGPT не выполнен',
    returnToApp: 'Результат входа показан в приложении. Эту вкладку можно закрыть.',
    reasons: { access_denied: 'доступ не предоставлен', plan_not_granted: 'аккаунт не разрешил использовать тариф ChatGPT', invalid_token_response: 'сервис ответил, но формат ответа несовместим', unsupported_country_region_territory: 'ваш регион не поддерживается этим сервисом; поддерживаемые регионы: https://developers.openai.com/api/docs/supported-countries', timeout: 'время входа в браузере истекло' },
  },
};
