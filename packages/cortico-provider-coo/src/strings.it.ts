import type { en } from './strings.ts';

export const cooText: Partial<typeof en> = {
  description: (names: readonly string[]) => `Un solo modulo per ${names.join(', ')}; l'URL di base indica quale servizio è e quale protocollo usa. Il ragionamento ha quattro livelli.`,
  tiers: { off: 'Senza ragionamento', low: 'Ragionamento · veloce', high: 'Ragionamento · standard', max: 'Ragionamento · massimo' },
  protocol: 'Protocollo',
  protocolHint: "Non impostato: un servizio elencato usa il proprio protocollo, ogni altro URL usa responses. responses: POST <URL>/responses; chat: POST <URL>/chat/completions; anthropic: la Messages API, con l'URL prima di /v1; gemini: la Gemini API, con l'URL prima di /models.",
  badProtocol: (protocols: string) => `Il protocollo deve essere uno tra ${protocols}`,
  pastReasoning: 'Ragionamento passato',
  pastReasoningHint: "Non impostato: segue keepPastThinking di Core. off: nessun ragionamento passato viene reinviato; keep: tutto; enhanced: solo il turno corrente e, al suo interno, solo le ultime due finestre di passi. Solo con il protocollo chat.",
  badPastReasoning: (modes: string) => `Il ragionamento passato deve essere uno tra ${modes}`,
  turnWindow: 'Finestra di ragionamento',
  turnWindowHint: 'Passi di ragionamento che enhanced conserva in un turno; 8 per impostazione predefinita. I passi sono approssimativi: una risposta del modello con chiamate agli strumenti conta come un passo, i risultati degli strumenti non contano.',
  parallelToolCalls: 'Chiamate agli strumenti in parallelo',
  parallelToolCallsHint: 'Invia parallel_tool_calls perché il modello proponga più chiamate indipendenti nella stessa risposta; il servizio che non lo supporta ignora il campo.',
  retryAttempts: 'Tentativi',
  retryAttemptsHint: 'Vuoto o 0 invia una sola volta. In caso di interruzione, 429 o 5xx si ritenta a questo livello fino a questo numero (attesa di 1 s, 4 s, poi 10 s ripetuto); poi l\'app può riprovare l\'intero turno.',
  badParallelToolCalls: 'parallelToolCalls vale true o false.',
  httpRemote: "Un indirizzo remoto deve usare https: http non è cifrato, quindi l'API Key e la conversazione viaggerebbero in chiaro. Gli indirizzi di questo computer o della rete locale possono usare http.",
  chatgpt: {
    panel: 'Account ChatGPT',
    description: "Accesso con un account ChatGPT; le richieste rientrano nel piano ChatGPT di quell'account.",
    signedOut: 'Accesso a ChatGPT non effettuato',
    returnToApp: "L'app mostra l'esito dell'accesso. Puoi chiudere questa scheda.",
    reasons: { access_denied: "l'accesso non è stato concesso", plan_not_granted: "l'account non ha consentito l'uso del piano ChatGPT", invalid_token_response: 'il servizio ha risposto, ma il formato della risposta non è compatibile', unsupported_country_region_territory: 'la tua regione non è supportata da questo servizio; regioni supportate: https://developers.openai.com/api/docs/supported-countries', timeout: "l'accesso nel browser è scaduto" },
  },
};
