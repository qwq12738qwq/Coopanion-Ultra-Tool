import type { en } from './strings.ts';

export const cooText: Partial<typeof en> = {
  description: (names: readonly string[]) => `Un solo módulo para ${names.join(', ')}; la URL base indica qué servicio es y qué protocolo usa. El razonamiento tiene cuatro niveles.`,
  tiers: { off: 'Sin razonamiento', low: 'Razonamiento · rápido', high: 'Razonamiento · estándar', max: 'Razonamiento · máximo' },
  protocol: 'Protocolo',
  protocolHint: 'Sin definir: un servicio de la lista usa su propio protocolo y cualquier otra URL usa responses. responses: POST <URL>/responses; chat: POST <URL>/chat/completions; anthropic: la Messages API, con la URL anterior a /v1; gemini: la Gemini API, con la URL anterior a /models.',
  badProtocol: (protocols: string) => `El protocolo debe ser uno de ${protocols}`,
  pastReasoning: 'Razonamiento anterior',
  pastReasoningHint: 'Sin definir: sigue keepPastThinking de Core. off: no se reenvía razonamiento anterior; keep: todo; enhanced: solo el turno actual y, dentro de él, solo las dos últimas ventanas de pasos. Solo con el protocolo chat.',
  badPastReasoning: (modes: string) => `El razonamiento anterior debe ser uno de ${modes}`,
  turnWindow: 'Ventana de razonamiento',
  turnWindowHint: 'Pasos de razonamiento que enhanced conserva dentro de un turno; 8 por defecto. Los pasos son aproximados: una respuesta del modelo con llamadas a herramientas cuenta como un paso y los resultados de herramientas no cuentan.',
  parallelToolCalls: 'Llamadas de herramientas en paralelo',
  parallelToolCallsHint: 'Envía parallel_tool_calls para que el modelo dé varias llamadas de herramientas independientes en una misma respuesta; el servicio que no lo admite ignora el campo.',
  retryAttempts: 'Intentos',
  retryAttemptsHint: 'Vacío o 0 envía una sola vez. Ante corte, 429 o 5xx se reintenta en la capa del proveedor hasta este número (espera de 1 s, 4 s y luego 10 s repetido); después la app puede reintentar la ronda completa.',
  badParallelToolCalls: 'parallelToolCalls es true o false.',
  httpRemote: "Una dirección remota debe usar https: http no está cifrado, así que la API Key y la conversación viajarían en texto plano. Las direcciones de esta computadora o de la red local pueden usar http.",
  chatgpt: {
    panel: 'Cuenta de ChatGPT',
    description: 'Inicia sesión con una cuenta de ChatGPT; las solicitudes cuentan para el plan de ChatGPT de esa cuenta.',
    signedOut: 'Sin sesión en ChatGPT',
    returnToApp: 'La app muestra el resultado del inicio de sesión. Puedes cerrar esta pestaña.',
    reasons: { access_denied: 'no se concedió el acceso', plan_not_granted: 'la cuenta no permitió usar su plan de ChatGPT', invalid_token_response: 'el servicio respondió, pero el formato de la respuesta no es compatible', unsupported_country_region_territory: 'tu región no es compatible con este servicio; regiones admitidas: https://developers.openai.com/api/docs/supported-countries', timeout: 'el inicio de sesión en el navegador expiró' },
  },
};
