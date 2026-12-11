import type { en } from './strings.ts';

export const cooText: Partial<typeof en> = {
  description: (names: readonly string[]) => `1 つのモジュールで ${names.join('、')} に対応します。ベース URL からどのサービスか、どのプロトコルを使うかを判断します。思考は 4 段階で調整できます。`,
  tiers: { off: '思考なし', low: '思考 · 速い', high: '思考 · 標準', max: '思考 · 最も深い' },
  protocol: 'プロトコル',
  protocolHint: '未設定のとき、一覧にあるサービスはそれぞれのプロトコルを、それ以外の URL は responses を使います。responses：POST <URL>/responses、chat：POST <URL>/chat/completions、anthropic：Messages API（URL は /v1 より前の部分）、gemini：Gemini API（URL は /models より前の部分）。',
  badProtocol: (protocols: string) => `プロトコルは ${protocols} のいずれかにしてください`,
  pastReasoning: '過去の推論',
  pastReasoningHint: '未設定のときは Core の keepPastThinking に従います。off：過去の推論を送りません。keep：すべて送ります。enhanced：現在のターンの推論だけを送り、ターン内でも直近およそ 2 ウィンドウ分のステップだけを残します。chat プロトコルのみ有効です。',
  badPastReasoning: (modes: string) => `過去の推論は ${modes} のいずれかにしてください`,
  turnWindow: '推論ウィンドウ',
  turnWindowHint: 'enhanced がターン内で残すステップ数です。既定は 8。ステップは概算で、ツール呼び出しを含むモデル応答 1 回を 1 ステップとし、ツール結果は数えません。',
  parallelToolCalls: '並列ツール呼び出し',
  parallelToolCallsHint: '有効にすると parallel_tool_calls を送り、モデルは 1 回の応答で独立した複数のツール呼び出しを返せます。未対応のサービスはこの項目を無視します。',
  retryAttempts: '再試行回数',
  retryAttemptsHint: '空欄または 0 では 1 回だけ送信します。接続切断・429・5xx のとき、この回数だけプロバイダ層で再試行します(待機は 1 秒、4 秒、その後 10 秒を繰り返し)。その後もアプリ側でラウンド全体を再試行します。',
  badParallelToolCalls: 'parallelToolCalls は true か false のみです。',
  httpRemote: "リモートのアドレスは https のみ使えます。http は暗号化されず、API Key と会話が平文で送られます。このコンピューターやローカルネットワークのアドレスは http でもかまいません。",
  chatgpt: {
    panel: 'ChatGPT アカウント',
    description: 'ChatGPT アカウントでサインインし、リクエストはそのアカウントの ChatGPT プランの利用量に含まれます。',
    signedOut: 'ChatGPT にサインインしていません',
    returnToApp: 'サインインの結果はアプリに表示されます。このタブは閉じてかまいません。',
    reasons: { access_denied: 'アクセスが許可されませんでした', plan_not_granted: 'このアカウントで ChatGPT プランの利用が許可されませんでした', invalid_token_response: 'サービスは応答しましたが、応答の形式に互換性がありません', unsupported_country_region_territory: 'お住まいの地域はこのサービスに対応していません。対応地域：https://developers.openai.com/api/docs/supported-countries', timeout: 'ブラウザでのサインインがタイムアウトしました' },
  },
};
