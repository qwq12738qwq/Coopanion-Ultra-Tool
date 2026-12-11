import type { en } from './strings.ts';

export const cooText: Partial<typeof en> = {
  description: (names: readonly string[]) => `一個模組連接 ${names.join('、')}；依 API 位址判斷是哪一家、走哪種協定。思考可調整四段。`,
  tiers: { off: '不思考', low: '思考 · 快', high: '思考 · 標準', max: '思考 · 最深' },
  protocol: '協定',
  protocolHint: '留空時，列出的服務使用它自己的協定，其他位址使用 responses。responses：POST <位址>/responses；chat：POST <位址>/chat/completions；anthropic：Messages API，位址填寫 /v1 之前的部分；gemini：Gemini API，位址填寫 /models 之前的部分。',
  badProtocol: (protocols: string) => `協定只能是 ${protocols}`,
  pastReasoning: '過往推理',
  pastReasoningHint: '留空時跟隨 Core 的 keepPastThinking。off：不回傳過往推理；keep：全部回傳；enhanced：只回傳目前回合的推理，回合內再只留最近約兩個視窗的步數。只對 chat 協定生效。',
  badPastReasoning: (modes: string) => `過往推理只能是 ${modes}`,
  turnWindow: '推理視窗',
  turnWindowHint: 'enhanced 在回合內保留的步數視窗，預設 8。步數是估算：一條帶工具呼叫的模型回應算一步，工具回執不單獨計數。',
  parallelToolCalls: '並行工具呼叫',
  parallelToolCallsHint: '開啟後請求帶上 parallel_tool_calls，模型可在一次回應裡給出多個互不相依的工具呼叫；服務不支援這個欄位時忽略它。',
  retryAttempts: '重試次數',
  retryAttemptsHint: '留空或填 0 只傳一次。傳輸中斷、429 與 5xx 時按此次數在供應商層重試(退避 1 秒、4 秒、10 秒,之後重複 10 秒);之後整輪請求仍可由應用再退避重試。',
  badParallelToolCalls: 'parallelToolCalls 只能是 true 或 false。',
  httpRemote: "遠端位址只能用 https:http 不加密，API Key 和對話會以明文傳輸。本機和區域網路的位址可以用 http。",
  chatgpt: {
    panel: 'ChatGPT 帳號',
    description: '以 ChatGPT 帳號登入，請求計入該帳號的 ChatGPT 方案用量。',
    signedOut: '未登入 ChatGPT',
    returnToApp: '登入結果會在應用程式裡顯示，可以關閉這個頁面。',
    reasons: { access_denied: '沒有同意授權', plan_not_granted: '這個帳號沒有授權使用 ChatGPT 方案', invalid_token_response: '服務已回應，但回應格式不相容', unsupported_country_region_territory: '所在地區不受該服務支援；支援的地區見 https://developers.openai.com/api/docs/supported-countries', timeout: '瀏覽器裡的登入逾時了' },
  },
};
