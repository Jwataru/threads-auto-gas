/**
 * Generator.gs
 * プロフィールから「ペルソナ・検索テーマ・共感テーマ・問いかけテーマ・例文」を AI で作り、シートに保存する。
 * Node.js版 generate_settings.mjs（設定生成・テーマの追加生成・自動追加・生成済み設定の読み込み）の移植。
 *
 * GAS向けの変更点:
 *  - 1回の fetch は60秒が上限のため、生成を2回に分ける
 *      ① ペルソナ＋例文（part='persona'） ② テーマ（part='themes'）
 *  - 保存先は generated_settings.json ではなく「生成設定」「テーマ管理」「例文」シート
 *  - 再生成しても、手入力した行（追加元＝手動）は消さない。入れ替わるのは AI が作った行（追加元＝初期生成／自動追加）だけ
 */

var SOURCE_INITIAL = '初期生成';
var SOURCE_APPENDED = '自動追加';
var SOURCE_MANUAL = '手動';

function tokenLimitError_(label) {
  var err = new Error('出力が上限（max_tokens）に達して途中で切れました（' + label + '）。無駄な再課金を避けるため、やり直しはしません。もう一度実行してください');
  err.isTokenLimit = true;
  return err;
}

// =====================================================================
// 1. 正規化・検証
// =====================================================================
function normalizeThemeList_(arr) {
  var seen = {};
  var out = [];
  (Array.isArray(arr) ? arr : []).forEach(function (t) {
    if (typeof t !== 'string') return;
    var s = t.trim();
    if (s && !seen[s]) {
      seen[s] = true;
      out.push(s);
    }
  });
  return out;
}

function normalizeThemesPart_(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('設定オブジェクトではありません');
  var source = getSetting_('PRODUCT_SOURCE');
  var seen = {};
  var searchQueries = [];
  (Array.isArray(obj.searchQueries) ? obj.searchQueries : []).forEach(function (q) {
    var keyword = q && typeof q.keyword === 'string' ? q.keyword.trim() : '';
    if (!keyword || seen[keyword]) return;
    seen[keyword] = true;
    var item = { label: typeof q.label === 'string' && q.label.trim() ? q.label.trim() : keyword, keyword: keyword };
    var genreId = source === 'books' ? sanitizeBooksGenreId_(q.genreId) : undefined; // 楽天ブックスのときだけ。カタログに無いIDは破棄
    if (genreId) item.genreId = genreId;
    searchQueries.push(item);
  });
  return {
    searchQueries: searchQueries.slice(0, SETTINGS_LIMITS.maxQueries),
    empathyThemes: normalizeThemeList_(obj.empathyThemes).slice(0, SETTINGS_LIMITS.maxThemes),
    questionThemes: normalizeThemeList_(obj.questionThemes).slice(0, SETTINGS_LIMITS.maxThemes),
  };
}

function normalizePersonaPart_(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('設定オブジェクトではありません');
  var s = function (v) { return typeof v === 'string' ? unescapeNewlines_(v) : ''; };
  var pat = function (v) { return PATTERN_LETTERS.indexOf(v) !== -1 ? v : ''; };
  return {
    personaSummary: typeof obj.personaSummary === 'string' ? obj.personaSummary.trim() : '',
    productExamples: (Array.isArray(obj.productExamples) ? obj.productExamples : []).map(function (e) {
      return {
        scene: s(e && e.scene),
        stance: e && (e.stance === 'experience' || e.stance === 'considering') ? e.stance : '',
        pattern: pat(e && e.pattern),
        parentText: s(e && e.parentText),
        replyText: s(e && e.replyText),
      };
    }),
    empathyExamples: (Array.isArray(obj.empathyExamples) ? obj.empathyExamples : []).map(function (e) {
      return { scene: s(e && e.scene), pattern: pat(e && e.pattern), text: s(e && e.text) };
    }),
    questionExamples: (Array.isArray(obj.questionExamples) ? obj.questionExamples : []).map(function (e) {
      return { scene: s(e && e.scene), pattern: pat(e && e.pattern), text: s(e && e.text) };
    }),
  };
}

function validatePersona_(personaSummary) {
  var L = SETTINGS_LIMITS;
  var issues = [];
  var len = charLen_(personaSummary);
  if (len < L.personaMinChars || len > L.personaMaxChars) {
    issues.push('personaSummary の長さが範囲外です（' + len + '文字）。' + L.personaMinChars + '〜' + L.personaMaxChars + '文字にしてください');
  }
  var exp = personaSummary.match(L.personaExperiencePattern);
  if (exp) issues.push('personaSummary に体験談を促す表現「' + exp[0] + '」があります。体験を装う指示は入れないでください');
  return issues;
}

// Few-shot 例が、実際の投稿に課すルール（禁止表現・文字数・体験談など）を破っていないか確認する
// claimOverride: 省略すると、渡された例文に体験の言い回しがあるかで決める。false を渡すと検討ベース固定（設定の生成時）
function validateExamples_(productExamples, empathyExamples, questionExamples, claimOverride) {
  var P = COPY_PATTERNS;
  var L = getPostLimits_();
  var claim = typeof claimOverride === 'boolean' ? claimOverride : productExamples.some(function (e) { return e.stance === 'experience'; });
  var casual = getSetting_('ENFORCE_CASUAL_TONE');
  var banned = getSetting_('BANNED_PHRASES');
  var defs = loadPatternDefs_();
  var letters = function (kind) { return Object.keys(defs[kind]).sort(); };
  var issues = [];
  var soft = []; // 注意レベル（最終試行でも直らなければ警告つきで保存を許す）

  var pushSoft = function (msg) { issues.push(msg); soft.push(msg); };
  var check = function (name, text, hardMax) {
    if (!text) {
      issues.push(name + ' が空です');
      return;
    }
    var hit = banned.filter(function (w) { return text.indexOf(w) !== -1; });
    if (hit.length) issues.push(name + ' に禁止表現「' + hit.join(', ') + '」があります');
    if (P.url.test(text)) issues.push(name + ' にURLが含まれています');
    if (P.hashtag.test(text)) issues.push(name + ' にハッシュタグが含まれています');
    if (countEmoji_(text) > L.maxEmoji) issues.push(name + ' の絵文字が多すぎます（' + L.maxEmoji + '個まで）');
    if (charLen_(text.replace(/\s+/g, '')) > hardMax) issues.push(name + ' が長すぎます');
  };

  var needStances = claim ? ['experience', 'considering'] : ['considering'];
  var usable = productExamples.filter(function (e) { return needStances.indexOf(e.stance) !== -1; });
  var has = function (arr, p) { return arr.some(function (e) { return e.pattern === p; }); };
  var lackOf = function (arr, kind) { return letters(kind).filter(function (p) { return !has(arr, p); }); };
  if (usable.length < letters('product').length) issues.push('productExamples が足りません（' + needStances.join('/') + ' で ' + letters('product').length + ' 件以上）');
  if (lackOf(usable, 'product').length) issues.push('productExamples にパターン' + letters('product').join('・') + 'を1件ずつ含めてください（足りない: ' + lackOf(usable, 'product').join('・') + '）');
  productExamples.forEach(function (e, i) {
    if (!claim && e.stance === 'experience') issues.push('productExamples[' + i + '] は体験ベースです。検討ベース（considering）だけにしてください');
    check('productExamples[' + i + '].parentText', e.parentText, L.hardMax);
    check('productExamples[' + i + '].replyText', e.replyText, 160);
    if (!claim) {
      var m = (e.parentText + '\n' + e.replyText).match(P.experienceClaim);
      if (m) issues.push('productExamples[' + i + '] に使用体験の断定「' + m[0] + '」があります');
      var m3 = e.replyText.match(P.experienceInReply);
      if (m3) issues.push('productExamples[' + i + '] の子投稿に体験の表現「' + m3[0] + '」があります（検討ベースにしてください）');
    }
  });

  if (empathyExamples.length < letters('empathy').length) issues.push('empathyExamples が足りません（' + letters('empathy').length + ' 件以上）');
  if (lackOf(empathyExamples, 'empathy').length) issues.push('empathyExamples にパターン' + letters('empathy').join('・') + 'を1件ずつ含めてください（足りない: ' + lackOf(empathyExamples, 'empathy').join('・') + '）');
  empathyExamples.forEach(function (e, i) { check('empathyExamples[' + i + '].text', e.text, L.hardMax); });

  if (questionExamples.length < letters('question').length) issues.push('questionExamples が足りません（' + letters('question').length + ' 件以上）');
  if (lackOf(questionExamples, 'question').length) issues.push('questionExamples にパターン' + letters('question').join('・') + 'を1件ずつ含めてください（足りない: ' + lackOf(questionExamples, 'question').join('・') + '）');
  questionExamples.forEach(function (e, i) {
    var name = 'questionExamples[' + i + '].text';
    check(name, e.text, L.hardMax);
    var parts = splitQuestionParts_(e.text);
    if (e.text && !P.questionOrAsk.test(parts.ask)) issues.push(name + ' の最後の行が質問（？）やお願い（教えてほしいです🙏）になっていません');
    if (e.text && countEmoji_(e.text) === 0) pushSoft(name + ' にアカウントの雰囲気に合う絵文字（☺️🙏🔥💪 など）を1〜' + L.maxEmoji + '個入れてください');
    if (P.formalFamilyTerms.test(e.text)) pushSoft(name + ' に「お子さん」「子たち」など、自分の家族・身内への他人行儀な呼び方があります。自分ごととして自然な表現にしてください');
    if (casual) {
      if (P.politeSoft.test(parts.body)) pushSoft(name + ' の前半に「です・ます」調があります。前半はタメ口の独り言にしてください');
      if (parts.ask && P.questionOrAsk.test(parts.ask) && !P.politeAsk.test(parts.ask)) pushSoft(name + ' の最後の問いかけがタメ口です。柔らかい敬語（〜ですか？／〜教えてほしいです🙏）にしてください');
    }
  });
  issues.soft = soft;
  return issues;
}

function validatePersonaPart_(s) {
  var ex = validateExamples_(s.productExamples, s.empathyExamples, s.questionExamples, false);
  var all = validatePersona_(s.personaSummary).concat(ex);
  all.soft = ex.soft || [];
  return all;
}

function validateThemesPart_(s) {
  var L = SETTINGS_LIMITS;
  var issues = [];
  if (s.searchQueries.length < L.minQueries) issues.push('searchQueries が少なすぎます（' + s.searchQueries.length + '件）。' + L.minQueries + '件以上にしてください');
  var longKw = s.searchQueries.filter(function (q) { return charLen_(q.keyword) > L.maxKeywordChars; });
  var broadKw = s.searchQueries.filter(function (q) { return isBroadKeyword_(q.keyword); });
  if (broadKw.length) {
    issues.push('keyword が広すぎます（1語だけ・一般語だけは不可）。ターゲット層・ジャンルが特定できる語と品目・テーマ語を掛け合わせた2〜3語にしてください: ' + broadKw.map(function (q) { return q.keyword; }).join(' / '));
  }
  if (longKw.length) issues.push('keyword が長すぎます（' + L.maxKeywordChars + '文字以内、2〜3語に）: ' + longKw.map(function (q) { return q.keyword; }).join(' / '));
  if (s.empathyThemes.length < L.minThemes) issues.push('empathyThemes が少なすぎます（' + s.empathyThemes.length + '件）。' + L.minThemes + '件以上にしてください');
  if (s.empathyThemes.some(function (t) { return charLen_(t) > L.maxThemeChars; })) issues.push('empathyThemes に長すぎる項目があります（' + L.maxThemeChars + '文字以内の一文に）');
  if (s.questionThemes.length < L.minThemes) issues.push('questionThemes が少なすぎます（' + s.questionThemes.length + '件）。' + L.minThemes + '件以上にしてください');
  if (s.questionThemes.some(function (t) { return charLen_(t) > L.maxThemeChars; })) issues.push('questionThemes に長すぎる項目があります（' + L.maxThemeChars + '文字以内の一文に）');
  return issues;
}

// 問いかけ例に絵文字が1つも無い場合だけ、文末に1つ足す（AIが何度やり直しても入れ忘れるときの安全策）
function autoFixQuestionEmoji_(s) {
  var emojis = getSetting_('QUESTION_FALLBACK_EMOJIS');
  if (!emojis.length) return s;
  s.questionExamples.forEach(function (e, i) {
    if (!e.text || /\p{Extended_Pictographic}/u.test(e.text)) return;
    e.text = e.text.replace(/\s+$/, '') + emojis[i % emojis.length];
    logWarn_('  [自動補正] questionExamples[' + i + '].text の末尾に絵文字を追加しました');
  });
  return s;
}

// 広すぎる検索キーワードを取り除く（取り除いても minQueries 件以上残る場合だけ）
function dropBroadQueries_(s) {
  var kept = s.searchQueries.filter(function (q) { return !isBroadKeyword_(q.keyword); });
  var dropped = s.searchQueries.filter(function (q) { return isBroadKeyword_(q.keyword); });
  if (dropped.length && kept.length >= SETTINGS_LIMITS.minQueries) {
    logWarn_('  [自動補正] 広すぎる検索キーワードを ' + dropped.length + ' 件除外しました: ' + dropped.map(function (q) { return q.keyword; }).join(' / '));
    s.searchQueries = kept;
  }
  return s;
}

var ISSUE_KEY_PATTERNS = [
  ['personaSummary', /personaSummary/],
  ['searchQueries', /searchQueries|keyword/],
  ['empathyThemes', /empathyThemes/],
  ['questionThemes', /questionThemes/],
  ['productExamples', /productExamples/],
  ['empathyExamples', /empathyExamples/],
  ['questionExamples', /questionExamples/],
];

// 検証で出た問題点が、どの項目のものか。1つでも項目を特定できない問題があれば null（＝全体をやり直す）
function affectedKeys_(issues) {
  var keys = [];
  for (var i = 0; i < issues.length; i++) {
    var hit = ISSUE_KEY_PATTERNS.filter(function (p) { return p[1].test(issues[i]); }).map(function (p) { return p[0]; });
    if (hit.length === 0) return null;
    hit.forEach(function (k) { if (keys.indexOf(k) === -1) keys.push(k); });
  }
  return keys.length ? keys : null;
}

function isProvided_(v) {
  return Array.isArray(v) ? v.length > 0 : typeof v === 'string' ? v.trim() !== '' : v !== null && v !== undefined;
}

// =====================================================================
// 2. 生成（Claude API）
// =====================================================================
// part: 'persona' | 'themes'。戻り値: 検証済みの { ... }（その部分の項目）
function generateSettingsPart_(part, profileText) {
  var partKeys = part === 'themes' ? ['searchQueries', 'empathyThemes', 'questionThemes'] : ['personaSummary', 'productExamples', 'empathyExamples', 'questionExamples'];
  var maxTokens = part === 'themes' ? INTERNAL.CLAUDE_MAX_TOKENS_SETTINGS_THEMES : INTERNAL.CLAUDE_MAX_TOKENS_SETTINGS_PERSONA;
  var label = part === 'themes' ? 'テーマの生成' : 'ペルソナ・例文の生成';
  var system = buildSettingsSystemPrompt_({
    part: part,
    claimOwnExperience: false, // 生成する例文は、検討ベース固定（体験談を使いたい人は、自分で体験の例文を足す）
    examplesPerKind: INTERNAL.EXAMPLES_PER_KIND,
    postLimits: getPostLimits_(),
    productSource: getSetting_('PRODUCT_SOURCE'),
  });
  var maxAttempts = INTERNAL.SETTINGS_MAX_ATTEMPTS;
  var issues = [];
  var previous = null;
  var partialKeys = null;

  for (var attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      var previousSubset = null;
      if (partialKeys && previous) {
        previousSubset = {};
        partialKeys.forEach(function (k) { previousSubset[k] = previous[k]; });
      }
      var res = callClaude_({
        label: 'Claude ' + label,
        system: system,
        tool: buildSettingsTool_({ part: part, partial: !!previousSubset }),
        user: buildSettingsUserPrompt_(profileText, issues, previousSubset),
        maxTokens: maxTokens,
      });
      if (res.stopReason === 'max_tokens') throw tokenLimitError_(label);

      // 提出されなかった項目は前回の値を使う
      var merged = {};
      partKeys.forEach(function (k) {
        merged[k] = isProvided_(res.input[k]) ? res.input[k] : previous ? previous[k] : undefined;
      });
      var settings = part === 'themes' ? dropBroadQueries_(normalizeThemesPart_(merged)) : autoFixQuestionEmoji_(normalizePersonaPart_(merged));
      previous = settings;
      issues = part === 'themes' ? validateThemesPart_(settings) : validatePersonaPart_(settings);
      if (issues.length === 0) return settings;
      // 最終試行で「注意レベル」の指摘だけが残った場合は、警告つきで採用する（例文シートで手直しできる）
      var hardIssues = issues.filter(function (x) { return !issues.soft || issues.soft.indexOf(x) === -1; });
      if (attempt === maxAttempts && hardIssues.length === 0) {
        logWarn_('  ' + label + 'に軽微な指摘が残りましたが、そのまま採用します（「例文」シートで手直しできます）: ' + issues.join(' / '));
        return settings;
      }
      partialKeys = affectedKeys_(issues);
      logWarn_('  ' + label + 'に問題あり（' + attempt + '/' + maxAttempts + '）: ' + issues.join(' / '));
    } catch (e) {
      if (e.isTokenLimit) throw e;
      partialKeys = null;
      issues = ['前回の出力を解釈できませんでした（' + e.message + '）。依頼された項目をすべて提出してください'];
      logWarn_('  ' + label + 'に失敗（' + attempt + '/' + maxAttempts + '）: ' + e.message);
    }
  }
  throw new Error(label + 'に失敗しました（何も保存していません）。もう一度実行してください。それでも直らない場合は、プロフィールの内容を見直してみてください');
}

// プロフィールが前回の生成から変わっていなければ、既存のペルソナ・例文を再利用して、テーマだけを作り直す（API料金の節約）
//   戻り値: null（再利用しない）または理由つきの判定結果 { reuse: true }
function canReusePersona_(profileText, fresh) {
  if (fresh) return false;
  var kv = readGeneratedKv_();
  if (trimStr_(kv['PROFILE_HASH']) !== hashText_(profileText)) return false;
  if (!trimStr_(kv['PERSONA_SUMMARY'])) return false;
  if (validatePersona_(trimStr_(kv['PERSONA_SUMMARY'])).length) return false;
  var ex = loadExamples_();
  return validateExamples_(
    ex.product.map(function (e) { return { scene: e.scene, stance: e.stance, pattern: e.pattern, parentText: e.parentText, replyText: e.replyText }; }),
    ex.empathy,
    ex.question
  ).length === 0;
}

// 設定の生成（保存はしない）。戻り値: { persona(or null), themes, reusedPersona }
//   persona が null のとき＝既存のペルソナ・例文をそのまま使う
function generateSettingsData_(opts) {
  opts = opts || {};
  var profileText = getProfileText_();
  var core = trimStr_(getSetting_('PROFILE_TEXT')) + trimStr_(getSetting_('PROFILE_SUPPLEMENT'));
  if (charLen_(core) < SETTINGS_LIMITS.minProfileChars) {
    throw new Error('プロフィールが短すぎます（「設定」シートの「プロフィール文」「補足設定」を ' + SETTINGS_LIMITS.minProfileChars + ' 文字以上で書いてください）');
  }
  assertSecrets_(['ANTHROPIC_API_KEY']);

  var reuse = canReusePersona_(profileText, opts.fresh);
  var persona = null;
  if (reuse) {
    logInfo_('プロフィールが前回の生成から変わっていないため、既存のペルソナ・例文を再利用して、テーマだけを作り直します');
  } else {
    logInfo_('ペルソナ・例文を生成します（1/2）');
    persona = generateSettingsPart_('persona', profileText);
  }
  logInfo_('テーマを生成します（' + (reuse ? '1/1' : '2/2') + '）');
  var themes = generateSettingsPart_('themes', profileText);
  return { persona: persona, themes: themes, reusedPersona: reuse, profileText: profileText };
}

// =====================================================================
// 3. 保存（シートへ）
// =====================================================================
function isAiSource_(source) {
  var s = trimStr_(source);
  return s === SOURCE_INITIAL || s === SOURCE_APPENDED;
}

// 生成結果を保存する。AIが作った行は入れ替え、手入力の行（追加元＝手動）は残す
function saveGeneratedSettings_(data) {
  var now = new Date();
  var model = getSetting_('CLAUDE_MODEL');

  // ---- 生成設定（ペルソナ・メタ情報）
  var kv = readGeneratedKv_();
  if (data.persona) {
    writeGeneratedKv_('PERSONA_SUMMARY', data.persona.personaSummary);
  }
  writeGeneratedKv_('PROFILE_HASH', hashText_(data.profileText));
  writeGeneratedKv_('PRODUCT_SOURCE_AT_GENERATION', getSetting_('PRODUCT_SOURCE'));
  writeGeneratedKv_('GENERATED_AT', formatDate_(now));
  writeGeneratedKv_('GENERATED_MODEL', model);

  // ---- テーマ管理（手動の行は残す）
  var themeTable = readTable_(SHEET.themes);
  var keep = themeTable.rows.filter(function (r) { return !isAiSource_(r['追加元']); });
  var fresh = [];
  var add = function (kind, text, keyword, genreId) {
    fresh.push({
      '有効': true,
      '種別': THEME_KIND_LABELS[kind],
      'テーマ／ラベル': text,
      'キーワード（商品検索のみ）': keyword || '',
      'ジャンルID': genreId || '',
      'ソート': '',
      '時間帯': SLOT_AUTO_LABEL,
      '追加元': SOURCE_INITIAL,
      '追加日': now,
    });
  };
  data.themes.searchQueries.forEach(function (q) { add('search', q.label, q.keyword, q.genreId); });
  data.themes.empathyThemes.forEach(function (t) { add('empathy', t); });
  data.themes.questionThemes.forEach(function (t) { add('question', t); });
  rewriteTable_(SHEET.themes, keep.concat(fresh));

  // ---- 例文（ペルソナを作り直したときだけ入れ替える。手動の行は残す）
  if (data.persona) {
    var exTable = readExampleRows_();
    var keepEx = exTable.examples.filter(function (r) { return !isAiSource_(r['追加元']) && str_(r['本文（親投稿・つぶやき）']).trim(); });
    var rows = [];
    data.persona.productExamples.forEach(function (e) {
      rows.push({ '種別': EXAMPLE_KIND_LABELS.product, 'シーン': e.scene, 'パターン': e.pattern, '本文（親投稿・つぶやき）': e.parentText, '子投稿（商品のみ）': e.replyText, '追加元': SOURCE_INITIAL });
    });
    data.persona.empathyExamples.forEach(function (e) {
      rows.push({ '種別': EXAMPLE_KIND_LABELS.empathy, 'シーン': e.scene, 'パターン': e.pattern, '本文（親投稿・つぶやき）': e.text, '子投稿（商品のみ）': '', '追加元': SOURCE_INITIAL });
    });
    data.persona.questionExamples.forEach(function (e) {
      rows.push({ '種別': EXAMPLE_KIND_LABELS.question, 'シーン': e.scene, 'パターン': e.pattern, '本文（親投稿・つぶやき）': e.text, '子投稿（商品のみ）': '', '追加元': SOURCE_INITIAL });
    });
    writeExampleSlots_(keepEx.concat(rows));
  }
  updateThemeUsageColumns_();
  resetSettingsCache_();
}

// 確認ダイアログ用のプレビュー文字列
function buildGeneratePreview_(data) {
  var lines = [];
  if (data.persona) {
    lines.push('■ ペルソナ（' + charLen_(data.persona.personaSummary) + '文字）\n' + truncate_(data.persona.personaSummary, 220));
    var ex = data.persona.questionExamples[0];
    if (ex) lines.push('■ 問いかけ例文\n' + truncate_(ex.text, 140));
  } else {
    lines.push('■ ペルソナ・例文: 既存のものを再利用');
  }
  var t = data.themes;
  lines.push('■ 検索テーマ ' + t.searchQueries.length + '件（例: ' + t.searchQueries.slice(0, 4).map(function (q) { return q.keyword; }).join(' / ') + '）');
  lines.push('■ 共感テーマ ' + t.empathyThemes.length + '件（例: ' + truncate_(t.empathyThemes[0] || '', 40) + '）');
  lines.push('■ 問いかけテーマ ' + t.questionThemes.length + '件（例: ' + truncate_(t.questionThemes[0] || '', 40) + '）');
  return lines.join('\n\n');
}

// =====================================================================
// 4. 生成済み設定の読み込み（投稿処理が使う）
// =====================================================================
// needs: 'product' | 'empathy' | 'question'。足りないものがあれば、何をすればよいかを含むエラー
function loadGeneratedSettings_(need) {
  var regen = 'メニュー「初期セットアップ → ④ 設定生成」を実行してください';
  var kv = readGeneratedKv_();
  var personaSummary = trimStr_(kv['PERSONA_SUMMARY']);
  var themes = loadActiveThemes_();
  var examples = loadExamples_();
  var problems = [];
  if (!personaSummary) problems.push('ペルソナ（「生成設定」シート）');
  if (need === 'product') {
    if (!themes.search.length) problems.push('有効な商品検索テーマ（「テーマ管理」シート）');
    if (!examples.product.length) problems.push('有効な商品の例文（「例文」シート）');
  } else if (need === 'empathy') {
    if (!themes.empathy.length) problems.push('有効な共感テーマ（「テーマ管理」シート）');
    if (!examples.empathy.length) problems.push('有効な共感の例文（「例文」シート）');
  } else if (need === 'question') {
    if (!themes.question.length) problems.push('有効な問いかけテーマ（「テーマ管理」シート）');
    if (!examples.question.length) problems.push('有効な問いかけの例文（「例文」シート）');
  }
  if (problems.length) throw new Error('設定が未作成・不足です: ' + problems.join('、') + '。' + regen);

  // 注意喚起（実行は止めない）
  if (trimStr_(kv['PROFILE_HASH']) && trimStr_(kv['PROFILE_HASH']) !== hashText_(getProfileText_())) {
    logWarn_('⚠ プロフィールが「設定を生成」の後に変更されています。反映するには、メニュー「初期セットアップ → ④ 設定生成」をやり直してください');
  }
  if (need === 'product') {
    var genSource = trimStr_(kv['PRODUCT_SOURCE_AT_GENERATION']) || 'ichiba';
    if (genSource !== getSetting_('PRODUCT_SOURCE')) {
      logWarn_('⚠ 検索テーマは ' + genSource + ' 向けに作られていますが、「商品の取得元」は ' + getSetting_('PRODUCT_SOURCE') + ' です。メニュー「初期セットアップ → ④ 設定生成」をやり直してください');
    }
  }
  return {
    personaSummary: personaSummary,
    searchQueries: themes.search,
    empathyThemes: themes.empathy,
    questionThemes: themes.question,
    productExamples: examples.product,
    empathyExamples: examples.empathy,
    questionExamples: examples.question,
  };
}

// =====================================================================
// 5. テーマの追加生成（手動・自動）
// =====================================================================
// 「類似」とみなす基準（0〜1。文字2連続の一致度）
var SIMILARITY_THRESHOLD = 0.6;

function appendKinds_() {
  return [
    { key: 'empathyThemes', kind: 'empathy', label: '共感テーマ', historyKind: 'empathy', cap: function () { return getSetting_('MAX_THEMES_PER_KIND'); }, capName: '「テーマの保持上限（共感・問いかけ）」' },
    { key: 'questionThemes', kind: 'question', label: '問いかけテーマ', historyKind: 'question', cap: function () { return getSetting_('MAX_THEMES_PER_KIND'); }, capName: '「テーマの保持上限（共感・問いかけ）」' },
    { key: 'searchQueries', kind: 'search', label: '検索テーマ', historyKind: 'product', cap: function () { return getSetting_('MAX_SEARCH_QUERIES'); }, capName: '「検索テーマの保持上限」' },
  ];
}

function squash_(s) {
  return String(s === null || s === undefined ? '' : s).normalize('NFKC').toLowerCase().replace(/[\s。、，．,.!！?？…・~〜ー\-「」『』（）()"'“”]/g, '');
}

function bigrams_(s) {
  var chars = Array.from(s);
  var out = {};
  if (chars.length < 2) {
    chars.forEach(function (c) { out[c] = true; });
    return out;
  }
  for (var i = 0; i < chars.length - 1; i++) out[chars[i] + chars[i + 1]] = true;
  return out;
}

function dice_(a, b) {
  var ka = Object.keys(a);
  var kb = Object.keys(b);
  if (!ka.length || !kb.length) return 0;
  var inter = 0;
  ka.forEach(function (x) { if (b[x]) inter++; });
  return (2 * inter) / (ka.length + kb.length);
}

// 文章テーマが既存のどれかと同じ・類似か。類似する既存テーマを返す（無ければ undefined）
function similarTheme_(text, others) {
  var a = squash_(text);
  var ba = bigrams_(a);
  for (var i = 0; i < others.length; i++) {
    var b = squash_(others[i]);
    if (a === b || dice_(ba, bigrams_(b)) >= SIMILARITY_THRESHOLD) return others[i];
  }
  return undefined;
}

// 検索テーマが既存のどれかと同じ・類似か
function similarQuery_(q, others) {
  var words = function (k) {
    var set = {};
    String(k === null || k === undefined ? '' : k).normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean).forEach(function (w) { set[w] = true; });
    return set;
  };
  var wa = words(q.keyword);
  for (var i = 0; i < others.length; i++) {
    var o = others[i];
    if (squash_(o.keyword) === squash_(q.keyword) || squash_(o.label) === squash_(q.label)) return o;
    var wb = words(o.keyword);
    var inter = Object.keys(wa).filter(function (w) { return wb[w]; }).length;
    var union = Object.keys(wa).concat(Object.keys(wb).filter(function (w) { return !wa[w]; })).length;
    if (union > 0 && inter / union >= SIMILARITY_THRESHOLD) return o;
  }
  return undefined;
}

// 追加が必要な種類の判定。mode: 'auto'（閾値を見る）| 'manual'（上限だけ見る）
//   lists  : { empathyThemes:[...], questionThemes:[...], searchQueries:[...] }（有効なテーマ）
//   totals : { empathyThemes: 行数, ... }（無効も含む行数。上限チェック用）
function evaluateAppend_(o) {
  var targets = [];
  var skips = [];
  var window = getSetting_('RECENT_THEME_WINDOW');
  var threshold = INTERNAL.UNUSED_THEMES_THRESHOLD;
  var batch = INTERNAL.APPEND_BATCH_COUNT;
  var weightKeyOf = { empathyThemes: 'WEIGHT_EMPATHY', questionThemes: 'WEIGHT_QUESTION', searchQueries: 'WEIGHT_PRODUCT' };
  appendKinds_().forEach(function (k) {
    var cap = k.cap();
    var current = o.totals[k.key];
    if (o.mode === 'auto' && k.key === 'searchQueries' && !productAvailable_()) {
      skips.push({ key: k.key, label: k.label, reason: '楽天APIが未設定のため使いません（追加不要）' });
      return;
    }
    if (o.mode === 'auto' && !(Number(getSetting_(weightKeyOf[k.key])) > 0)) {
      skips.push({ key: k.key, label: k.label, reason: '投稿比率が0のため使いません（追加不要）' });
      return;
    }
    if (k.key === 'searchQueries' && o.productSourceMismatch) {
      skips.push({ key: k.key, label: k.label, reason: '既存の検索テーマが別の商品取得元向けのため追加しません（「設定を生成」で作り直してください）' });
      return;
    }
    if (current >= cap) {
      skips.push({ key: k.key, label: k.label, reason: '上限に達しています（' + current + '/' + cap + '件。設定の' + k.capName + '）' });
      return;
    }
    var detail = current + '/' + cap + '件';
    if (o.mode === 'auto') {
      var cu = countUnused_(o.lists[k.key], o.history, k.historyKind, window);
      detail += ' / 直近' + window + '件で未使用 ' + cu.unused + '件（使用済み ' + cu.used + '件）';
      if (cu.unused > threshold) {
        skips.push({ key: k.key, label: k.label, reason: detail + ' → 未使用が閾値（' + threshold + '件）を超えているため不要' });
        return;
      }
      detail += ' ≤ 閾値 ' + threshold + '件';
    }
    targets.push({ key: k.key, label: k.label, want: Math.min(batch, cap - current), current: current, cap: cap, detail: detail });
  });
  return { targets: targets, skips: skips };
}

function callClaudeAppend_(o) {
  var res = callClaude_({
    label: 'Claude テーマ追加',
    system: buildAppendSystemPrompt_({ productSource: getSetting_('PRODUCT_SOURCE'), wants: o.wants }),
    tool: APPEND_TOOL,
    user: buildAppendUserPrompt_(o),
    maxTokens: INTERNAL.CLAUDE_MAX_TOKENS_APPEND,
  });
  if (res.stopReason === 'max_tokens') throw tokenLimitError_('テーマ追加');
  return res.input || {};
}

// 依頼された件数ぶんの新規テーマを作る。重複・類似・長すぎ・広すぎを除外し、足りなければやり直す（不足分だけを再依頼）
function generateAdditionalThemes_(o) {
  var L = SETTINGS_LIMITS;
  var source = getSetting_('PRODUCT_SOURCE');
  var accepted = { empathyThemes: [], questionThemes: [], searchQueries: [] };
  var need = {};
  o.targets.forEach(function (t) { need[t.key] = t.want; });
  var issues = [];

  for (var attempt = 1; attempt <= INTERNAL.APPEND_MAX_ATTEMPTS; attempt++) {
    var wants = {};
    Object.keys(need).forEach(function (key) {
      if (need[key] - accepted[key].length > 0) wants[key] = need[key] - accepted[key].length;
    });
    if (Object.keys(wants).length === 0) break;

    var existing = {};
    Object.keys(wants).forEach(function (key) { existing[key] = o.existing[key].concat(accepted[key]); });

    var raw;
    try {
      raw = callClaudeAppend_({ profileText: o.profileText, personaSummary: o.personaSummary, wants: wants, existing: existing, issues: issues });
    } catch (e) {
      if (e.isTokenLimit) {
        logWarn_('  ' + e.message);
        break;
      }
      issues = ['前回の出力を解釈できませんでした（' + e.message + '）。依頼された種類を提出してください'];
      logWarn_('  追加生成に失敗（' + attempt + '/' + INTERNAL.APPEND_MAX_ATTEMPTS + '）: ' + e.message);
      continue;
    }

    issues = [];
    Object.keys(wants).forEach(function (key) {
      var pool = existing[key];
      var rejected = [];
      var cands = Array.isArray(raw[key]) ? raw[key] : [];
      for (var i = 0; i < cands.length; i++) {
        var cand = cands[i];
        if (accepted[key].length >= need[key]) break;
        var why = null;
        if (key === 'searchQueries') {
          var keyword = cand && typeof cand.keyword === 'string' ? cand.keyword.trim() : '';
          var label = cand && typeof cand.label === 'string' && cand.label.trim() ? cand.label.trim() : keyword;
          if (!keyword) continue;
          if (isBroadKeyword_(keyword)) why = '広すぎる（ターゲット・ジャンルが特定できない）';
          else if (charLen_(keyword) > L.maxKeywordChars) why = '長すぎる（' + L.maxKeywordChars + '文字以内）';
          else if (similarQuery_({ label: label, keyword: keyword }, pool)) why = '既存の検索テーマと重複・類似';
          if (why) {
            rejected.push(keyword + ': ' + why);
          } else {
            var item = { label: label, keyword: keyword };
            var genreId = source === 'books' ? sanitizeBooksGenreId_(cand.genreId) : undefined;
            if (genreId) item.genreId = genreId;
            accepted[key].push(item);
            pool.push(item);
          }
        } else {
          var text = typeof cand === 'string' ? cand.replace(/\s+/g, ' ').trim() : '';
          if (!text) continue;
          if (charLen_(text) > L.maxThemeChars) why = '長すぎる（' + L.maxThemeChars + '文字以内）';
          else {
            var dup = similarTheme_(text, pool);
            if (dup) why = '既存と重複・類似（「' + dup + '」）';
          }
          if (why) {
            rejected.push(text + ': ' + why);
          } else {
            accepted[key].push(text);
            pool.push(text);
          }
        }
      }
      if (rejected.length) {
        logWarn_('  [' + key + '] 除外 ' + rejected.length + '件: ' + rejected.join(' / '));
        issues.push(key + ' で次の候補は不採用でした。別の切り口で新しく出してください: ' + rejected.slice(0, 6).join(' / '));
      }
    });
  }
  return accepted;
}

function saveAppendedThemes_(added) {
  var now = new Date();
  var rows = [];
  var push = function (kind, text, keyword, genreId) {
    rows.push({ '有効': true, '種別': THEME_KIND_LABELS[kind], 'テーマ／ラベル': text, 'キーワード（商品検索のみ）': keyword || '', 'ジャンルID': genreId || '', 'ソート': '', '時間帯': SLOT_AUTO_LABEL, '追加元': SOURCE_APPENDED, '追加日': now });
  };
  added.searchQueries.forEach(function (q) { push('search', q.label, q.keyword, q.genreId); });
  added.empathyThemes.forEach(function (t) { push('empathy', t); });
  added.questionThemes.forEach(function (t) { push('question', t); });
  appendObjects_(SHEET.themes, rows);
  writeGeneratedKv_('LAST_APPEND_AT', formatDate_(now));
}

// テーマの追加生成の本体。
//   mode='manual': 閾値・有効フラグに関係なく、保持上限の範囲で追加する
//   mode='auto'  : 「テーマを自動で追加する」がオン・未使用テーマ数が閾値以下・保持上限未満の種類だけ追加する（満たさなければ API を呼ばない）
// 戻り値: { appended, added:{empathyThemes,questionThemes,searchQueries の件数}, skipped:[理由] }
// auto のときのエラーは例外にせず skipped に入れて返す（投稿処理を止めないため）
function runAppend_(o) {
  var mode = o.mode;
  var tag = mode === 'auto' ? '[自動追加]' : '[追加]';
  var result = { appended: false, added: { empathyThemes: 0, questionThemes: 0, searchQueries: 0 }, skipped: [] };
  var skip = function (reason) {
    result.skipped.push(reason);
    logInfo_(tag + ' スキップ: ' + reason);
  };

  try {
    if (mode === 'auto' && !getSetting_('AUTO_APPEND_ENABLED')) {
      skip('「テーマを自動で追加する」がオフのため、自動追加は行いません（APIは呼びません）');
      return result;
    }
    var kv = readGeneratedKv_();
    var personaSummary = trimStr_(kv['PERSONA_SUMMARY']);
    if (!personaSummary) {
      skip('ペルソナが未生成のため追加できません（先に「設定を生成」を実行してください）');
      return result;
    }
    var profileText = getProfileText_();
    if (mode === 'auto' && trimStr_(kv['PROFILE_HASH']) && trimStr_(kv['PROFILE_HASH']) !== hashText_(profileText)) {
      skip('プロフィールが生成後に変更されているため、自動追加は行いません（「設定を生成」をやり直してください）');
      return result;
    }

    var allRows = loadThemeRows_();
    var active = loadActiveThemes_();
    var lists = { empathyThemes: active.empathy, questionThemes: active.question, searchQueries: active.search };
    var totals = {
      empathyThemes: allRows.filter(function (r) { return r.kind === 'empathy'; }).length,
      questionThemes: allRows.filter(function (r) { return r.kind === 'question'; }).length,
      searchQueries: allRows.filter(function (r) { return r.kind === 'search'; }).length,
    };
    var genSource = trimStr_(kv['PRODUCT_SOURCE_AT_GENERATION']) || 'ichiba';
    var history = loadHistoryRecords_({ lastN: 1000 });
    var ev = evaluateAppend_({ mode: mode, lists: lists, totals: totals, history: history, productSourceMismatch: genSource !== getSetting_('PRODUCT_SOURCE') });

    logInfo_(tag + ' 判定（直近' + getSetting_('RECENT_THEME_WINDOW') + '件・閾値' + INTERNAL.UNUSED_THEMES_THRESHOLD + '件以下で追加 / 1回の目安 ' + INTERNAL.APPEND_BATCH_COUNT + '件）');
    ev.targets.forEach(function (t) { logInfo_('  ✔ ' + t.label + ': ' + t.detail + ' → ' + t.want + '件を追加生成します'); });
    ev.skips.forEach(function (sk) {
      result.skipped.push(sk.label + ': ' + sk.reason);
      logInfo_('  - ' + sk.label + ': ' + sk.reason);
    });
    if (ev.targets.length === 0) {
      logInfo_(tag + ' 追加の条件を満たす種類がないため、APIは呼ばずに終了します');
      return result;
    }
    if (mode === 'auto' && timeLeftMs_() < 90000) {
      skip('実行時間の残りが少ないため、今回の自動追加は見送ります（次回の投稿後に判定します）');
      return result;
    }
    assertSecrets_(['ANTHROPIC_API_KEY']);

    var existing = {
      empathyThemes: allRows.filter(function (r) { return r.kind === 'empathy'; }).map(function (r) { return r.text; }),
      questionThemes: allRows.filter(function (r) { return r.kind === 'question'; }).map(function (r) { return r.text; }),
      searchQueries: allRows.filter(function (r) { return r.kind === 'search'; }).map(function (r) { return { label: r.text, keyword: r.keyword || r.text }; }),
    };
    var added = generateAdditionalThemes_({ profileText: profileText, personaSummary: personaSummary, targets: ev.targets, existing: existing });
    var total = added.empathyThemes.length + added.questionThemes.length + added.searchQueries.length;
    if (total === 0) {
      skip('追加生成を試みましたが、採用できるテーマが得られませんでした（重複・類似・形式不備。何も保存していません）');
      return result;
    }
    Object.keys(added).forEach(function (key) {
      if (!added[key].length) return;
      result.added[key] = added[key].length;
      logInfo_(tag + ' ' + key + ' 追加 ' + added[key].length + '件: ' + added[key].map(function (it) { return typeof it === 'string' ? it : it.keyword; }).join(' / '));
    });
    if (o.dryRun) {
      logInfo_(tag + ' dryRun のため保存していません');
      return result;
    }
    saveAppendedThemes_(added);
    result.appended = true;
    logInfo_(tag + ' 「テーマ管理」シートに追加しました（合計 ' + total + '件）');
    return result;
  } catch (e) {
    if (mode === 'manual') throw e;
    skip('自動追加でエラーが発生しました（投稿処理には影響しません）: ' + e.message);
    return result;
  }
}
