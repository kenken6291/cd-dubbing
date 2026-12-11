/**
 * ============================================================
 *  CDダビング工房 — 設定ファイル (config.js)
 *  ここを書き換えるだけで本番/モックを切り替えられます。
 * ============================================================
 */
window.APP_CONFIG = {
  APP_NAME: 'CDダビング工房',
  APP_VERSION: 'v1.0.0',

  // ▼ GASのWebアプリURL（https://script.google.com/macros/s/xxxx/exec）
  //   空文字のままだと「モック動作モード」（ブラウザ内のみで動作）になります。
  GAS_WEB_APP_URL: 'https://script.google.com/macros/s/AKfycbxd9mMHlW0UBtRhC_jhjwpfA1-JcBir3stTx3qj737GqMKppCm1ylkuIGouzwrFKtL7pQ/exec',

  // ▼ AI呼び出し経路
  //   'auto'   : GAS URLがあり、GAS側にキー設定があればGAS経由、無ければブラウザ直接
  //   'gas'    : 必ずGAS経由（APIキーをブラウザに置かない・公開運用推奨）
  //   'direct' : 必ずブラウザから直接（設定モーダル/ローカルストレージのキーを使用）
  GEMINI_ROUTE: 'auto',

  // ▼ ブラウザ直接呼び出し用のAPIキー（公開リポジトリには書かないこと！）
  //   通常は空のまま、画面右上の⚙️設定から入力してください（ローカルストレージ保存）。
  GEMINI_API_KEY_1: '',
  GEMINI_API_KEY_2: '',
  GEMINI_API_KEY_3: '',

  // ▼ モード → 実際のモデルID
  //   ※ モデル名は提供状況に応じて変更してください。
  //     指定モデルが見つからない(404)場合は FALLBACK_MODEL で自動再試行します。
  MODELS: {
    auto:     { label: '自動モード（ユーザーのニーズに適応）', model: 'gemini-4-hydrogen', autoSelect: true },
    hydrogen: { label: '日々の暮らしをサポート（Gemini 4 Hydrogen）', model: 'gemini-4-hydrogen' },
    neon:     { label: '詳細な分析（New）（Gemini 4 Neon）', model: 'gemini-4-neon' },
    carbon:   { label: 'コードと複雑な作業（Gemini 4 Carbon）', model: 'gemini-4-carbon' }
  },
  FALLBACK_MODEL: 'gemini-3.8-flash',

  // ▼ 思考レベル（thinkingConfig.thinkingLevel に反映）
  THINKING_LEVELS: {
    low:    { label: '低（高速）', value: 'low' },
    medium: { label: '中（バランス）', value: 'medium' },
    high:   { label: '高（深い思考）', value: 'high' }
  },

  // ▼ Gemini TTS
  TTS_MODEL: 'gemini-3.8-flash-tts',
  TTS_FALLBACK_MODEL: 'gemini-3.8-flash-lite-tts',
  TTS_VOICES: ['Kore', 'Aoede', 'Puck', 'Charon', 'Leda', 'Orus', 'Zephyr'],
  TTS_DEFAULT_VOICE: 'Kore',

  // ▼ 音声入力：無音がこの秒数続いたら自動で区切り（停止ボタンでも終了可）
  SPEECH_SILENCE_SECONDS: 8,

  // ▼ トップに表示するオープニング映像（Google Earth Studio書き出し動画）
  //   Driveの共有リンク / YouTube / mp4直リンク いずれも可。空なら非表示。
  OPENING_VIDEO_URL: '',

  // ▼ アップロード上限（MB）— GASの受信上限を考慮し 25MB 程度を推奨
  MAX_UPLOAD_MB: 25
};
