/**
 * Config.gs
 * 設定まわり。Node.js版の config.mjs（数値・フラグ）と .env（秘密情報）に相当する。
 *
 *  - SHEET            : シート名の一覧（シート名を変えたいときはここだけ）
 *  - SETTING_DEFS     : 「設定」シートの項目定義（キー・既定値・型・説明）。
 *                       新しい設定項目を足す = ここに1行足す → migrateSheets() が不足行だけ「設定」シートに追加する
 *                       （購入者が入力済みの値は絶対に上書きしない）
 *  - getSetting_(key) : 「設定」シートの値を型どおりに取得（空・不正なら既定値）
 *  - getSecret_(key)  : スクリプトプロパティ（APIキー・トークン）を取得
 *  - INTERNAL         : 通常は変更しない内部定数（API の URL・待機時間・トークン上限など）
 *
 * ルール: トップレベルは「リテラルだけ」。他ファイルの変数・関数をここで呼ばない（読み込み順に依存しないため）。
 */

// =====================================================================
// 1. シート名
// =====================================================================
var SHEET = {
  guide: 'はじめに',
  status: '現在の状況',
  settings: '設定',
  generated: '生成設定',
  themes: 'テーマ管理',
  examples: '例文',
  history: '投稿履歴',
  logs: 'ログ',
  profileSamples: 'プロフィール例',
  changes: '更新履歴',
};

// =====================================================================
// 2. 秘密情報（スクリプトプロパティに保存。シートには書かない）
// =====================================================================
var SECRET_DEFS = [
  { key: 'ANTHROPIC_API_KEY', label: 'Claude APIキー', required: true, hint: 'sk-ant- で始まるキー' },
  { key: 'ACCESS_TOKEN', label: 'Threads アクセストークン', required: true, hint: '長期トークン（約60日有効。自動更新あり）' },
  { key: 'RAKUTEN_APP_ID', label: '楽天 アプリケーションID', required: false, rakuten: true, hint: '楽天ウェブサービスのアプリID（商品あり投稿を使うときだけ必要）' },
  { key: 'RAKUTEN_ACCESS_KEY', label: '楽天 アクセスキー', required: false, rakuten: true, hint: '楽天ウェブサービスのアクセスキー（商品あり投稿を使うときだけ必要）' },
  { key: 'RAKUTEN_AFFILIATE_ID', label: '楽天 アフィリエイトID', required: false, rakuten: true, hint: '楽天アフィリエイトのID（商品あり投稿を使うときだけ必要）' },
  { key: 'RAKUTEN_REFERER', label: '楽天 許可ドメイン（Referer）', required: false, rakuten: true, hint: '楽天アプリ登録時に許可したURL（例: https://example.com/）（商品あり投稿を使うときだけ必要）' },
];
// 楽天のキー（商品あり投稿だけで使う。未設定でも、共感・問いかけ投稿は動く）
var RAKUTEN_KEYS = ['RAKUTEN_APP_ID', 'RAKUTEN_ACCESS_KEY', 'RAKUTEN_AFFILIATE_ID', 'RAKUTEN_REFERER'];
// 任意のスクリプトプロパティ: RAKUTEN_BOOKS_ENDPOINT / RAKUTEN_ICHIBA_ENDPOINT / RAKUTEN_TRAVEL_ENDPOINT（楽天APIのURLが変わったときの上書き用）

// =====================================================================
// 3. 内部定数（通常は変更しない。変えるときは開発者が Config.gs を差し替える）
// =====================================================================
var INTERNAL = {
  THREADS_BASE: 'https://graph.threads.net/v1.0',
  THREADS_REFRESH_URL: 'https://graph.threads.net/refresh_access_token',
  ANTHROPIC_ENDPOINT: 'https://api.anthropic.com/v1/messages',
  ANTHROPIC_VERSION: '2023-06-01',
  BOOKS_ENDPOINT: 'https://openapi.rakuten.co.jp/services/api/BooksTotal/Search/20170404',
  ICHIBA_ENDPOINT: 'https://openapi.rakuten.co.jp/ichibams/api/IchibaItem/Search/20220601',
  TRAVEL_ENDPOINT: 'https://openapi.rakuten.co.jp/engine/api/Travel/KeywordHotelSearch/20260731',

  TEXT_WAIT_MS: 2000, // コンテナ作成後の待機
  STATUS_RETRIES: 6, // コンテナ状態の確認回数
  STATUS_INTERVAL_MS: 3000,

  CLAUDE_MAX_TOKENS_PRODUCT: 800,
  CLAUDE_MAX_TOKENS_EMPATHY: 600,
  CLAUDE_MAX_TOKENS_QUESTION: 600,
  CLAUDE_MAX_TOKENS_RELEVANCE: 300,
  CLAUDE_MAX_TOKENS_SETTINGS_PERSONA: 3000, // 設定生成（ペルソナ＋例文）
  CLAUDE_MAX_TOKENS_SETTINGS_THEMES: 3500, // 設定生成（テーマ）
  CLAUDE_MAX_TOKENS_APPEND: 1500,
  SETTINGS_MAX_ATTEMPTS: 3, // 設定生成の最大試行回数（最初の1回＋やり直し2回）
  APPEND_MAX_ATTEMPTS: 2,
  EXAMPLES_PER_KIND: 2, // （互換用。生成数は「例文」シートのパターン設定の数で決まる）
  MAX_EXAMPLES_IN_PROMPT: 4, // プロンプトに載せる例文の最大数（種別ごと。手入力の例文が多くてもここまで）
  PRODUCT_CAPTION_MAX_CHARS: 600,

  HISTORY_READ_ROWS: 1000, // 履歴シートは末尾からこの行数だけ読む（シートが肥大化しても遅くならない）
  LOG_MAX_ROWS: 1000, // ログシートの保持行数
  RUN_TIME_BUDGET_MS: 330000, // 実行時間の上限（GASは6分=360秒。余裕を見て5分30秒で打ち切る）
  FETCH_RETRY_STATUS: [429, 500, 502, 503, 504, 529],
};

// =====================================================================
// 4. 「設定」シートの項目定義
//    section: 'basic'=基本（最初に見る） / 'advanced'=詳細（通常は触らない）
//    type   : bool / int / float / string / list（カンマ区切り） / text（長文）
//    min/max: int・float の許容範囲（範囲外は既定値に戻して警告）
//    options: 選択肢（プルダウンになる）
// =====================================================================
// 「設定」シートに表示する項目（購入者が触る想定のもの）。ここに無い項目はシートに出さず、既定値で動く
//   （過去に値を変えた行は、動作が変わらないようシートに残す）
var SETTING_VISIBLE_KEYS = [
  'PROFILE_TEXT', 'PROFILE_SUPPLEMENT',
  'POST_ENABLED', 'POST_HOURS', 'DAILY_POST_LIMIT', 'WEIGHT_EMPATHY', 'WEIGHT_QUESTION', 'WEIGHT_PRODUCT',
  'PRODUCT_SOURCE', 'ENFORCE_CASUAL_TONE', 'CLAIM_OWN_EXPERIENCE', 'AFFILIATE_DISCLOSURE',
  'TIME_AWARE_POSTING', 'AUTO_APPEND_ENABLED', 'MIN_UNUSED_THEMES_THRESHOLD', 'APPEND_BATCH_COUNT',
  'ERROR_NOTIFY_EMAIL', 'REFRESH_TOKEN_WEEKLY', 'BACKUP_ON_UPDATE', 'CLAUDE_MODEL',
];

function isSettingVisible_(key) {
  return SETTING_VISIBLE_KEYS.indexOf(key) !== -1;
}

var SETTING_DEFS = [
  // ---------------- 基本: プロフィール（AIがこれを読んで設定を作る） ----------------
  {
    key: 'PROFILE_TEXT', section: 'basic', label: 'プロフィール文', type: 'text',
    def: '＼ワンオペ育児＆家事をちょっと楽に／\n0歳児と2歳児ママの「マジで買ってよかった」楽天神アイテム本音レポ💡\n子育ての悩み／時短家事ノウハウ／お得なセール情報\nワンオペ奮闘中ママのリアルな呟き投稿中👇',
    desc: 'Threadsのプロフィール欄そのままでOK。誰に・何を・どんな切り口で発信するか。※サンプル（育児）が入っています。必ず自分のアカウントの内容に書き換えてください（例は「プロフィール例」シート）',
  },
  {
    key: 'PROFILE_SUPPLEMENT', section: 'basic', label: '補足設定', type: 'text',
    def: '- 家族構成：0歳児と2歳児の2児ママ。ワンオペが中心\n- API制約：現在は楽天ブックスAPIを利用するため、書籍・絵本・レシピ本・知育系を中心に選定する',
    desc: '箇条書きで、立場・状況／ターゲット／口調／扱いたい商品／避けたい商品・話題／取得元の制約 などを書くと、生成結果が安定します（空でも可）',
  },

  // ---------------- 基本: 運用 ----------------
  { key: 'POST_ENABLED', section: 'basic', label: '自動投稿をオンにする', type: 'bool', def: true, desc: 'FALSE にすると、トリガーが動いても投稿しません（一時停止用。テスト投稿はできます）' },
  { key: 'POST_HOURS', section: 'basic', label: '投稿する時刻', type: 'list', def: '8:00,12:30,18:30', desc: 'カンマ区切り（例: 8:00,12:30,18:30）。変更したらメニュー「自動投稿設定 → 自動投稿開始」を押し直す。Googleの仕様で実際の実行は前後15分ほどずれます' },
  { key: 'DAILY_POST_LIMIT', section: 'basic', label: '1日の投稿上限（回）', type: 'int', def: 3, min: 1, max: 24, desc: '自動投稿が1日にこの回数に達したら、それ以上は投稿しません（トリガーの重複実行対策）。テスト投稿は数えません' },
  { key: 'WEIGHT_EMPATHY', section: 'basic', label: '投稿比率：共感つぶやき', type: 'float', def: 3, min: 0, max: 1000, desc: '共感（リンクなし）の重み。比率は「3:2:1」のように重みの合計に対する割合。0にするとその種類は投稿しません' },
  { key: 'WEIGHT_QUESTION', section: 'basic', label: '投稿比率：問いかけ', type: 'float', def: 2, min: 0, max: 1000, desc: '問いかけ（リンクなし・返信を促す）の重み' },
  { key: 'WEIGHT_PRODUCT', section: 'basic', label: '投稿比率：商品あり', type: 'float', def: 1, min: 0, max: 1000, desc: '商品紹介（親投稿＋アフィリエイトリンクの子投稿）の重み' },
  { key: 'PRODUCT_SOURCE', section: 'basic', label: '商品の取得元', type: 'string', def: 'ichiba', options: ['books', 'ichiba', 'travel'], desc: 'books=楽天ブックス（書籍・雑誌・CD・DVD）／ ichiba=楽天市場（実用品・日用品）／ travel=楽天トラベル（宿泊施設）。ichiba・travel は、楽天APIのスコープが許可されている場合のみ使えます。変更したら「設定を生成」をやり直す' },
  { key: 'ENFORCE_CASUAL_TONE', section: 'basic', label: '砕けた独り言口調にする', type: 'bool', def: true, desc: 'TRUE=友だちに話すような独り言口調 ／ FALSE=丁寧語などプロフィールの口調に従う' },
  { key: 'CLAIM_OWN_EXPERIENCE', section: 'basic', label: '体験談（使った・買ってよかった）を書かせる', type: 'bool', def: false, desc: '実際に使っている商品だけを紹介する運用のときだけ TRUE。FALSE の間は「気になってる」「候補にしてる」など検討ベースで書きます' },
  { key: 'AFFILIATE_DISCLOSURE', section: 'basic', label: 'アフィリエイト表記', type: 'string', def: '※アフィリエイトリンクを含みます', desc: '商品投稿の子投稿の末尾に付ける注記' },
  { key: 'TIME_AWARE_POSTING', section: 'basic', label: '投稿の時間帯に合わせる', type: 'bool', def: true, desc: 'TRUE=朝に寝かしつけ・夜に朝の支度のように、投稿する時間帯に合わない内容を避けます（いまの時間帯をAIに伝える／時間帯が決まっているテーマを合わない時間に選ばない／合わない場面があれば書き直させる）。時間帯は 朝5〜10時・昼11〜15時・夕方16〜18時・夜19〜23時・深夜0〜4時。テーマ側で時間帯を指定したいときは「テーマ管理」の「時間帯」列に入力' },
  { key: 'AUTO_APPEND_ENABLED', section: 'basic', label: 'テーマを自動で追加する', type: 'bool', def: false, desc: 'TRUE にすると、「現在の状況」に「⚠ テーマ追加生成をおすすめします」が出る状態（直近で使っていないテーマが少ない）になったとき、自動投稿のあとにAIがテーマを自動で追加します（そのたびにClaude APIの料金がかかります）。FALSE（初期値）のときは、メニュー「テーマ・例文 → テーマ追加生成」で手動で追加します' },
  { key: 'ERROR_NOTIFY_EMAIL', section: 'basic', label: 'エラー通知メール宛先', type: 'string', def: '', desc: '自動投稿が失敗したときにメールを送る宛先（空欄=送らない。ログシートには必ず記録されます）' },
  { key: 'REFRESH_TOKEN_WEEKLY', section: 'basic', label: 'Threadsトークンを毎週自動更新する', type: 'bool', def: true, desc: '長期トークンは約60日で切れるため、毎週更新します（トリガーを設定し直すと反映）' },
  { key: 'BACKUP_ON_UPDATE', section: 'basic', label: 'アップデートの前に、スプレッドシートのコピー（バックアップ）を作る', type: 'bool', def: true, desc: 'TRUE=最新版にアップデートするとき、先にこのスプレッドシートのコピーを自動で作ります（念のための保険。Googleドライブに同名のコピーが増えます）／ FALSE=コピーを作らずにアップデート' },

  // ---------------- 詳細: AI ----------------
  { key: 'CLAUDE_MODEL', section: 'advanced', label: 'Claudeのモデル', type: 'string', def: 'claude-haiku-5-5', desc: '軽量なHaiku系を推奨。例: claude-haiku-5-5（旧: claude-haiku-4-5）' },
  { key: 'AI_MAX_ATTEMPTS', section: 'advanced', label: '文面生成のやり直し回数', type: 'int', def: 3, min: 1, max: 6, desc: '文面の生成〜検証をやり直す最大回数' },
  { key: 'USE_FALLBACK_ON_AI_ERROR', section: 'advanced', label: 'AI失敗時に例文で代用して投稿する（商品あり）', type: 'bool', def: false, desc: 'FALSE=失敗したら投稿せず終了（安全）。TRUE=「例文」シートの商品例文を使って投稿' },

  // ---------------- 詳細: 履歴・テーマ ----------------
  { key: 'COOLDOWN_DAYS', section: 'advanced', label: '同じ商品を再投稿しない日数', type: 'int', def: 30, min: 1, max: 365, desc: 'この日数が過ぎた商品は再び投稿対象になります' },
  { key: 'RECENT_THEME_WINDOW', section: 'advanced', label: '直近テーマを避ける件数', type: 'int', def: 15, min: 1, max: 200, desc: '種類ごとに直近この件数で使ったテーマは避けて選びます' },
  { key: 'RECENT_OPENERS_COUNT', section: 'advanced', label: '直近の書き出し・シーンを避ける件数', type: 'int', def: 5, min: 1, max: 30, desc: '同じ言い回し・場面の使い回しを避けるためにAIへ渡す件数' },
  { key: 'ENDING_ENABLED', section: 'advanced', label: 'オチ・展開の型を散らす（共感・商品あり）', type: 'bool', def: true, desc: 'TRUE=直近の履歴を見て、投稿ごとに締め方（オチの型）を指定します。FALSE=従来どおりAI任せ' },
  { key: 'ENDING_TYPES_ENABLED', section: 'advanced', label: '使うオチの型', type: 'list', def: 'relax,rule,growth,warm,next,cute', desc: 'カンマ区切り。relax=割り切り・気楽 / rule=工夫・ルール化 / growth=気づき・成長 / warm=ほっこり / next=次の行動へ / cute=クスッと笑い。使いたくない型は外す' },
  { key: 'ENDING_RECENT_WINDOW', section: 'advanced', label: 'オチの偏りを見る直近件数', type: 'int', def: 6, min: 2, max: 30, desc: '共感・商品あり合わせて直近この件数で多く使った型ほど、次は選ばれにくくなります' },
  { key: 'ENDING_RELAX_WEIGHT', section: 'advanced', label: '割り切り・気楽オチの出やすさ', type: 'float', def: 0.5, min: 0, max: 10, desc: '他の型を1としたときの重み。小さいほど出にくい（0=使わない）。直近2件に出ていたら必ず避けます' },
  { key: 'MIN_UNUSED_THEMES_THRESHOLD', section: 'advanced', label: '自動追加のトリガー（未使用テーマ数）', type: 'int', def: 5, min: 0, max: 100, desc: '直近で未使用のテーマがこの数以下になったら追加生成の対象' },
  { key: 'APPEND_BATCH_COUNT', section: 'advanced', label: '1回の追加生成件数（種類ごと）', type: 'int', def: 6, min: 1, max: 20, desc: '追加生成で増やすテーマ数の目安' },
  { key: 'MAX_THEMES_PER_KIND', section: 'advanced', label: 'テーマの保持上限（共感・問いかけ）', type: 'int', def: 50, min: 10, max: 500, desc: '上限に達した種類は自動追加しません（不要な行は無効にするか削除）' },
  { key: 'MAX_SEARCH_QUERIES', section: 'advanced', label: '検索テーマの保持上限', type: 'int', def: 40, min: 10, max: 500, desc: '商品検索テーマの上限' },
  { key: 'EXTRA_BROAD_KEYWORD_WORDS', section: 'advanced', label: '「広すぎる検索語」の追加（ジャンル固有）', type: 'list', def: '', desc: 'カンマ区切り。例: 筋トレ系なら トレーニング,ダイエット。これだけで作った検索語は広すぎるとして弾きます' },
  { key: 'QUESTION_FALLBACK_EMOJIS', section: 'advanced', label: '問いかけ例文に補う絵文字', type: 'list', def: '☺️,🙏,🥹', desc: '例文に絵文字が入らなかったときに文末へ補うもの。ジャンルに合わせて変更（例: 💪,🔥,🙏）' },

  // ---------------- 詳細: 商品検索 ----------------
  { key: 'MAX_SEARCH_TRIES', section: 'advanced', label: '商品が見つからないときの検索やり直し回数', type: 'int', def: 8, min: 1, max: 12, desc: '全件投稿済み・合う商品なしのとき、別条件で探し直す最大回数' },
  { key: 'SEARCH_COOLDOWN_DAYS', section: 'advanced', label: '商品が出なかった検索テーマを休ませる日数', type: 'int', def: 7, min: 0, max: 60, desc: '検索しても投稿できる商品が出なかった（0件・全件投稿済み・ターゲットに合わない）テーマを、この日数のあいだ検索に使いません。0=休ませない' },
  { key: 'BOOKS_SORTS', section: 'advanced', label: '楽天ブックス：sort候補', type: 'list', def: 'sales,-releaseDate,reviewCount', desc: '実行ごとにランダムで1つ使います（sales=売れ筋 / -releaseDate=新着 / reviewCount=レビュー数）' },
  { key: 'BOOKS_HITS', section: 'advanced', label: '楽天ブックス：1回の取得件数', type: 'int', def: 15, min: 1, max: 30, desc: '最大30' },
  { key: 'BOOKS_MAX_PAGE', section: 'advanced', label: '楽天ブックス：ページ範囲', type: 'int', def: 3, min: 1, max: 20, desc: 'page は 1〜この値からランダム' },
  { key: 'BOOKS_FALLBACK_SORT', section: 'advanced', label: '楽天ブックス：空振り時のsort', type: 'string', def: 'sales', desc: '検索が空振りしたとき最後に戻す sort（page=1）' },
  { key: 'BOOKS_EXTRA_PARAMS', section: 'advanced', label: '楽天ブックス：追加パラメータ', type: 'string', def: '', desc: '「キー=値」を&でつなぐ。例: size=9' },
  { key: 'ICHIBA_SORTS', section: 'advanced', label: '楽天市場：sort候補', type: 'list', def: 'standard,-reviewCount,-updateTimestamp', desc: '例: standard / -reviewCount / -reviewAverage / +itemPrice / -affiliateRate' },
  { key: 'ICHIBA_HITS', section: 'advanced', label: '楽天市場：1回の取得件数', type: 'int', def: 15, min: 1, max: 30, desc: '最大30' },
  { key: 'ICHIBA_MAX_PAGE', section: 'advanced', label: '楽天市場：ページ範囲', type: 'int', def: 3, min: 1, max: 20, desc: 'page は 1〜この値からランダム' },
  { key: 'ICHIBA_FALLBACK_SORT', section: 'advanced', label: '楽天市場：空振り時のsort', type: 'string', def: 'standard', desc: '検索が空振りしたとき最後に戻す sort（page=1）' },
  { key: 'ICHIBA_EXTRA_PARAMS', section: 'advanced', label: '楽天市場：追加パラメータ', type: 'string', def: 'availability=1', desc: '例: availability=1&minPrice=500（在庫ありのみ・500円以上）' },
  { key: 'TRAVEL_SORTS', section: 'advanced', label: '楽天トラベル：sort候補', type: 'list', def: 'standard,+roomCharge', desc: '実行ごとにランダムで1つ使います。standard=おすすめ順 / +roomCharge=料金の安い順 / -roomCharge=料金の高い順' },
  { key: 'TRAVEL_HITS', section: 'advanced', label: '楽天トラベル：1回の取得件数', type: 'int', def: 15, min: 1, max: 30, desc: '最大30' },
  { key: 'TRAVEL_MAX_PAGE', section: 'advanced', label: '楽天トラベル：ページ範囲', type: 'int', def: 3, min: 1, max: 20, desc: 'page は 1〜この値からランダム' },
  { key: 'TRAVEL_FALLBACK_SORT', section: 'advanced', label: '楽天トラベル：空振り時のsort', type: 'string', def: 'standard', desc: '検索が空振りしたとき最後に戻す sort' },
  { key: 'TRAVEL_EXTRA_PARAMS', section: 'advanced', label: '楽天トラベル：追加パラメータ', type: 'string', def: '', desc: '「キー=値」を&でつなぐ。例: middleClassCode=kyoto（地区を絞る）' },
  { key: 'RELEVANCE_GATE_ENABLED', section: 'advanced', label: 'AIによる商品のベスト1選出', type: 'bool', def: true, desc: 'TRUE=候補からターゲットに最も合う1点をAIが選ぶ ／ FALSE=先頭の未投稿商品を使う' },
  { key: 'RELEVANCE_MAX_CANDIDATES', section: 'advanced', label: 'AIに渡す候補の最大件数', type: 'int', def: 12, min: 1, max: 30, desc: '' },
  { key: 'BEST_PICK_CAPTION_CHARS', section: 'advanced', label: '候補の説明文の文字数', type: 'int', def: 120, min: 0, max: 600, desc: 'AIに渡す商品説明の冒頭の文字数' },
  { key: 'RELEVANCE_PASS_ON_ERROR', section: 'advanced', label: '選出に失敗したら先頭の商品を通す', type: 'bool', def: false, desc: 'FALSE=その候補群は見送る（安全）' },

  // ---------------- 詳細: 文面の検証ルール ----------------
  { key: 'BANNED_PHRASES', section: 'advanced', label: '禁止表現', type: 'list', def: '今日のおすすめ,ですよね,ぜひチェック,必見,✨,🎉', desc: 'カンマ区切り。これを含む文面はやり直しになります' },
  { key: 'POST_TARGET_MIN', section: 'advanced', label: '親投稿・共感・問いかけ：目安の最小文字数', type: 'int', def: 80, min: 10, max: 400, desc: 'プロンプトに書く目安（空白・改行を除く）' },
  { key: 'POST_TARGET_MAX', section: 'advanced', label: '同：目安の最大文字数', type: 'int', def: 140, min: 20, max: 450, desc: '' },
  { key: 'POST_SOFT_MIN', section: 'advanced', label: '同：これ未満は軽微な問題', type: 'int', def: 60, min: 1, max: 400, desc: '' },
  { key: 'POST_SOFT_MAX', section: 'advanced', label: '同：これ超は軽微な問題', type: 'int', def: 180, min: 20, max: 450, desc: '' },
  { key: 'POST_HARD_MAX', section: 'advanced', label: '同：これ超は致命的（やり直し）', type: 'int', def: 250, min: 50, max: 480, desc: 'Threadsの上限は500文字' },
  { key: 'POST_MAX_EMOJI', section: 'advanced', label: '同：絵文字の最大数', type: 'int', def: 2, min: 0, max: 10, desc: '' },
  { key: 'POST_BLANK_LINES_MIN', section: 'advanced', label: '同：空行の最小箇所数', type: 'int', def: 1, min: 0, max: 10, desc: '' },
  { key: 'POST_BLANK_LINES_MAX', section: 'advanced', label: '同：空行の最大箇所数', type: 'int', def: 2, min: 0, max: 10, desc: '' },
  { key: 'REPLY_MAX_EMOJI', section: 'advanced', label: '子投稿：絵文字の最大数', type: 'int', def: 2, min: 0, max: 10, desc: '' },
  { key: 'REPLY_SOFT_MAX_LINES', section: 'advanced', label: '子投稿：軽微な問題とする行数', type: 'int', def: 3, min: 1, max: 10, desc: '' },
  { key: 'REPLY_SOFT_MAX_CHARS', section: 'advanced', label: '子投稿：軽微な問題とする文字数', type: 'int', def: 120, min: 20, max: 400, desc: '' },
  { key: 'REPLY_HARD_MAX_CHARS', section: 'advanced', label: '子投稿：致命的とする文字数', type: 'int', def: 160, min: 30, max: 450, desc: '' },
];

// =====================================================================
// 5. 設定の取得
// =====================================================================
var _settingsCache = null; // 1回の実行中だけ使うキャッシュ（実行のたびにリセットされる）

function resetSettingsCache_() {
  _settingsCache = null;
}

function findSettingDef_(key) {
  for (var i = 0; i < SETTING_DEFS.length; i++) if (SETTING_DEFS[i].key === key) return SETTING_DEFS[i];
  return null;
}

// 型どおりに解釈する。解釈できなければ { ok:false }
function parseSettingValue_(def, raw) {
  if (def.type === 'text') return { ok: true, value: raw === null || raw === undefined ? '' : String(raw) };
  if (raw === '' || raw === null || raw === undefined) return { ok: false, empty: true };
  switch (def.type) {
    case 'bool': {
      if (raw === true || raw === false) return { ok: true, value: raw };
      var s = String(raw).trim().toLowerCase();
      if (/^(true|yes|on|1|はい|オン|有効)$/.test(s)) return { ok: true, value: true };
      if (/^(false|no|off|0|いいえ|オフ|無効)$/.test(s)) return { ok: true, value: false };
      return { ok: false };
    }
    case 'int':
    case 'float': {
      var n = Number(String(raw).normalize('NFKC').trim());
      if (!isFinite(n)) return { ok: false };
      if (def.type === 'int' && Math.floor(n) !== n) return { ok: false };
      if (def.min !== undefined && n < def.min) return { ok: false };
      if (def.max !== undefined && n > def.max) return { ok: false };
      return { ok: true, value: n };
    }
    case 'list':
      return { ok: true, value: splitList_(raw) };
    case 'string': {
      var str = String(raw).trim();
      if (def.options && def.options.indexOf(str) === -1) return { ok: false };
      return { ok: true, value: str };
    }
  }
  return { ok: false };
}

// 「設定」シートを読み、{ キー: 値 } を返す。空欄・不正は既定値（不正は警告ログ）
function getSettings_() {
  if (_settingsCache) return _settingsCache;
  var raw = readSettingsRaw_(); // Sheets.gs
  var out = {};
  for (var i = 0; i < SETTING_DEFS.length; i++) {
    var def = SETTING_DEFS[i];
    var has = Object.prototype.hasOwnProperty.call(raw, def.key);
    var r = has ? parseSettingValue_(def, raw[def.key]) : { ok: false, empty: true };
    if (r.ok) {
      out[def.key] = r.value;
    } else {
      out[def.key] = def.type === 'list' ? splitList_(def.def) : def.def;
      if (has && !r.empty) {
        log_('WARN', '設定「' + def.label + '」（' + def.key + '）の値が不正です（' + JSON.stringify(raw[def.key]) + '）。既定値 ' + JSON.stringify(def.def) + ' を使います');
      }
    }
  }
  _settingsCache = out;
  return out;
}

function getSetting_(key) {
  var s = getSettings_();
  if (!Object.prototype.hasOwnProperty.call(s, key)) throw new Error('未定義の設定キーです: ' + key + '（Config.gs の SETTING_DEFS に追加してください）');
  return s[key];
}

function splitList_(v) {
  if (Array.isArray(v)) return v.map(function (x) { return String(x).trim(); }).filter(Boolean);
  return String(v === null || v === undefined ? '' : v)
    .split(/[,、，\n]/)
    .map(function (x) { return x.trim(); })
    .filter(Boolean);
}

// 「k=v&k2=v2」を { k: v, k2: v2 } にする
function parseQueryString_(s) {
  var out = {};
  String(s || '')
    .split('&')
    .forEach(function (pair) {
      var i = pair.indexOf('=');
      if (i <= 0) return;
      var k = pair.slice(0, i).trim();
      if (k) out[k] = pair.slice(i + 1).trim();
    });
  return out;
}

// 商品取得元ごとの検索条件（Node版の PRODUCT_SOURCE_SETTINGS 相当）
function getProductSourceSettings_(source) {
  var P = source === 'ichiba' ? 'ICHIBA_' : source === 'travel' ? 'TRAVEL_' : 'BOOKS_';
  var sorts = getSetting_(P + 'SORTS');
  if (!sorts.length) sorts = splitList_(findSettingDef_(P + 'SORTS').def);
  return {
    sorts: sorts,
    hits: getSetting_(P + 'HITS'),
    maxPage: getSetting_(P + 'MAX_PAGE'),
    fallback: { page: 1, sort: getSetting_(P + 'FALLBACK_SORT') },
    extraParams: parseQueryString_(getSetting_(P + 'EXTRA_PARAMS')),
  };
}

// 文字数・絵文字数の基準（Node版の POST_TEXT_LIMITS / REPLY_TEXT_LIMITS 相当）
function getPostLimits_() {
  return {
    targetMin: getSetting_('POST_TARGET_MIN'),
    targetMax: getSetting_('POST_TARGET_MAX'),
    softMin: getSetting_('POST_SOFT_MIN'),
    softMax: getSetting_('POST_SOFT_MAX'),
    hardMax: getSetting_('POST_HARD_MAX'),
    maxEmoji: getSetting_('POST_MAX_EMOJI'),
    blankLinesMin: getSetting_('POST_BLANK_LINES_MIN'),
    blankLinesMax: getSetting_('POST_BLANK_LINES_MAX'),
  };
}

function getReplyLimits_() {
  return {
    maxEmoji: getSetting_('REPLY_MAX_EMOJI'),
    softMaxLines: getSetting_('REPLY_SOFT_MAX_LINES'),
    softMaxChars: getSetting_('REPLY_SOFT_MAX_CHARS'),
    hardMaxChars: getSetting_('REPLY_HARD_MAX_CHARS'),
  };
}

// プロフィール全文（Node版の account_profile.txt から # 行を除いたものに相当）
function getProfileText_() {
  var t = String(getSetting_('PROFILE_TEXT') || '').trim();
  var s = String(getSetting_('PROFILE_SUPPLEMENT') || '').trim();
  return ('【プロフィール文】\n' + t + (s ? '\n\n【補足設定】\n' + s : '')).trim();
}

// =====================================================================
// 6. 秘密情報（スクリプトプロパティ）
// =====================================================================
function getSecret_(key) {
  return String(PropertiesService.getScriptProperties().getProperty(key) || '').trim();
}

function setSecret_(key, value) {
  PropertiesService.getScriptProperties().setProperty(key, String(value).trim());
}

// 未設定の必須キーの一覧（label の配列ではなく key の配列）
function missingSecrets_(keys) {
  var want = keys || SECRET_DEFS.filter(function (d) { return d.required; }).map(function (d) { return d.key; });
  return want.filter(function (k) { return !getSecret_(k); });
}

function assertSecrets_(keys) {
  var missing = missingSecrets_(keys);
  if (missing.length) {
    throw new Error('スクリプトプロパティに未設定のキーがあります: ' + missing.join(', ') + '（メニュー「初期セットアップ → ② APIキー・トークン設定」から入力するか、Apps Script の「プロジェクトの設定 → スクリプト プロパティ」に追加してください。設定状況は「現在の状況」シートで確認できます）');
  }
}

// 商品あり投稿が使えるか（楽天のキーがすべて設定済みか）
function productAvailable_() {
  return !missingSecrets_(RAKUTEN_KEYS).length;
}

// 必須・任意のスクリプトプロパティの設定状況。戻り値: { lines: [表示用の行], missing: [未設定の必須キー] }（値そのものは返さない）
function propertyCheckLines_() {
  var lines = [];
  var missing = [];
  SECRET_DEFS.forEach(function (d) {
    var ok = !!getSecret_(d.key);
    if (!ok && d.required) missing.push(d.key);
    lines.push((ok ? '✔ ' : (d.required ? '✖ ' : '－ ')) + d.key + '（' + d.label + '）' + (ok ? '' : (d.required ? ' ← 未設定：' : ' ← 未設定（任意）：') + d.hint));
  });
  return { lines: lines, missing: missing };
}
