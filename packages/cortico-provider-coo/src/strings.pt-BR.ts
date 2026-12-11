import type { en } from './strings.ts';

export const cooText: Partial<typeof en> = {
  description: (names: readonly string[]) => `Um único módulo para ${names.join(', ')}; a URL base indica qual serviço é e qual protocolo ele usa. O raciocínio tem quatro níveis.`,
  tiers: { off: 'Sem raciocínio', low: 'Raciocínio · rápido', high: 'Raciocínio · padrão', max: 'Raciocínio · máximo' },
  protocol: 'Protocolo',
  protocolHint: 'Sem definir: um serviço da lista usa o próprio protocolo e qualquer outra URL usa responses. responses: POST <URL>/responses; chat: POST <URL>/chat/completions; anthropic: a Messages API, com a URL antes de /v1; gemini: a Gemini API, com a URL antes de /models.',
  badProtocol: (protocols: string) => `O protocolo deve ser um de ${protocols}`,
  pastReasoning: 'Raciocínio anterior',
  pastReasoningHint: 'Sem definir: segue o keepPastThinking do Core. off: nenhum raciocínio anterior é reenviado; keep: todos; enhanced: apenas o turno atual e, dentro dele, apenas as duas últimas janelas de passos. Somente no protocolo chat.',
  badPastReasoning: (modes: string) => `O raciocínio anterior deve ser um de ${modes}`,
  turnWindow: 'Janela de raciocínio',
  turnWindowHint: 'Passos de raciocínio que o enhanced mantém dentro de um turno; 8 por padrão. Os passos são aproximados: uma resposta do modelo com chamadas de ferramenta conta como um passo e os resultados de ferramenta não contam.',
  parallelToolCalls: 'Chamadas de ferramenta em paralelo',
  parallelToolCallsHint: 'Envia parallel_tool_calls para o modelo dar várias chamadas de ferramenta independentes numa mesma resposta; o serviço que não aceita ignora o campo.',
  retryAttempts: 'Tentativas',
  retryAttemptsHint: 'Vazio ou 0 envia uma vez. Em queda, 429 ou 5xx, tenta de novo nesta camada até este número (espera de 1 s, 4 s e depois 10 s repetido); depois o app pode repetir a rodada inteira.',
  badParallelToolCalls: 'parallelToolCalls é true ou false.',
  httpRemote: "Um endereço remoto precisa usar https: http não é criptografado, então a API Key e a conversa trafegariam em texto puro. Endereços deste computador ou da rede local podem usar http.",
  chatgpt: {
    panel: 'Conta do ChatGPT',
    description: 'Entra com uma conta do ChatGPT; as solicitações contam no plano do ChatGPT dessa conta.',
    signedOut: 'Sem login no ChatGPT',
    returnToApp: 'O app mostra o resultado do login. Você pode fechar esta aba.',
    reasons: { access_denied: 'o acesso não foi concedido', plan_not_granted: 'a conta não permitiu usar o plano do ChatGPT', invalid_token_response: 'o serviço respondeu, mas o formato da resposta é incompatível', unsupported_country_region_territory: 'sua região não é atendida por este serviço; regiões atendidas: https://developers.openai.com/api/docs/supported-countries', timeout: 'o login no navegador expirou' },
  },
};
