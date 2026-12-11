import type { en } from './strings.ts';

export const cooText: Partial<typeof en> = {
  description: (names: readonly string[]) => `Ein Modul für ${names.join(', ')}; die Basis-URL bestimmt, welcher Dienst es ist und welches Protokoll er nutzt. Denken hat vier Stufen.`,
  tiers: { off: 'Kein Denken', low: 'Denken · schnell', high: 'Denken · Standard', max: 'Denken · maximal' },
  protocol: 'Protokoll',
  protocolHint: 'Nicht gesetzt: Ein aufgeführter Dienst nutzt sein eigenes Protokoll, jede andere URL nutzt responses. responses: POST <URL>/responses; chat: POST <URL>/chat/completions; anthropic: die Messages API, mit der URL vor /v1; gemini: die Gemini API, mit der URL vor /models.',
  badProtocol: (protocols: string) => `Das Protokoll muss eines von ${protocols} sein`,
  pastReasoning: 'Früheres Denken',
  pastReasoningHint: 'Nicht gesetzt: folgt keepPastThinking von Core. off: kein früheres Denken wird gesendet; keep: alles; enhanced: nur der aktuelle Turn, und darin nur die letzten zwei Fenster von Schritten. Nur für das chat-Protokoll.',
  badPastReasoning: (modes: string) => `Früheres Denken muss eines von ${modes} sein`,
  turnWindow: 'Denkfenster',
  turnWindowHint: 'Schritte, die enhanced in einem Turn behält; standardmäßig 8. Schritte sind geschätzt: eine Modellantwort mit Tool-Aufrufen zählt als ein Schritt, Tool-Ergebnisse zählen nicht.',
  parallelToolCalls: 'Parallele Werkzeugaufrufe',
  parallelToolCallsHint: 'Sendet parallel_tool_calls, damit das Modell mehrere unabhängige Werkzeugaufrufe in einer Antwort geben kann; ein Dienst ohne Unterstützung ignoriert das Feld.',
  retryAttempts: 'Wiederholungen',
  retryAttemptsHint: 'Leer oder 0 sendet einmal. Bei Abbruch, 429 oder 5xx wird auf Anbieterebene bis zu dieser Anzahl wiederholt (Wartezeit 1 s, 4 s, danach 10 s wiederholt); danach kann die App die ganze Runde erneut senden.',
  badParallelToolCalls: 'parallelToolCalls ist entweder true oder false.',
  httpRemote: "Eine entfernte Adresse muss https verwenden: http ist unverschlüsselt, API Key und Unterhaltung gingen im Klartext übers Netz. Adressen auf diesem Computer oder im lokalen Netz dürfen http verwenden.",
  chatgpt: {
    panel: 'ChatGPT-Konto',
    description: 'Anmeldung mit einem ChatGPT-Konto; Anfragen zählen zum ChatGPT-Tarif dieses Kontos.',
    signedOut: 'Nicht bei ChatGPT angemeldet',
    returnToApp: 'Das Ergebnis der Anmeldung steht in der App. Dieser Tab kann geschlossen werden.',
    reasons: { access_denied: 'der Zugriff wurde nicht erlaubt', plan_not_granted: 'das Konto hat die Nutzung seines ChatGPT-Tarifs nicht erlaubt', invalid_token_response: 'der Dienst hat geantwortet, aber das Antwortformat ist nicht kompatibel', unsupported_country_region_territory: 'deine Region wird von diesem Dienst nicht unterstützt; unterstützte Regionen: https://developers.openai.com/api/docs/supported-countries', timeout: 'die Anmeldung im Browser ist abgelaufen' },
  },
};
