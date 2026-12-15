/**
 * Prompts.gs
 * Node.js版 prompts.mjs の移植。検証用の正規表現・Claudeのツール定義・プロンプト組み立てをまとめた「内部仕様」ファイル。
 * 通常は購入者が触らない（文言の調整・不具合修正は、このファイルだけを差し替えれば反映できる）。
 *
 * Node版との違い:
 *  - config.mjs の値は getSetting_() / getPostLimits_() で「設定」シートから取得（呼び出し時に読む）
 *  - 設定生成は1回60秒のfetch制限を考慮して、「ペルソナ＋例文」「テーマ」の2回に分けて依頼する（part = 'persona' | 'themes'）
 */

// =====================================================================
// 1. 文面の検証ルール（hard＝致命的（やり直し）/ soft＝軽微（やり直し後も残れば採用））
// =====================================================================
// 子投稿の書き出しとして使い回しを禁止する定型句
var FORBIDDEN_FIXED_OPENER = /ちなみにうちで気になってるのがこれ/;
// 商品名が本文に混ざっていないかの検査（タイトル先頭 headChars 文字を検索。minChars 未満の短いタイトルは検査しない）
var TITLE_LEAK_CHECK = { headChars: 6, minChars: 4 };

var COPY_PATTERNS = {
  url: /https?:\/\//,
  hashtag: /#\S/,
  // 問いかけ投稿に必須: 疑問符、または「教えてほしいです🙏」のようなお願いの言い回し
  questionOrAsk: /[？?]|教えて|聞かせて|ください|ほしいです|欲しいです/,
  // 問いかけ（最後の一文）が柔らかい敬語になっているかの判定
  politeAsk: /ですか|ますか|ませんか|でしょうか|ですかね|ますかね|ください|ほしいです|欲しいです|(です|ます)[？?！!。]|(です|ます)\p{Extended_Pictographic}|です$|ます$/u,
  // 自分の家族・身内を他人行儀に呼ぶ表現（家族の話をするアカウントにだけ効く安全網）
  formalFamilyTerms: /お子さん|お子様|子たち|子供たち|子どもたち/,
  price: /\d[\d,]*円/,
  stiffHard: /思いました|ございます/, // 硬い書き言葉（hard）
  politeSoft: /(です|ます)[。！\n]|(です|ます)$/, // 「です・ます」調（soft）
  // 体験談を書かせない設定のとき、「その商品を使った・試した結果」の断定として弾く表現
  experienceClaim: /(試してみた(?!い)|試したら|使ってみた(?!い)|読んでみた(?!い)|買ってみた(?!い)|飲んでみた(?!い)|食べてみた(?!い)|着てみた(?!い)|履いてみた(?!い)|買ってよかった|買って正解|楽になった(?!ら)|変化があった|効果があった|効いた|刺さった|リピートしてる|愛用してる)/,
  // 体験ベース（experience）の子投稿に混ざってはいけない、未購入の表現
  unpurchasedInReply: /(気になって|気になる|よさそう|良さそう|候補|迷って)/,
  // 検討ベース（considering）の子投稿に混ざってはいけない、体験の表現
  experienceInReply: /(読んでる|読んでた|読んでい|使ってる|使ってた|使ってい|飲んでる|飲んでた|食べてる|食べてた|着てる|履いてる|愛用|リピート|毎回)/,
};

// 設定生成の結果の検証ルール
var SETTINGS_LIMITS = {
  minProfileChars: 20,
  personaMinChars: 100,
  personaMaxChars: 1200,
  minQueries: 10,
  maxQueries: 20,
  maxKeywordChars: 20,
  // 検索キーワードが「広すぎる」と判定する基準（ジャンルに依存しない一般語）
  broadKeywordWords: [
    '効率化', '時短', 'ストレス', '悩み', '習慣', '節約', '健康', '生活', '暮らし', '仕事術', '自己啓発',
    '人間関係', '対策', '解消', '改善', 'コツ', '方法', 'ノウハウ', 'おすすめ', '人気', '初心者',
  ],
  singleWordMaxChars: 4,
  minThemes: 10,
  maxThemes: 20,
  maxThemeChars: 80,
  // personaSummary に入れてはいけない、体験談を促す表現
  personaExperiencePattern: /買ってよかった|実際に(使|買)|本音レポ|使ってる|愛用/,
};

// 楽天ブックスの代表的なジャンルID（booksGenreId）。AIが付けた genreId がこの一覧に無ければ破棄する
var BOOKS_GENRE_CATALOG = [
  { id: '001001', name: 'コミック' },
  { id: '001002', name: '語学・学習参考書' },
  { id: '001003', name: '絵本・児童書・図鑑' },
  { id: '001004', name: '小説・エッセイ' },
  { id: '001005', name: 'パソコン・システム開発' },
  { id: '001006', name: 'ビジネス・経済・就職' },
  { id: '001007', name: '旅行・留学・アウトドア' },
  { id: '001008', name: '人文・思想・社会' },
  { id: '001009', name: 'ホビー・スポーツ・美術' },
  { id: '001010', name: '美容・暮らし・健康・料理' },
  { id: '001011', name: 'エンタメ・ゲーム' },
  { id: '001012', name: '科学・技術' },
  { id: '001013', name: '写真集・タレント' },
];

function sanitizeBooksGenreId_(value) {
  var id = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
  for (var i = 0; i < BOOKS_GENRE_CATALOG.length; i++) if (BOOKS_GENRE_CATALOG[i].id === id) return id;
  return undefined;
}

// 検索キーワードが広すぎる（ターゲット・ジャンルが特定できない）か
function isBroadKeyword_(keyword) {
  var parts = String(keyword === null || keyword === undefined ? '' : keyword)
    .normalize('NFKC')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return true;
  if (parts.length === 1 && Array.from(parts[0]).length <= SETTINGS_LIMITS.singleWordMaxChars) return true;
  var broad = SETTINGS_LIMITS.broadKeywordWords.concat(getSetting_('EXTRA_BROAD_KEYWORD_WORDS'));
  return parts.every(function (w) { return broad.indexOf(w) !== -1; });
}

// 問いかけ投稿を「前半（自分の状況）」と「後半（最後の問いかけ）」に分ける。最後の空でない行を問いかけ部分とみなす
function splitQuestionParts_(text) {
  var lines = String(text === null || text === undefined ? '' : text).split('\n');
  var last = lines.length - 1;
  while (last >= 0 && !lines[last].trim()) last--;
  if (last < 0) return { body: '', ask: '' };
  return { body: lines.slice(0, last).join('\n'), ask: lines[last].trim() };
}

// =====================================================================
// 2. Claude ツール定義（構造化出力）
// =====================================================================
var EXAMPLE_PRODUCT_ITEM = {
  type: 'object',
  properties: {
    scene: { type: 'string', description: '例の日常シーン・悩み（短い一文）' },
    stance: { type: 'string', enum: ['experience', 'considering'] },
    pattern: { type: 'string', enum: ['A', 'B', 'C', 'D'], description: '指示された「パターンの設定」のうち、この例で使った型の記号' },
    parentText: { type: 'string', description: '親投稿の例（商品名・URLなし。改行可）' },
    replyText: { type: 'string', description: '子投稿の例（商品名・URLなし。改行可）' },
  },
  required: ['scene', 'stance', 'pattern', 'parentText', 'replyText'],
};
var EXAMPLE_QUESTION_ITEM = {
  type: 'object',
  properties: {
    scene: { type: 'string', description: '例の話題（短い一文）' },
    pattern: { type: 'string', enum: ['A', 'B', 'C', 'D'], description: '指示された「パターンの設定」のうち、この例で使った型の記号' },
    text: { type: 'string', description: '問いかけ投稿の例（前半は自分の状況、最後は柔らかい表現の質問。改行・空行可）。必須: アカウントの雰囲気に合う絵文字（☺️🙏🔥💪 など）を1〜2個含める／最後の行は「〜ですか？」「〜教えてほしいです🙏」で終える／自分の家族・身内を他人行儀な呼び方で書かない' },
  },
  required: ['scene', 'pattern', 'text'],
};
var EXAMPLE_EMPATHY_ITEM = {
  type: 'object',
  properties: {
    scene: { type: 'string', description: '例の日常シーン（短い一文）' },
    pattern: { type: 'string', enum: ['A', 'B', 'C', 'D'], description: '指示された「パターンの設定」のうち、この例で使った型の記号' },
    text: { type: 'string', description: 'つぶやきの例（改行・空行可）' },
  },
  required: ['scene', 'pattern', 'text'],
};

function getProductCopyTool_() {
  return {
    name: 'submit_post',
    description: 'Threadsに投稿する親投稿と子投稿の本文を提出する',
    input_schema: {
      type: 'object',
      properties: {
        scene: { type: 'string', description: '商品のテーマに直結する、アカウントのターゲットの日常シーン・悩み（短い一文）' },
        stance: {
          type: 'string',
          enum: getSetting_('CLAIM_OWN_EXPERIENCE') ? ['experience', 'considering'] : ['considering'],
          description: '親投稿と子投稿で一貫させるスタンス。experience=体験ベース / considering=検討ベース（これから探している・取り入れたい）',
        },
        pattern: { type: 'string', enum: ['A', 'B', 'C', 'D'], description: 'システムプロンプトのパターン設定のうち、この投稿で使った型の記号' },
        parentText: { type: 'string', description: '親投稿の本文（改行可）' },
        replyText: { type: 'string', description: '子投稿のコメント本文（URLなし・改行可）' },
      },
      required: ['scene', 'stance', 'pattern', 'parentText', 'replyText'],
    },
  };
}

var EMPATHY_TWEET_TOOL = {
  name: 'submit_tweet',
  description: 'Threadsに投稿する共感つぶやきの本文を提出する',
  input_schema: {
    type: 'object',
    properties: {
      scene: { type: 'string', description: 'このつぶやきの日常シーン（短い一文）' },
      pattern: { type: 'string', enum: ['A', 'B', 'C', 'D'], description: 'システムプロンプトのパターン設定のうち、この投稿で使った型の記号' },
      text: { type: 'string', description: 'つぶやき本文（改行・空行可）' },
    },
    required: ['scene', 'pattern', 'text'],
  },
};

var QUESTION_TWEET_TOOL = {
  name: 'submit_question',
  description: 'Threadsに投稿する問いかけ投稿（返信を促す質問）の本文を提出する',
  input_schema: {
    type: 'object',
    properties: {
      scene: { type: 'string', description: 'この問いかけの話題・場面（短い一文）' },
      pattern: { type: 'string', enum: ['A', 'B', 'C', 'D'], description: 'システムプロンプトのパターン設定のうち、この投稿で使った型の記号' },
      text: { type: 'string', description: '投稿本文（改行・空行可）。前半は自分の状況（ペルソナの口調）、最後の一文は柔らかい表現のフォロワーへの質問（または「教えてほしいです🙏」）' },
    },
    required: ['scene', 'pattern', 'text'],
  },
};

var BEST_PICK_TOOL = {
  name: 'submit_best_pick',
  description: '候補リストから、アカウントのフォロワーに最も刺さる商品を1つだけ選んで提出する（該当が無ければ selectedIndex=-1）',
  input_schema: {
    type: 'object',
    properties: {
      selectedIndex: { type: 'integer', description: '選んだ商品のインデックス番号（候補リストの先頭の [番号]）。ターゲットに合う商品が1つも無ければ -1' },
      reason: { type: 'string', description: '選んだ理由（または -1 にした理由）。日本語で60文字以内' },
    },
    required: ['selectedIndex', 'reason'],
  },
};

// 設定生成のツール定義。
//   part='persona': ペルソナ＋Few-shot例（personaSummary / productExamples / empathyExamples / questionExamples）
//   part='themes' : テーマ（searchQueries / empathyThemes / questionThemes）
//   partial=true  : やり直し時。問題のあった項目だけを提出させる（required なし）
function buildSettingsTool_(opts) {
  opts = opts || {};
  var part = opts.part || 'persona';
  var all = {
    personaSummary: { type: 'string', description: 'システムプロンプトに組み込む発信者像（200〜500文字）' },
    searchQueries: {
      type: 'array',
      description: '商品検索テーマ（15〜20件。取得元に合わせたキーワード）',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string', description: '短い日本語のラベル' },
          keyword: { type: 'string', description: '2〜3語の掛け合わせ（ターゲット・状況・ジャンルが特定できる語＋品目・テーマ語。半角スペース区切り。大事な語を先頭、年齢などの限定語は最後）。1語だけ・「時短」「ストレス」のような一般語だけは不可' },
          genreId: { type: 'string', description: '任意。楽天ブックスのジャンルID（プロンプトの一覧にあるものだけ。取得元が楽天ブックスのときだけ付ける。自信が無ければ省略）' },
        },
        required: ['label', 'keyword'],
      },
    },
    empathyThemes: { type: 'array', description: '共感つぶやき用の日常テーマ（15〜20件、各20〜40文字程度）', items: { type: 'string' } },
    questionThemes: { type: 'array', description: '問いかけ投稿用の話題（15〜20件、各20〜40文字程度。「みんなはどうしてる？」と聞きたくなる話題）', items: { type: 'string' } },
    productExamples: { type: 'array', description: '商品あり投稿（親＋子）の Few-shot 例（件数はプロンプトの指示に従う）', items: EXAMPLE_PRODUCT_ITEM },
    empathyExamples: { type: 'array', description: '共感つぶやきの Few-shot 例（件数はプロンプトの指示に従う）', items: EXAMPLE_EMPATHY_ITEM },
    questionExamples: { type: 'array', description: '問いかけ投稿の Few-shot 例（件数はプロンプトの指示に従う）', items: EXAMPLE_QUESTION_ITEM },
  };
  var keys = part === 'themes' ? ['searchQueries', 'empathyThemes', 'questionThemes'] : ['personaSummary', 'productExamples', 'empathyExamples', 'questionExamples'];
  var properties = {};
  keys.forEach(function (k) { properties[k] = all[k]; });
  return {
    name: 'submit_settings',
    description: opts.partial
      ? '前回の出力で問題のあった項目だけを直して提出する（問題のない項目は省略する）'
      : part === 'themes'
        ? 'プロフィールから生成したテーマ（検索テーマ・共感テーマ・問いかけテーマ）を提出する'
        : 'プロフィールから生成した設定（ペルソナ・文面の例）を提出する',
    input_schema: { type: 'object', properties: properties, required: opts.partial ? [] : keys },
  };
}

// =====================================================================
// 3. プロンプト：設定の自動生成
// =====================================================================
var SEARCH_QUERY_SPECIFICITY_RULES =
  '- 【語の並び順】keyword は「大事な語（品目・テーマ語）を先頭、限定的な語（年齢・月齢・シーンなど）を最後」に並べる。楽天の検索は、語が増えるほど該当が0件になりやすい。ヒットしないときは末尾の語から順に外して探し直す仕組みなので、削られても成り立つ並びにする（例: ○「親子遊び 室内 2歳」 ✕「2歳 室内 親子遊び」）。「2歳」のような細かい限定語は、入れなくても成り立つなら入れない\n' +
  '- 【掛け合わせ必須】keyword は、ターゲット層・生活文脈・ジャンルが特定できる語（属性・状況・年代・対象など）と、品目・テーマ語を組み合わせた2〜3語（半角スペース区切り）にする。単語1語だけ、または「効率化」「時短」「ストレス」「悩み」「習慣」「節約」「健康」のような広すぎる一般語だけで構成しない\n' +
  '  - 形: 「ターゲット・状況を表す語」＋「品目・テーマ語」。必ず、プロフィールのターゲット・ジャンルを表す語を1語以上入れる\n' +
  '  - 例（ジャンルごとの作り方のイメージ。実際はプロフィールのジャンルに合わせて作る）: 筋トレ系なら ✕「トレーニング」「健康」 → ○「筋トレ 初心者 自宅」「プロテイン 女性」 / 美容系なら ✕「美容」「ストレス」 → ○「スキンケア 敏感肌」「ヘアケア 時短」 / ガジェット系なら ✕「便利」「効率化」 → ○「在宅ワーク デスク」「ガジェット 時短」 / 育児系なら ✕「家事 効率化」 → ○「ワンオペ 家事」「離乳食 レシピ」\n' +
  '- 【抽象語の禁止】検索結果に、ターゲットの関心と無関係なジャンルの商品が混ざりやすい抽象的なキーワードは使わない。採用する前に、その語で検索したとき上位に出そうな商品を想像し、ターゲットの生活・関心に合う商品だけが出るかを確かめる';

function getBooksGenreRules_() {
  return (
    '- 【ジャンルID genreId（任意）】keyword の内容に合う楽天ブックスのジャンルIDを、各検索テーマに付ける。検索結果が無関係なジャンルの本に流れにくくなる。下の一覧にあるIDだけを使い、keyword で探したい商品が最も入りそうなジャンル1つを選ぶ。ターゲット・品目が複数ジャンルにまたがる、または合うものが無い・自信が無いときは genreId を付けない（省略する）。ターゲットの関心と無関係なジャンルは、プロフィールの発信軸に合う場合を除いて選ばない\n' +
    BOOKS_GENRE_CATALOG.map(function (g) { return '  - ' + g.id + ': ' + g.name; }).join('\n')
  );
}

function getSearchQueryRules_(productSource) {
  if (productSource === 'books') {
    return {
      label: '楽天ブックス',
      rules:
        '- 楽天ブックス（BooksTotal）のキーワード検索でヒットしやすい、2〜3語以内の短い日本語のキーワード（label は短い日本語。keyword と同じでよい）\n' +
        '- 楽天ブックスで売っている商品（書籍・雑誌・CD・DVD など）にヒットする語にする。プロフィールの補足設定で商品の種類が限られている場合は、その範囲に合わせる。本以外の実用品名（家電・日用品など）はヒットしにくいので避ける\n' +
        '- プロフィールの軸（ジャンル・ターゲット・悩み・関心）に沿わせ、ターゲットの属性語（年代・状況など）を必ず混ぜる（下記の掛け合わせルール）\n' +
        '- 15〜20件。重複禁止。作品名・ブランド名・出版社名などの固有名詞は入れず、ジャンル語にする\n' +
        getBooksGenreRules_() + '\n' +
        SEARCH_QUERY_SPECIFICITY_RULES,
    };
  }
  if (productSource === 'ichiba') {
    return {
      label: '楽天市場',
      rules:
        '- 楽天市場（商品検索）のキーワード検索でヒットしやすい、2〜3語以内の短い日本語のキーワード（label は短い日本語。keyword と同じでよい）\n' +
        '- 実用品・日用品・アイテム名・ジャンル語など、市場で売られている「品目」にヒットする語にする（例のイメージ: 「ベビー 食器」「時短 キッチン」「収納 ケース」のような、プロフィールのジャンルに沿った具体的な品目＋用途・属性）。書名・作品名のような本向けの語にはしない\n' +
        '- ブランド名・メーカー名・ショップ名・商品名・型番などの固有名詞は入れない。「送料無料」「セール」「ランキング」などの販促語も入れない。医薬品・サプリメントなど効能の訴求が前提になる商品は避ける\n' +
        '- プロフィールの軸（ジャンル・ターゲット・悩み・関心）に沿わせ、ターゲットの属性語（年代・状況など）を必ず混ぜる（下記の掛け合わせルール）\n' +
        '- プロフィールの補足設定に、商品の種類の希望・制限（扱いたい物・避けたい物）があれば尊重する。ただし「楽天ブックスAPIを利用するため〜」のように、取得元APIの制約を理由にした記述は、取得元が楽天市場になった現在は適用しない（その記述が示すジャンルは参考程度にとどめる）\n' +
        '- 15〜20件。重複禁止\n' +
        SEARCH_QUERY_SPECIFICITY_RULES,
    };
  }
  if (productSource === 'travel') {
    return {
      label: '楽天トラベル',
      rules:
        '- 楽天トラベル（キーワードで宿泊施設を探す検索）でヒットしやすい、1〜2語の短い日本語のキーワード（label は短い日本語。keyword と同じでよい）。半角スペースで区切った語はすべて含む（AND）条件になり、語が増えるほど該当が0件になりやすいので、2語までにする\n' +
        '- 宿泊施設の名前・プラン名・部屋名・特徴にヒットする語にする。例のイメージ: 「温泉 家族」「子連れ 京都」「ファミリー ルーム」「ビュッフェ 子連れ」「露天風呂付き 客室」のような、地名・旅のスタイル・設備・対象（家族・カップルなど）の語\n' +
        '- 固有名詞（ホテル名・旅館名・チェーン名）は入れない。「格安」「最安値」「セール」などの販促語も入れない\n' +
        '- プロフィールの軸（ジャンル・ターゲット・悩み・関心）に沿わせ、ターゲットの属性語（家族構成・旅の目的など）を混ぜる（下記の掛け合わせルール）\n' +
        '- プロフィールの補足設定に、商品の種類の希望・制限（扱いたい物・避けたい物）があれば尊重する。ただし「楽天ブックスAPIを利用するため〜」のように、取得元APIの制約を理由にした記述は、取得元が楽天トラベルの現在は適用しない\n' +
        '- 15〜20件。重複禁止\n' +
        SEARCH_QUERY_SPECIFICITY_RULES,
    };
  }
  return null;
}

// 「例文」シートの「パターンの設定」から、プロンプトに入れるパターン一覧を作る
function patternPromptLines_(kind, forWhat) {
  var defs = loadPatternDefs_()[kind];
  var keys = Object.keys(defs).sort();
  return '- 次のパターン（' + keys.join('・') + '）のどれか（' + forWhat + 'に合うもの）で書く。pattern には選んだ記号を入れる\n' +
    keys.map(function (k) { return '  - パターン' + k + '（' + defs[k] + '）\n'; }).join('');
}

// 設定生成プロンプト用: 定義済みパターンの記号と意味
function patternGenInfo_(kind) {
  var defs = loadPatternDefs_()[kind];
  var keys = Object.keys(defs).sort();
  return { keys: keys, text: keys.map(function (k) { return 'パターン' + k + '=' + defs[k]; }).join(' / ') };
}

// part: 'persona'（ペルソナ＋例文）/ 'themes'（テーマ）
function buildSettingsSystemPrompt_(o) {
  var part = o.part || 'persona';
  var claimOwnExperience = o.claimOwnExperience;
  var examplesPerKind = o.examplesPerKind;
  var postLimits = o.postLimits;
  var casual = getSetting_('ENFORCE_CASUAL_TONE');

  var head =
    'あなたは、Threadsアカウント運用の設計者です。\n' +
    '渡されるアカウントのプロフィール・発信方針を読み、自動投稿ツール用の設定を作ってください。\n' +
    'アカウントのジャンル・ターゲット・口調・扱う商品の方向性は、すべてプロフィールと補足設定の内容を最優先で解釈すること（特定のジャンルを前提にしない）。\n' +
    '補足設定に制約（扱う商品の種類、避ける話題など）があれば必ず守る。';

  if (part === 'themes') {
    var sq = getSearchQueryRules_(o.productSource);
    if (!sq) throw new Error('searchQueries の生成ルールが未定義の取得元です: ' + JSON.stringify(o.productSource) + '（Prompts.gs の getSearchQueryRules_ に追加してください）');
    var themesNote = '【今回の依頼】ペルソナ・文面の例は別の依頼で作るため、今回は作らない・提出しない。searchQueries / empathyThemes / questionThemes だけを提出する。';
    var queriesSection =
      '【searchQueries（' + sq.label + ' 検索テーマ）】\n' + sq.rules + '\n\n' +
      '【empathyThemes（共感つぶやき用の日常テーマ）】\n' +
      '- ターゲットの日常の場面を、1件あたり20〜40文字程度の一文で書く（例: 「締め切り前に限って、部屋の片づけを始めてしまう」のような具体的な場面）\n' +
      '- プロフィールの状況（立場・生活・関心）に寄り添う\n' +
      '- 悩み・あるある系と前向き・うれしい出来事系を、6:4くらいでバランスよく入れる\n' +
      '- 商品の話は含めない。重く暗い題材（虐待・重い病気・離婚・事故など）は避ける\n' +
      '- 時間帯が決まっている話題（寝かしつけ・夜泣き・朝の支度・登園準備 など）は、その場面が一目でわかる言葉で書く（投稿する時間帯に合うテーマだけを選ぶために使います）。時間帯を問わない話題を半分以上にする\n' +
      '- 15〜20件。重複禁止\n\n' +
      '【questionThemes（問いかけ投稿用の話題）】\n' +
      '- フォロワーが「みんなはどうしてる？」「どっち派？」と聞かれたら、つい答えたくなる話題を、1件あたり20〜40文字程度の一文で書く（例: 「忙しい朝の準備、何から手をつけるか」のような、誰でも一言で答えられる具体的な話題）\n' +
      '- プロフィールのジャンル・ターゲットの悩み・関心・習慣に沿わせる。正解が分かれそうな話題（やり方・好み・工夫・習慣）を選ぶ\n' +
      '- 共感テーマ（empathyThemes）と重複させず、「聞く」ことに向く話題にする。商品の話は含めない。重く暗い題材・政治宗教など対立を煽る題材は避ける\n' +
      '- 時間帯が決まっている話題（寝かしつけ・夜泣き・朝の支度・登園準備 など）は、その場面が一目でわかる言葉で書く（投稿する時間帯に合うテーマだけを選ぶために使います）。時間帯を問わない話題を半分以上にする\n' +
      '- 15〜20件。重複禁止';
    return [head, themesNote, queriesSection].join('\n\n');
  }

  var experienceRule = claimOwnExperience
    ? '- 使用体験を書く運用（体験ベース）も許可されている。ただしプロフィールに書かれていない事実は足さない'
    : '- 「買ってよかった」「実際に使った・買った」「本音レポ」のような体験談を書くよう指示しない。商品は「気になってる」「候補にしてる」など検討ベースで紹介する運用なので、体験を装う書き方を促さない（プロフィール文に体験談の表現があっても、それをペルソナに持ち込まない）';
  var pg = { product: patternGenInfo_('product'), empathy: patternGenInfo_('empathy'), question: patternGenInfo_('question') };
  var noteOf = function (k) { return 'パターン' + pg[k].keys.join('・') + 'を1件ずつ（話の型を変えて、似た内容にならないようにする）'; };
  var countOf = function (k) { return pg[k].keys.length + ' 件（' + noteOf(k) + '）'; };
  var stanceKinds = claimOwnExperience
    ? '体験ベース（stance=experience）と検討ベース（stance=considering）の両方を含め、' + countOf('product') + '（各パターンのスタンスは商品に合わせて割り振る）'
    : '検討ベース（stance=considering）のみ ' + countOf('product');
  var questionToneBullets = casual
    ? '- 前半（自分の日常・状況の共有）はスマホで打ったような飾らない独り言口調（タメ口）。自分の具体例（「うちは〇〇なんだけど」）や2択を軽く添える\n  - 最後の一文（フォロワーへの問いかけ）だけを、初見の人も返信しやすい柔らかい敬語にする（例: 「〜ですか？」「〜してますか？」「〜教えてほしいです🙏」）。呼びかけにタメ口（「〜どんなとき？」「〜してる？」）は使わない。質問は1つだけ'
    : '- 全体をペルソナ・プロフィールの口調（丁寧語でもよい）で書く。自分の具体例や2択を軽く添える\n  - 最後の一文（フォロワーへの問いかけ）は、初見の人も返信しやすい柔らかい表現にする（例: 「〜ですか？」「〜してますか？」「〜教えてほしいです🙏」）。質問は1つだけ';

  var personaSection =
    '【personaSummary（発信者像）】\n' +
    '- AIが投稿文を書くときのシステムプロンプトにそのまま組み込める文章にする。「あなたは、〜です。」の書き出しで、200〜500文字程度\n' +
    '- 含める内容: 発信者の立場・状況の前提、想定するフォロワー（ターゲット）、口調（プロフィールから読み取る。指定が無ければ' + (casual ? 'スマホで打ったような飾らない独り言' : '自然で読みやすい丁寧な口調') + '）、投稿の切り口（悩み／ノウハウ／前向きな出来事 など）\n' +
    '- プロフィールに書かれていない事実（地名・職業・年齢・家族の話など）を足さない\n' +
    experienceRule + '\n' +
    '- 宣伝臭の強い言い回しや、絵文字を多用する書き方を勧めない';
  var examplesSection =
    '【productExamples / empathyExamples / questionExamples（文面の Few-shot 例）】\n' +
    '- 実際の投稿文を書くAIに見せる手本。題材・語彙・口調はプロフィールのジャンル・ターゲットに合わせて作る（他ジャンルの話題を混ぜない）\n' +
    '- productExamples: 商品あり投稿の「親投稿(parentText)＋子投稿(replyText)」の例。' + stanceKinds + '\n' +
    '  - parentText: ' + postLimits.targetMin + '〜' + postLimits.targetMax + '文字程度（空行は数えない）。意味のまとまりごとに空行を' + postLimits.blankLinesMin + '〜' + postLimits.blankLinesMax + '箇所。商品名・価格・URLは書かない。パターンの意味: ' + pg.product.text + '\n' +
    '  - replyText: 親投稿を受けた1〜2行の一言。リンクへ促す言い回し（末尾の👇は任意）。商品名・URLは書かない。親投稿とスタンス（体験／検討）を一致させる。検討ベースなら「候補にしてる」「〜してくれそう」、体験ベースなら「使ってる」「読んでる」の系統\n' +
    '  - 検討ベース（considering）では「試してみた・使ってみた・楽になった・効果があった」のような使用結果の断定を書かない\n' +
    '- empathyExamples: 商品に触れない共感つぶやき。' + countOf('empathy') + '。パターンの意味: ' + pg.empathy.text + '。' + postLimits.targetMin + '〜' + postLimits.targetMax + '文字程度、空行' + postLimits.blankLinesMin + '〜' + postLimits.blankLinesMax + '箇所\n' +
    '- questionExamples: 返信での会話を促す問いかけ投稿。次のルールをすべて満たす手本にする\n' +
    '  ' + questionToneBullets + '\n' +
    '  - 抽象的な質問だけで終わらせず、1秒で返信を思いつける聞き方にする\n' +
    '  - 絵文字はアカウントの雰囲気に合うもの（例: ☺️🙏🔥💪☕️😂 など。ペルソナ・プロフィールのジャンルに合うものを選ぶ）を1〜' + postLimits.maxEmoji + '個、文末や感情の乗る箇所に自然に入れる\n' +
    '  - 自分の家族・身内・仲間など身近な人を、他人行儀な言葉で書かない（例: 自分の家族を「ご家族」「ご主人」のように他人行儀に書く。プロフィールの立場や年齢に合った、自分ごとの自然な呼び方にする）\n' +
    '  - ' + countOf('question') + '。パターンの意味: ' + pg.question.text + '。' + postLimits.targetMin + '〜' + postLimits.targetMax + '文字程度、空行' + postLimits.blankLinesMin + '〜' + postLimits.blankLinesMax + '箇所\n' +
    '  - 「コメントください」「いいね・フォローして」のような依頼文は入れない\n' +
    '- 例どうしで書き出し・場面・文末を変える。宣伝文句（今日のおすすめ・ぜひチェック・必見）、ハッシュタグ、感嘆符の連発は使わない。絵文字は多くて' + postLimits.maxEmoji + '個';
  var personaNote = '【今回の依頼】検索テーマ・共感テーマ・問いかけテーマは別の依頼で作るため、今回は作らない・提出しない。personaSummary / productExamples / empathyExamples / questionExamples だけを提出する。';
  return [head, personaNote, personaSection, examplesSection].join('\n\n');
}

// previousSubset: やり直し時に、問題のあった項目だけを { 項目名: 前回の値 } で渡す
function buildSettingsUserPrompt_(profileText, issues, previousSubset) {
  var lines = ['【アカウントプロフィール・発信方針】', profileText];
  if (issues && issues.length) {
    lines.push('', '【前回の出力の問題点（直してください）】');
    issues.forEach(function (i) { lines.push('- ' + i); });
    if (previousSubset && Object.keys(previousSubset).length) {
      lines.push(
        '',
        '【問題のあった項目の前回の出力（JSON）】',
        JSON.stringify(previousSubset),
        '',
        '上の問題点を直した項目だけを提出してください。直す項目は、その項目全体（配列なら全件）を提出し、問題のない項目は省略してください（省略した項目は前回の出力をそのまま使います）。'
      );
    }
  }
  return lines.join('\n');
}

// =====================================================================
// 3-1. テーマの追加生成（手動追加・自動追加）
// =====================================================================
var APPEND_TOOL = {
  name: 'submit_additional_themes',
  description: '既存のテーマと重複・類似しない、追加の共感テーマ・問いかけ話題・検索テーマを提出する（依頼された種類だけ）',
  input_schema: {
    type: 'object',
    properties: {
      empathyThemes: { type: 'array', description: '追加する共感つぶやき用の日常テーマ（各20〜40文字程度の一文）', items: { type: 'string' } },
      questionThemes: { type: 'array', description: '追加する問いかけ投稿用の話題（各20〜40文字程度の一文）', items: { type: 'string' } },
      searchQueries: {
        type: 'array',
        description: '追加する商品検索テーマ',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string', description: '短い日本語のラベル' },
            keyword: { type: 'string', description: '2〜3語の掛け合わせ（半角スペース区切り）' },
            genreId: { type: 'string', description: '任意。楽天ブックスのジャンルID（プロンプトの一覧にあるものだけ。取得元が楽天ブックスのときだけ。自信が無ければ省略）' },
          },
          required: ['label', 'keyword'],
        },
      },
    },
  },
};

var APPEND_KIND_LABELS = {
  empathyThemes: '共感つぶやき用の日常テーマ',
  questionThemes: '問いかけ投稿用の話題（「みんなはどうしてる？」と聞きたくなる話題）',
  searchQueries: '商品検索テーマ',
};

// wants: { empathyThemes?: 件数, questionThemes?: 件数, searchQueries?: 件数 }
function buildAppendSystemPrompt_(o) {
  var wants = o.wants;
  var sq = getSearchQueryRules_(o.productSource);
  if (wants.searchQueries && !sq) throw new Error('searchQueries の生成ルールが未定義の取得元です: ' + JSON.stringify(o.productSource));
  var parts = [
    'あなたはSNS（Threads）アカウントの運営を手伝うアシスタントです。',
    '与えられたアカウントプロフィールと発信者像に沿って、すでにあるテーマと【重複・類似しない】新しいテーマを追加で作り、' + APPEND_TOOL.name + ' ツールで提出します。依頼された種類だけを、依頼された件数だけ提出します（依頼のない種類は空にする）。',
    '',
    '【共通ルール】',
    '- 既存テーマと同じ話題の言い換え・同じ場面の別表現は禁止。場面・悩み・登場人物・時間帯・季節・モノなどの切り口を変える',
    '- 共感テーマ・問いかけ話題は、' + SETTINGS_LIMITS.maxThemeChars + '文字以内の一文（目安は20〜40文字）。商品名・ブランド名・URL・ハッシュタグは入れない',
    '- プロフィールの対象読者・ジャンル・口調の方針から外れない。特定の個人や実在の出来事を断定しない',
    '- 時間帯が決まっている話題（寝かしつけ・夜泣き・朝の支度・登園準備 など）は、その場面が一目でわかる言葉で書く（投稿する時間帯に合うテーマだけを選ぶために使います）。時間帯を問わない話題も混ぜる',
  ];
  if (wants.empathyThemes) parts.push('- 共感テーマ: 日常の「あるある」「前向きな出来事」「ちょっとした悩み」を、ターゲットが自分ごととして感じる場面で書く');
  if (wants.questionThemes) parts.push('- 問いかけ話題: ターゲットが一言で答えられる（二択・やり方・工夫を聞ける）話題にする');
  if (wants.searchQueries) {
    parts.push('', '【検索テーマのルール（取得元: ' + sq.label + '）】', sq.rules.replace(/- 15〜20件。/, '- ').replace(/重複禁止/, '既存と重複・類似しないこと'));
  }
  return parts.join('\n');
}

// existing: { empathyThemes: string[], questionThemes: string[], searchQueries: [{label, keyword}] }
function buildAppendUserPrompt_(o) {
  var lines = ['【アカウントプロフィール・発信方針】', o.profileText, '', '【発信者像】', o.personaSummary, '', '【今回追加してほしい件数】'];
  Object.keys(o.wants).forEach(function (key) {
    lines.push('- ' + key + '（' + APPEND_KIND_LABELS[key] + '）: ' + o.wants[key] + '件');
  });
  lines.push('', '【すでにあるテーマ（これらと重複・類似しないこと）】');
  Object.keys(o.wants).forEach(function (key) {
    var list = (o.existing && o.existing[key]) || [];
    lines.push('■ ' + key + '（' + list.length + '件）');
    list.forEach(function (it) { lines.push('- ' + (typeof it === 'string' ? it : it.label + ' / ' + it.keyword)); });
  });
  if (o.issues && o.issues.length) {
    lines.push('', '【前回の出力の問題点（直して、足りない分を新しく出してください）】');
    o.issues.forEach(function (i) { lines.push('- ' + i); });
  }
  return lines.join('\n');
}

// =====================================================================
// 3-2. プロンプト：商品のベスト1選出
// =====================================================================
function buildBestPickSystemPrompt_(o) {
  var lines = [
    'あなたは、Threadsアカウントの商品紹介を担当する編集者です。',
    '渡された候補リストから、このアカウントのフォロワーが思わずタップしたくなる、親しみやすく実用的な商品を【1つだけ】選び、' + BEST_PICK_TOOL.name + ' ツールで提出してください。',
    '',
    '【アカウントのターゲット・発信軸（ペルソナ）】',
    o.persona,
  ];
  if (o.profileText) lines.push('', '【アカウントのプロフィール・補足設定】', o.profileText);
  lines.push(
    '',
    '【選定基準】',
    '- ターゲット層・年齢層・生活シーン・関心にドンピシャで合う商品を選ぶ。ペルソナ・プロフィールに書かれた対象（年齢・立場・状況・目的など）とズレているものは選ばない',
    '- 除外する: ターゲットにとって難しすぎる・専門的すぎる商品（論文調の解説書、専門職向けなど。ただしターゲット自身がそのレベルを求めるジャンルなら除外しない）、ターゲットの年齢・状況・関心とズレた商品、ターゲットが自分ごととして手に取る場面を想像しにくい商品、補足設定で避けるとされた商品',
    '- 優先する: 実用性・具体性があり、SNSの日常投稿から自然に紹介しやすい商品。ターゲットの生活・関心にとって「今日から使える・試せる・楽しめる」と一目で分かるもの（例: 入門・実践・図解・手軽に始められる、といった特徴。実際に何を優先するかは上のペルソナ・プロフィールのジャンルに合わせて決める）',
    '- 判断材料は候補のタイトル・著者・価格・説明の冒頭だけ。書かれていない内容を想像で補わない',
    '- 複数が合うときは、タイトルや説明から「手に取った場面」が具体的に思い浮かぶ、親しみやすいものを選ぶ',
    '- ターゲットに合う商品が1つも無いときは、無理に選ばず selectedIndex を -1 にする（別の検索条件で探し直す）'
  );
  return lines.join('\n');
}

function formatYen_(price) {
  var n = Number(price);
  if (price === '' || price === null || price === undefined || !isFinite(n)) return '不明';
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '円';
}

function buildBestPickUserPrompt_(candidates, o) {
  var lines = ['【候補リスト】（[番号] タイトル / 著者・販売店 / 価格 / 説明の冒頭）'];
  candidates.forEach(function (p, i) {
    var caption = String(p.caption || '').replace(/\s+/g, ' ').slice(0, o.captionChars);
    var maker = [p.author, p.shop].filter(Boolean).join(' / ') || '不明';
    lines.push('[' + i + '] ' + p.title + ' / ' + maker + ' / ' + formatYen_(p.price) + ' / ' + (caption || '（説明なし）'));
  });
  lines.push('', '番号は 0〜' + (candidates.length - 1) + '。1つも合わなければ -1 を提出してください。');
  return lines.join('\n');
}

// =====================================================================
// 4. 口調ルール（設定 ENFORCE_CASUAL_TONE に連動）
// =====================================================================
function toneIntro_(what) {
  return getSetting_('ENFORCE_CASUAL_TONE')
    ? 'Threadsに、スマホで打ったような飾らない独り言・つぶやきを' + what + '（口調はペルソナの指定があればそれに従う）。'
    : 'Threadsに、スマホで読みやすい自然な投稿を' + what + '（口調はペルソナ・プロフィールの指定に従う。丁寧語でもよい）。';
}

function toneBullets_() {
  return getSetting_('ENFORCE_CASUAL_TONE')
    ? '- 友だちや自分に向けた口語で書く。「〜だ。〜と思う。」「〜です。〜と思いました。」のような書き言葉・商品説明口調は使わない\n- 文末は「〜してる」「〜なんだけど」「〜かも」「〜ほしい」「〜だよね…」など自然な話し言葉にする'
    : '- 口調はペルソナ・プロフィールの指定に従う（丁寧語・ですます調でもよい）。「〜と思いました」のような硬い書き言葉や、パンフレット的な商品説明口調は使わない\n- 文末は自然な話し言葉にし、広告のような言い回しを避ける';
}

var PERSONA_NOTE = '（上記のペルソナは口調・視点の参考。以下のルールを優先する）';

// =====================================================================
// 5. プロンプト：商品あり投稿（親投稿＋子投稿）
// =====================================================================
// examples: 「例文」シートの商品例文（{scene, stance, pattern, parentText, replyText}）
function renderExamples_(examples, o) {
  var usable = o.claimOwnExperience ? examples : examples.filter(function (e) { return e.stance === 'considering'; });
  if (usable.length === 0) {
    throw new Error(o.label + ' に使える例がありません。メニュー「初期セットアップ → ④ 設定生成」を実行するか、「例文」シートに有効な例を追加してください');
  }
  return usable.slice(0, INTERNAL.MAX_EXAMPLES_IN_PROMPT).map(function (e) { return JSON.stringify(e); }).join('\n\n');
}

function buildProductSystemPrompt_(o) {
  var L = getPostLimits_();
  var claim = o.claimOwnExperience;
  var stanceRule = claim
    ? '- stance は "experience"（体験ベース）か "considering"（検討ベース）のどちらか。商品の内容に合うほうをAIが選ぶ'
    : '- 今回は体験談を書かない設定。stance は必ず "considering"（検討ベース）にする。「読んだ・使った・試した・見た」という、その商品に関する体験は書かない。「楽になった」「変化があった」「試してみた」「使ってみた」「読んでみた」「刺さった」「買ってよかった」のような、その商品を使った結果の断定も使わない。悩みから前向きに着地するパターンの着地は「試してみようかな」「楽になりそう」のように期待で終える';

  return (
    o.persona + '\n' +
    PERSONA_NOTE + '\n' +
    toneIntro_('投稿します') + '\n' +
    'これから渡される商品の「タイトル」と「商品説明」を読み、その商品の内容・テーマに直結する、ペルソナ（想定フォロワー）の日常シーンや悩みを自分で抽出して、投稿を書いてください。\n\n' +
    '【口調】\n' +
    toneBullets_() + '\n' +
    '- 適度に改行して、スマホで読みやすいリズムにする\n' +
    '- 絵文字は全体で1〜' + L.maxEmoji + '個まで（親投稿・子投稿それぞれ' + L.maxEmoji + '個まで）。✨や🎉は使わない\n' +
    '- 「今日のおすすめ」「ぜひチェック」「必見」「絶対」などの宣伝文句、感嘆符の連発は禁止\n' +
    '- 商品説明にない事実（対象・効果・受賞歴・ページ数・話題性など）を断定しない。商品説明が少ない場合は、タイトルから分かるテーマ・ジャンルの範囲で書き、中身を作らない\n\n' +
    '【スタンスの一貫性（最重要）】\n' +
    '親投稿と子投稿の「スタンス・時制」は必ず一致させる。\n' +
    stanceRule + '\n' +
    '- experience（体験ベース）: 親投稿で「使った・読んだ・反応があった」という体験エピソードを書いたら、子投稿も同じ体験ベースの現在形・過去形でつなぐ。「気になってる」「よさそう」「候補」など未購入の表現は混ぜない\n' +
    '- considering（検討ベース）: 親投稿で「これから探してる・取り入れたい」という検討エピソードを書いたら、子投稿は「候補にしてるのがこれ👇」「〜なところがよさそう」とつなぐ。「読んでる」「使ってる」「リピート」など体験の表現は混ぜない\n' +
    '- どのパターンでも considering の場合は、親投稿の最後は、これから探す・取り入れたい気持ちにつなげる\n\n' +
    '【scene（抽出したシーン）】\n' +
    '- 商品のテーマに直結する日常シーン・悩みを、短い一文で書く\n\n' +
    '【parentText（親投稿）】\n' +
    '- ' + L.targetMin + '〜' + L.targetMax + '文字程度（空行は数えない）\n' +
    '- 意味のまとまりごとに空行（改行2つ）を' + L.blankLinesMin + '〜' + L.blankLinesMax + '箇所入れて、スマホで読みやすくする\n' +
    '- 商品名・価格・URLは書かない。商品のテーマ・ジャンルには自然に触れてよい\n' +
    '- 暗く重たいだけの終わり方は禁止\n' +
    patternPromptLines_('product', '商品の内容') +
    '  - 悩み・課題から入るパターンは、後半で前向きに着地させる（experience なら「少し楽になった・変化があった」、considering なら「試してみようかな」「少し楽になりそう」）\n\n' +
    '【replyText（子投稿）】\n' +
    '- 親投稿のテーマ・スタンスを受けた、1〜2行（40〜90文字程度）のリアルな一言にする\n' +
    '- 商品のあらすじ要約・機能説明はしない。ターゲットの具体的な場面や反応に触れる（experience なら実際の様子、considering なら「〜してくれそう」「〜できそう」という期待）\n' +
    '- リンクへ自然に促す言い回しを含めてよい（末尾の👇は任意）\n' +
    '- 書き出しは毎回変える。「ちなみにうちで気になってるのがこれ👇」のような同じ定型句を使い回さない。親投稿の流れに合う言い回しにする\n' +
    '  - experience の例: 「使ってるのはこれ👇」「何度もリピートしてるやつ👇」\n' +
    '  - considering の例: 「候補にしてるのがこれ👇」「探してて見つけたのがこれ👇」\n' +
    '- パンフレット的な商品説明・スペック説明は禁止（商品名と書影はリンクのカードに自動で出るので書かない）\n' +
    '- 商品名・URLは書かない（コメントのあとに空行を入れて、URLと注記をシステム側が付ける）\n\n' +
    ENDING_SYSTEM_NOTE + '\n\n' +
    '【良い出力の例】（この温度感・改行リズム・スタンスの一貫性を真似する。文面そのものや題材、例の締め方はコピーしない）\n\n' +
    renderExamples_(o.examples, { claimOwnExperience: claim, label: '「例文」シートの商品例文' }) + '\n\n' +
    '【出力形式】\n' +
    'submit_post ツールで提出する。ツールが使えない場合は、次のJSONのみを出力する。改行は文字列内の\\n で表す。\n' +
    '{"scene": "...", "stance": "considering", "pattern": "A", "parentText": "...", "replyText": "..."}'
  );
}

function buildProductUserPrompt_(product, issues, recentOpeners, recentScenes, endingBlock) {
  var caption = String(product.caption || '').replace(/\s+/g, ' ').slice(0, INTERNAL.PRODUCT_CAPTION_MAX_CHARS);
  var lines = [
    '【商品（内容・テーマの把握用。親投稿には商品名を出さない）】',
    'タイトル: ' + product.title,
    product.author ? '著者・アーティスト等: ' + product.author : null,
    product.source === 'travel' ? '種類: 宿泊施設（楽天トラベル）' + (product.shop ? ' / 所在地: ' + product.shop : '') + '。宿泊料金・空室・設備・口コミの内容は断定しない（変動する・未確認のため）。親投稿には施設名・料金を出さず、旅の悩みや気持ちに沿って書く' : null,
    caption ? '商品説明: ' + caption : '商品説明: （なし。タイトルから分かる範囲だけで書く）',
  ].filter(function (l) { return l !== null; });
  var tb = buildTimeBlock_();
  if (tb) lines.push('', tb);
  if (endingBlock) lines.push('', endingBlock);
  if (recentOpeners && recentOpeners.length) {
    lines.push('', '【子投稿の書き出し：最近使ったものは避ける】');
    recentOpeners.forEach(function (o) { lines.push('- ' + o); });
  }
  if (recentScenes && recentScenes.length) {
    lines.push('', '【最近使ったシーン・切り口：商品の内容に沿う範囲で、これらと違う場面を選ぶ】');
    recentScenes.forEach(function (c) { lines.push('- ' + c); });
  }
  if (issues && issues.length) {
    lines.push('', '【前回の出力の問題点（直してください）】');
    issues.forEach(function (i) { lines.push('- ' + i); });
  }
  return lines.join('\n');
}

// 共感・商品あり共通: 締め方（オチ）の偏りを防ぐための注意。具体的な型の指定はユーザーメッセージ側（Endings.gs）
var ENDING_SYSTEM_NOTE =
  '【締め方（オチ）について】\n' +
  '- 毎回「まあいっか」「完璧じゃなくていい」「神経質にならなくていい」のような割り切り・気楽な締めに逃げない。締め方は、ユーザーメッセージで指定される「オチの型」に従う\n' +
  '- 型の種類: 割り切り・気楽／ちょっとした工夫・ルール化／意外な気づき・成長実感／ほっこり・救われる／次の行動への切り替え／クスッと笑い・愛おしさ。指定が無いときは、直近と違う型を選ぶ\n' +
  '- 指定の型で締めるために、最後の1〜2文の展開を変える。前半の悩み・場面の描き方は変えなくてよい';

// =====================================================================
// 6. プロンプト：共感つぶやき
// =====================================================================
function buildEmpathySystemPrompt_(o) {
  var L = getPostLimits_();
  return (
    o.persona + '\n' +
    PERSONA_NOTE + '\n' +
    toneIntro_('1本投稿します') + '\n' +
    '指定された日常テーマについて、共感・あるある・前向きなつぶやきを書いてください。\n\n' +
    '【口調】\n' +
    toneBullets_() + '\n' +
    '- 絵文字は0〜' + L.maxEmoji + '個まで。✨や🎉は使わない\n' +
    '- 「今日のおすすめ」「〜ですよね！」「ぜひチェック」「必見」などの宣伝文句、感嘆符の連発は禁止\n' +
    '- 商品名・ブランド名・URL・ハッシュタグは書かない\n\n' +
    '【構成】\n' +
    '- ' + L.targetMin + '〜' + L.targetMax + '文字程度（空行は数えない）\n' +
    '- 意味のまとまりごとに空行（改行2つ）を' + L.blankLinesMin + '〜' + L.blankLinesMax + '箇所入れて、スマホで読みやすくする\n' +
    '- 暗く重たいだけの終わり方は禁止\n' +
    patternPromptLines_('empathy', 'テーマ') +
    '  - 悩みから入って前向きに着地するパターンの着地のしかたは、ユーザーメッセージで「オチの型」が指定されていればそれに従う。指定が無いときも「まあいっか」「完璧じゃなくていい」系の割り切りばかりにしない\n\n' +
    ENDING_SYSTEM_NOTE + '\n\n' +
    '【良い出力の例】（この温度感と改行リズムを真似する。文面そのものや題材はコピーしない。例の締め方そのものも真似しない）\n\n' +
    o.examples.slice(0, INTERNAL.MAX_EXAMPLES_IN_PROMPT).map(function (e) { return JSON.stringify(e); }).join('\n\n') + '\n\n' +
    '【出力形式】\n' +
    'submit_tweet ツールで提出する。ツールが使えない場合は、次のJSONのみを出力する。改行は文字列内の\\n で表す。\n' +
    '{"scene": "...", "pattern": "A", "text": "..."}'
  );
}

function buildEmpathyUserPrompt_(theme, issues, recentScenes, endingBlock) {
  var lines = ['【今回の日常テーマ】' + theme];
  var tb = buildTimeBlock_();
  if (tb) lines.push('', tb);
  if (endingBlock) lines.push('', endingBlock);
  if (recentScenes && recentScenes.length) {
    lines.push('', '【最近使ったシーン・切り口：これらと違う場面・書き出しにする】');
    recentScenes.forEach(function (c) { lines.push('- ' + c); });
  }
  if (issues && issues.length) {
    lines.push('', '【前回の出力の問題点（直してください）】');
    issues.forEach(function (i) { lines.push('- ' + i); });
  }
  return lines.join('\n');
}

// =====================================================================
// 7. プロンプト：問いかけ投稿
// =====================================================================
var QUESTION_TONE_CASUAL =
  '【口調：前半と後半で切り替える（最重要）】\n' +
  '- 前半（自分の日常・状況の共有）: スマホで打ったような飾らない独り言口調（タメ口）。「〜してる」「〜なんだけど」「〜かも」「〜だよね…」など自然な話し言葉。「〜だ。〜と思う。」「〜と思いました。」のような書き言葉は使わない\n' +
  '- 後半（最後の一文＝フォロワーへの問いかけ）: 初見の人も返信しやすいよう、柔らかい敬語にする。\n' +
  '  - 例: 「〜ですか？」「〜してますか？」「〜ありますか？」「〜教えてほしいです🙏」「〜聞いてみたいです☺️」\n' +
  '  - 呼びかけにタメ口は使わない（NG: 「〜どんなとき？」「〜してる？」「みんなはどっち？」 → OK: 「〜どんなときですか？」「〜してますか？」「みんなはどちらですか？」）\n' +
  '  - 堅すぎる敬語（「〜でございますか」「〜いただけますでしょうか」）や、思いました調は使わない\n' +
  '- 宣伝文句（「今日のおすすめ」「ぜひチェック」「必見」など）、感嘆符の連発は禁止。商品名・ブランド名・URL・ハッシュタグは書かない';

var QUESTION_TONE_POLITE =
  '【口調（最重要）】\n' +
  '- 全体をペルソナ・プロフィールの口調（丁寧語・ですます調でもよい）で書く。「〜と思いました」のような硬い書き言葉は使わない\n' +
  '- 後半（最後の一文＝フォロワーへの問いかけ）: 初見の人も返信しやすい、柔らかい表現にする（例: 「〜ですか？」「〜してますか？」「〜ありますか？」「〜教えてほしいです🙏」）。堅すぎる敬語（「〜でございますか」「〜いただけますでしょうか」）は使わない\n' +
  '- 宣伝文句（「今日のおすすめ」「ぜひチェック」「必見」など）、感嘆符の連発は禁止。商品名・ブランド名・URL・ハッシュタグは書かない';

function buildQuestionSystemPrompt_(o) {
  var L = getPostLimits_();
  var casual = getSetting_('ENFORCE_CASUAL_TONE');
  return (
    o.persona + '\n' +
    PERSONA_NOTE + '\n' +
    'Threadsに、フォロワーが思わず返信したくなる「問いかけ」の投稿を1本書きます。\n' +
    '指定された話題について、自分の状況・気持ちを一言添えたうえで、最後にフォロワーへの質問を投げて、コメント欄での会話を生んでください。\n' +
    (casual
      ? '投稿は「前半＝自分の独り言（タメ口）」「後半＝フォロワーへの問いかけ（柔らかい敬語）」の2段構成にします。'
      : '投稿は「前半＝自分の状況の共有」「後半＝フォロワーへの問いかけ（柔らかい表現）」の2段構成にします。') + '\n\n' +
    (casual ? QUESTION_TONE_CASUAL : QUESTION_TONE_POLITE) + '\n\n' +
    '【返信のハードルを下げる】\n' +
    '- 抽象的な質問だけで終わらせない。「うちは〇〇なんだけど、みなさんは〜ですか？」のように、自分の具体例や2択を軽く添えて、1秒で返信を思いつける聞き方にする\n' +
    '- 一言・選択肢・数字で答えられる質問にして、長文の回答を求めない\n' +
    '- 質問は1つだけ。2つ以上並べない\n' +
    '- 「コメントください」「いいね・フォローして」「拡散して」のような依頼文は書かない。正解を押しつけたり、特定の人・やり方を否定したり、対立を煽る書き方はしない。誰が答えても否定されない空気にする\n\n' +
    '【絵文字】\n' +
    '- アカウントの雰囲気に合う絵文字（例: ☺️🙏🔥💪☕️😂 など。ペルソナ・プロフィールのジャンルに合うものを選ぶ）を、文末や感情の乗る箇所に1〜' + L.maxEmoji + '個、自然に入れる（0個は不可・' + L.maxEmoji + '個まで）。✨や🎉は使わない\n\n' +
    '【呼び方の自然さ】\n' +
    '- 自分の家族・身内・仲間など身近な人を、他人行儀な言葉で書かない（例: 自分の家族を「ご家族」「ご主人」のように他人行儀に書く。ペルソナ・プロフィールの立場や年齢に合った、自分ごとの自然な呼び方にする）。フォロワーに聞くときも「みなさんは」「みんなは」と自然に呼びかける\n\n' +
    '【構成】\n' +
    '- ' + L.targetMin + '〜' + L.targetMax + '文字程度（空行は数えない）\n' +
    '- 前半: 話題に関する自分の状況・ちょっとした悩みや迷いを、具体例つきで1〜2文\n' +
    '- 最後の一文: フォロワーへの問いかけ（柔らかい敬語）。原則として疑問符（？）で終える（絵文字が続いてもよい）。「教えてほしいです🙏」のようなお願い形で終えてもよいが、聞きたいことが一文で伝わるようにする\n' +
    '- 意味のまとまりごとに空行（改行2つ）を' + L.blankLinesMin + '〜' + L.blankLinesMax + '箇所入れて、スマホで読みやすくする。問いかけの一文は、空行のあとの最後の行に独立させる\n' +
    patternPromptLines_('question', '話題') + '\n' +
    '【良い出力の例】（この温度感・口調の切り替え・改行リズムを真似する。文面そのものや題材はコピーしない）\n\n' +
    o.examples.slice(0, INTERNAL.MAX_EXAMPLES_IN_PROMPT).map(function (e) { return JSON.stringify(e); }).join('\n\n') + '\n\n' +
    '【出力形式】\n' +
    'submit_question ツールで提出する。ツールが使えない場合は、次のJSONのみを出力する。改行は文字列内の\\n で表す。\n' +
    '{"scene": "...", "pattern": "A", "text": "..."}'
  );
}

function buildQuestionUserPrompt_(theme, issues, recentScenes) {
  var lines = ['【今回の話題】' + theme];
  var tb = buildTimeBlock_();
  if (tb) lines.push('', tb);
  if (recentScenes && recentScenes.length) {
    lines.push('', '【最近使ったシーン・切り口：これらと違う場面・聞き方にする】');
    recentScenes.forEach(function (c) { lines.push('- ' + c); });
  }
  if (issues && issues.length) {
    lines.push('', '【前回の出力の問題点（直してください）】');
    issues.forEach(function (i) { lines.push('- ' + i); });
  }
  return lines.join('\n');
}
