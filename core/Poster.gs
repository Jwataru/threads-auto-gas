/**
 * Poster.gs
 * 投稿の生成・検証・Threadsへの公開（共感 / 問いかけ / 商品あり）。
 * Node.js版 post_empathy_only.mjs / post_question.mjs / post_once.mjs の移植。
 *
 * 各 post*_ 関数の opts:
 *   dryRun : true なら文面を作るだけで、Threadsへは投稿せず履歴にも書かない（文面プレビュー用）
 *   runBy  : '自動'（トリガー）/ '手動'（メニュー・エディタから）。履歴の「実行元」に入る（1日の上限は '自動' だけ数える）
 *
 * 失敗の扱い（Node版との違い）:
 *   - 投稿の途中で失敗したら、原因つきで「投稿履歴」に ステータス=失敗 で残し、例外を投げる
 *   - 親投稿が公開されたあとに子投稿が失敗したら ステータス=親のみ（子投稿失敗）。
 *     同じ商品を再投稿しないよう「投稿済み」として扱う
 */

var STATUS_FAILED = '失敗';

// =====================================================================
// 1. 文面の検証（hard=致命的 / soft=軽微）
// =====================================================================
function checkLengthAndBlank_(text, L, hard, soft, label) {
  var name = label || '';
  var target = L.targetMin + '〜' + L.targetMax + '文字';
  var len = charLen_(text.replace(/\s+/g, ''));
  if (len > L.hardMax) hard.push(name + '長すぎます（' + len + '文字）。' + target + 'にしてください');
  else if (len < L.softMin || len > L.softMax) soft.push(name + '長さが目安外です（' + len + '文字）。' + target + 'にしてください');
  var blank = (text.match(/\n[ \t]*\n/g) || []).length;
  if (blank < L.blankLinesMin || blank > L.blankLinesMax) {
    soft.push(name + '空行（改行2つ）は' + L.blankLinesMin + '〜' + L.blankLinesMax + '箇所にしてください（現在' + blank + '箇所）');
  }
}

function validateTweet_(text) {
  var P = COPY_PATTERNS;
  var L = getPostLimits_();
  var hard = [];
  var soft = [];
  if (!text) hard.push('text が空です');

  var hit = getSetting_('BANNED_PHRASES').filter(function (w) { return text.indexOf(w) !== -1; });
  if (hit.length) hard.push('禁止表現が含まれています: ' + hit.join(', '));
  var emoji = countEmoji_(text);
  if (emoji > L.maxEmoji) hard.push('絵文字が多すぎます（' + emoji + '個。' + L.maxEmoji + '個まで）');
  if (P.url.test(text)) hard.push('URLを含めないでください');
  if (P.hashtag.test(text)) hard.push('ハッシュタグを付けないでください');
  if (getSetting_('ENFORCE_CASUAL_TONE')) {
    if (P.stiffHard.test(text)) hard.push('硬い書き言葉です。独り言の話し言葉にしてください');
    else if (P.politeSoft.test(text)) soft.push('「です・ます」調があります。独り言の話し言葉にしてください');
  }
  checkLengthAndBlank_(text, L, hard, soft, '');
  return { hard: hard, soft: soft };
}

// 問いかけ: 前半＝自分の状況 / 最後の一文＝フォロワーへの質問
function validateQuestion_(text) {
  var P = COPY_PATTERNS;
  var L = getPostLimits_();
  var hard = [];
  var soft = [];
  if (!text) hard.push('text が空です');
  var parts = splitQuestionParts_(text);

  var hit = getSetting_('BANNED_PHRASES').filter(function (w) { return text.indexOf(w) !== -1; });
  if (hit.length) hard.push('禁止表現が含まれています: ' + hit.join(', '));
  var emoji = countEmoji_(text);
  if (emoji > L.maxEmoji) hard.push('絵文字が多すぎます（' + emoji + '個。' + L.maxEmoji + '個まで）');
  else if (text && emoji === 0) soft.push('アカウントの雰囲気に合う絵文字（☺️🙏🔥💪 など）を1〜' + L.maxEmoji + '個、文末などに入れてください');
  if (P.url.test(text)) hard.push('URLを含めないでください');
  if (P.hashtag.test(text)) hard.push('ハッシュタグを付けないでください');
  if (!P.questionOrAsk.test(parts.ask)) hard.push('最後の一文が質問（「？」）やお願い（「教えてほしいです🙏」など）になっていません。最後の行にフォロワーへの問いかけを入れてください');
  if (P.formalFamilyTerms.test(text)) soft.push('「お子さん」「子たち」など、自分の家族・身内への他人行儀な呼び方があります。プロフィールの立場に合った、自分ごととしての自然な表現にしてください');

  if (getSetting_('ENFORCE_CASUAL_TONE')) {
    if (P.stiffHard.test(text)) hard.push('硬い書き言葉です。前半は独り言のタメ口、最後の問いかけは柔らかい敬語にしてください');
    else if (P.politeSoft.test(parts.body)) soft.push('前半に「です・ます」調があります。前半は独り言のタメ口にしてください（最後の問いかけだけ敬語にする）');
    if (parts.ask && P.questionOrAsk.test(parts.ask) && !P.politeAsk.test(parts.ask)) {
      soft.push('最後の問いかけがタメ口です。「〜ですか？」「〜してますか？」「〜教えてほしいです🙏」のように柔らかい敬語にしてください');
    }
  }
  checkLengthAndBlank_(text, L, hard, soft, '');
  return { hard: hard, soft: soft };
}

// 投稿に使った「型の特徴」（AIが例文のパターン（特徴）から選んで書く短い文）。履歴に記録するだけなので、長さだけそろえる
function normalizePatternText_(v) {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
}

function normalizeSingle_(obj) {
  if (!obj || typeof obj.text !== 'string') throw new Error('text が文字列で含まれていません');
  return {
    scene: typeof obj.scene === 'string' ? obj.scene.trim() : '',
    pattern: normalizePatternText_(obj.pattern),
    text: unescapeNewlines_(obj.text),
  };
}

// 共感・問いかけの文面を「生成→検証→やり直し」で作る。spec: { name, system, tool, maxTokens, buildUser(issues), validate }
function generateSingleText_(spec) {
  var maxAttempts = getSetting_('AI_MAX_ATTEMPTS');
  var issues = [];
  var lastSoft = null;
  for (var attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      var res = callClaude_({ label: 'Claude 文面生成', system: spec.system, user: spec.buildUser(issues), tool: spec.tool, maxTokens: spec.maxTokens });
      var post = normalizeSingle_(res.input);
      var v = spec.validate(post.text);
      if (!v.hard.length && !v.soft.length) return post;
      if (!v.hard.length) {
        lastSoft = post;
        issues = v.soft;
      } else {
        issues = v.hard.concat(v.soft);
      }
      logWarn_('  生成結果に問題あり（' + attempt + '/' + maxAttempts + '）: ' + issues.join(' / '));
    } catch (e) {
      issues = ['前回の出力を解釈できませんでした（' + e.message + '）。text を必ず提出してください'];
      logWarn_('  生成に失敗（' + attempt + '/' + maxAttempts + '）: ' + e.message);
    }
  }
  if (lastSoft) {
    logWarn_('  軽微な問題（長さ・文体）は残りますが、致命的な問題はないため生成結果を採用します');
    return lastSoft;
  }
  throw new Error('AIによる' + spec.name + 'の生成に失敗しました（投稿は行いません）');
}

// 失敗を履歴に残して再スローする（履歴に書けなくても元のエラーを優先する）
function failWithRecord_(rec, e, status) {
  try {
    rec.status = status || STATUS_FAILED;
    rec.note = truncate_(e.message, 500);
    rec.postedAtMs = Date.now();
    appendHistoryRecord_(rec);
  } catch (e2) {
    logWarn_('失敗の履歴への記録にも失敗しました: ' + e2.message);
  }
  e.recorded = true;
  throw e;
}

// =====================================================================
// 2. Threads への投稿
// =====================================================================
function getThreadsMe_() {
  return threadsGet_('Threads アカウント確認', '/me', { fields: 'id,username' });
}

function waitContainerReady_(containerId) {
  var retries = INTERNAL.STATUS_RETRIES;
  for (var i = 1; i <= retries; i++) {
    var data;
    try {
      data = threadsGet_('Threads コンテナ状態', '/' + containerId, { fields: 'status,error_message' });
    } catch (e) {
      logWarn_('  ステータス確認に失敗（続行します）: ' + e.message);
      return;
    }
    logInfo_('  status(' + i + '/' + retries + '): ' + data.status);
    if (data.status === 'FINISHED' || data.status === 'PUBLISHED') return;
    if (data.status === 'ERROR' || data.status === 'EXPIRED') {
      throw new Error('Threads コンテナが ' + data.status + ' になりました: ' + (data.error_message || ''));
    }
    sleep_(INTERNAL.STATUS_INTERVAL_MS);
  }
  logWarn_('  FINISHED を確認できませんでしたが、公開を試みます');
}

// テキスト投稿を1本公開する。replyToId を渡すとその投稿への返信（子投稿）になる。戻り値: 投稿ID
function publishThreadsText_(userId, text, replyToId) {
  var params = { media_type: 'TEXT', text: text };
  if (replyToId) params.reply_to_id = replyToId;
  var container = threadsPost_('Threads コンテナ作成', '/' + userId + '/threads', params);
  logInfo_('コンテナID: ' + container.id);
  sleep_(INTERNAL.TEXT_WAIT_MS);
  waitContainerReady_(container.id);
  var published = threadsPost_('Threads 公開', '/' + userId + '/threads_publish', { creation_id: container.id });
  logInfo_('投稿ID: ' + published.id);
  return String(published.id);
}

// 投稿に着手する前の残り時間チェック（親だけ公開されて時間切れになるのを避ける）
function assertTimeForPosting_(needMs) {
  if (timeLeftMs_() < needMs) {
    throw new Error('実行時間の残りが少ないため、投稿せずに中断しました（もう一度実行してください）');
  }
}

// =====================================================================
// 3. 共感つぶやき / 問いかけ投稿（リンクなし・親投稿のみ）
// =====================================================================
function postSingle_(kind, opts) {
  opts = opts || {};
  var dryRun = !!opts.dryRun;
  var runBy = opts.runBy || '手動';
  var isQuestion = kind === 'question';
  assertSecrets_(dryRun ? ['ANTHROPIC_API_KEY'] : ['ANTHROPIC_API_KEY', 'ACCESS_TOKEN']);

  var settings = loadGeneratedSettings_(kind);
  var history = loadHistoryRecords_();
  var windowSize = getSetting_('RECENT_THEME_WINDOW');
  var picked = pickThemeAvoidingRecent_(filterThemesForNow_(isQuestion ? settings.questionThemes : settings.empathyThemes), history, kind, windowSize);
  var theme = picked.theme;
  var scenes = recentScenes_(history, kind, getSetting_('RECENT_OPENERS_COUNT'));
  // オチの型（共感のみ。問いかけは最後が質問で終わるので対象外）
  var ending = isQuestion ? null : chooseEnding_(history);
  var endingBlock = buildEndingPromptBlock_(ending, history);
  if (ending) logInfo_('オチの型: ' + ending.label + '（直近: ' + (ending.recent.map(endingLabel_).join(' → ') || 'なし') + '）');
  logInfo_(
    (isQuestion ? '話題: ' : 'テーマ: ') + theme + '（直近' + windowSize + '回で未使用 ' + picked.unusedCount + '件から選択' +
      (picked.fallback ? '。全て直近で使用済みのため、最も古く使ったものから選択' : '') + '）'
  );

  var baseRec = { kind: kind, theme: theme, runBy: runBy };
  var post;
  try {
    post = generateSingleText_(
      isQuestion
        ? {
            name: '問いかけ投稿',
            system: buildQuestionSystemPrompt_({ persona: settings.personaSummary, examples: settings.questionExamples }),
            tool: QUESTION_TWEET_TOOL,
            maxTokens: INTERNAL.CLAUDE_MAX_TOKENS_QUESTION,
            buildUser: function (issues) { return buildQuestionUserPrompt_(theme, issues, scenes); },
            validate: function (t) { return withTimeCheck_(validateQuestion_(t), t, false); },
          }
        : {
            name: '共感つぶやき',
            system: buildEmpathySystemPrompt_({ persona: settings.personaSummary, examples: settings.empathyExamples }),
            tool: EMPATHY_TWEET_TOOL,
            maxTokens: INTERNAL.CLAUDE_MAX_TOKENS_EMPATHY,
            buildUser: function (issues) { return buildEmpathyUserPrompt_(theme, issues, scenes, endingBlock); },
            validate: function (t) { return withTimeCheck_(withEndingCheck_(validateTweet_(t), t, ending), t, false); },
          }
    );
  } catch (e) {
    if (dryRun) throw e;
    failWithRecord_(baseRec, e);
  }
  var text = unescapeNewlines_(post.text);
  logInfo_('シーン（AI）: ' + (post.scene || '(なし)') + ' / パターン: ' + (post.pattern || '-'));
  logInfo_('--- 投稿文（' + charLen_(text.replace(/\s+/g, '')) + '文字） ---\n' + text);

  var rec = {
    kind: kind, theme: theme, runBy: runBy, scene: post.scene, pattern: post.pattern, parentText: text,
    endingType: ending ? ending.id : '', textSource: 'ai', model: getSetting_('CLAUDE_MODEL'), postedAtMs: Date.now(),
  };
  if (dryRun) {
    logInfo_('プレビューのため、Threadsへは投稿していません');
    return { kind: kind, status: 'プレビュー', text: text, theme: theme };
  }

  var postId;
  try {
    assertTimeForPosting_(60000);
    var me = getThreadsMe_();
    logInfo_('userId: ' + me.id + ' (@' + me.username + ')');
    postId = publishThreadsText_(me.id, text, null);
  } catch (e) {
    failWithRecord_(rec, e);
  }
  rec.parentPostId = postId;
  rec.status = STATUS_OK;
  rec.postedAtMs = Date.now();
  appendHistoryRecord_(rec);
  return { kind: kind, status: STATUS_OK, text: text, theme: theme, parentPostId: postId };
}

function postEmpathy_(opts) {
  return postSingle_('empathy', opts);
}

function postQuestion_(opts) {
  return postSingle_('question', opts);
}

// =====================================================================
// 4. 商品あり投稿（親投稿＋子投稿）
// =====================================================================
function normalizeCopy_(obj) {
  if (!obj || typeof obj.parentText !== 'string' || typeof obj.replyText !== 'string') throw new Error('parentText / replyText が文字列で含まれていません');
  return {
    scene: typeof obj.scene === 'string' ? obj.scene.trim() : '',
    stance: obj.stance === 'experience' || obj.stance === 'considering' ? obj.stance : '',
    pattern: normalizePatternText_(obj.pattern),
    parentText: unescapeNewlines_(obj.parentText),
    replyText: unescapeNewlines_(obj.replyText),
  };
}

// 戻り値: { hard, soft }
function validateCopy_(copy, product, recentOpeners) {
  var P = COPY_PATTERNS;
  var PL = getPostLimits_();
  var RL = getReplyLimits_();
  var claim = claimOwnExperience_();
  var casual = getSetting_('ENFORCE_CASUAL_TONE');
  var banned = getSetting_('BANNED_PHRASES');
  var parentText = copy.parentText;
  var replyText = copy.replyText;
  var stance = copy.stance;
  var hard = [];
  var soft = [];
  if (!parentText || !replyText) hard.push('parentText / replyText が空です');

  var emojiLimits = { parentText: PL.maxEmoji, replyText: RL.maxEmoji };
  [['parentText', parentText], ['replyText', replyText]].forEach(function (pair) {
    var name = pair[0];
    var text = pair[1];
    var hit = banned.filter(function (w) { return text.indexOf(w) !== -1; });
    if (hit.length) hard.push(name + ' に禁止表現が含まれています: ' + hit.join(', '));
    var ec = countEmoji_(text);
    if (ec > emojiLimits[name]) hard.push(name + ' の絵文字が多すぎます（' + ec + '個。' + emojiLimits[name] + '個まで）');
    if (P.url.test(text)) hard.push(name + ' にURLを含めないでください');
    if (casual) {
      if (P.stiffHard.test(text)) hard.push(name + ' が硬い書き言葉です。独り言の話し言葉にしてください');
      else if (P.politeSoft.test(text)) soft.push(name + ' に「です・ます」調があります。独り言の話し言葉にしてください');
    }
  });

  // 例文に体験の言い回しが無い（検討ベースだけの）とき、「その商品を使った・試した結果」の断定を弾く
  if (!claim) {
    [['parentText', parentText], ['replyText', replyText]].forEach(function (pair) {
      var m = pair[1].match(P.experienceClaim);
      if (m) hard.push(pair[0] + ' に「' + m[0] + '」という使用体験の断定があります。「試してみようかな」「楽になりそう」など期待・前向きな表現にしてください');
    });
  }

  // 親投稿と子投稿のスタンス（体験 / 検討）の一貫性
  if (!stance) {
    hard.push('stance（experience か considering）が指定されていません');
  } else if (stance === 'experience') {
    if (!claim) hard.push('例文が検討ベースなので、stance は considering にしてください');
    var m1 = replyText.match(P.unpurchasedInReply);
    if (m1) hard.push('体験ベースなのに子投稿に未購入の表現「' + m1[0] + '」が混ざっています');
  } else if (stance === 'considering') {
    var m2 = replyText.match(P.experienceInReply);
    if (m2) hard.push('検討ベースなのに子投稿に体験の表現「' + m2[0] + '」が混ざっています。「候補にしてる」「〜してくれそう」にしてください');
  }

  // 子投稿の書き出しの固定化を防ぐ
  var opener = replyText.split('\n')[0].trim();
  if (FORBIDDEN_FIXED_OPENER.test(opener)) hard.push('子投稿の書き出しが定型句です。親投稿の流れに合う別の言い回しにしてください');
  if (opener && recentOpeners.indexOf(opener) !== -1) hard.push('子投稿の書き出しが最近使ったものと同じです: ' + opener);

  // 親投稿には商品名・価格を出さない
  if (P.price.test(parentText)) hard.push('parentText に価格を書かないでください');
  var titleHead = Array.from(String((product && product.title) || '')).slice(0, TITLE_LEAK_CHECK.headChars).join('');
  if (charLen_(titleHead) >= TITLE_LEAK_CHECK.minChars && (parentText.indexOf(titleHead) !== -1 || replyText.indexOf(titleHead) !== -1)) {
    hard.push('商品名を書かないでください（リンクのカードに出ます）');
  }

  var target = PL.targetMin + '〜' + PL.targetMax + '文字';
  var pLen = charLen_(parentText.replace(/\s+/g, ''));
  if (pLen > PL.hardMax) hard.push('parentText が長すぎます（' + pLen + '文字）。' + target + 'にしてください');
  else if (pLen < PL.softMin || pLen > PL.softMax) soft.push('parentText の長さが目安外です（' + pLen + '文字）。' + target + 'にしてください');

  var blank = (parentText.match(/\n[ \t]*\n/g) || []).length;
  if (blank < PL.blankLinesMin || blank > PL.blankLinesMax) {
    soft.push('parentText の空行（改行2つ）は' + PL.blankLinesMin + '〜' + PL.blankLinesMax + '箇所にしてください（現在' + blank + '箇所）');
  }
  var replyLines = replyText.split('\n').filter(function (l) { return l.trim(); }).length;
  if (replyLines > RL.softMaxLines) soft.push('replyText が長いです（' + replyLines + '行）。1〜2行にしてください');
  var rLen = charLen_(replyText);
  if (rLen > RL.hardMaxChars) hard.push('replyText が長すぎます（' + rLen + '文字）。2〜3行・60文字前後にしてください');
  else if (rLen > RL.softMaxChars) soft.push('replyText がやや長いです（' + rLen + '文字）。60文字前後にしてください');
  return { hard: hard, soft: soft };
}

function generateCopy_(settings, product, recentOpeners, scenes, ending, endingBlock) {
  var maxAttempts = getSetting_('AI_MAX_ATTEMPTS');
  var system = buildProductSystemPrompt_({
    persona: settings.personaSummary,
    examples: settings.productExamples,
    claimOwnExperience: claimOwnExperience_(),
  });
  var issues = [];
  var lastSoft = null;
  for (var attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      var res = callClaude_({
        label: 'Claude 文面生成',
        system: system,
        user: buildProductUserPrompt_(product, issues, recentOpeners, scenes, endingBlock),
        tool: getProductCopyTool_(),
        maxTokens: INTERNAL.CLAUDE_MAX_TOKENS_PRODUCT,
      });
      var copy = normalizeCopy_(res.input);
      var v = validateCopy_(copy, product, recentOpeners);
      v = withEndingCheck_(v, copy.parentText, ending);
      v = withTimeCheck_(v, copy.parentText + '\n' + copy.replyText, true);
      if (!v.hard.length && !v.soft.length) return copy;
      if (!v.hard.length) {
        lastSoft = copy;
        issues = v.soft;
      } else {
        issues = v.hard.concat(v.soft);
      }
      logWarn_('  生成結果に問題あり（' + attempt + '/' + maxAttempts + '）: ' + issues.join(' / '));
    } catch (e) {
      issues = ['前回の出力を解釈できませんでした（' + e.message + '）。parentText と replyText を必ず提出してください'];
      logWarn_('  生成に失敗（' + attempt + '/' + maxAttempts + '）: ' + e.message);
    }
  }
  if (lastSoft) {
    logWarn_('  軽微な問題（長さ・文体）は残りますが、致命的な問題はないため生成結果を採用します');
    return lastSoft;
  }
  throw new Error('AIによる文面生成に失敗しました（投稿は行いません）');
}

// AIの生成に失敗したときの代用（設定 USE_FALLBACK_ON_AI_ERROR が TRUE のときだけ）。「例文」シートの商品例文をそのまま使う
function buildFallbackCopy_(settings) {
  var claim = claimOwnExperience_();
  var usable = settings.productExamples.filter(function (e) { return claim || e.stance === 'considering'; });
  if (!usable.length) throw new Error('代用できる商品の例文がありません（「例文」シートを確認してください）');
  var e = pickRandom_(usable);
  return { scene: e.scene, stance: e.stance, pattern: e.pattern, parentText: e.parentText, replyText: e.replyText };
}

// 子投稿: AIの一言 + 空行 + affiliateUrl（OGPカードが自動生成される）+ 次の行にアフィリエイト表記
function buildChildText_(copy, product) {
  return [unescapeNewlines_(copy.replyText), '', product.affiliateUrl, getSetting_('AFFILIATE_DISCLOSURE')].join('\n').replace(/\n+$/, '');
}

// 商品あり投稿を1回実行する。overrides はテスト用の検索条件の固定指定（通常は未指定）
function postProduct_(opts) {
  opts = opts || {};
  var dryRun = !!opts.dryRun;
  var runBy = opts.runBy || '手動';
  var rkMissing = missingSecrets_(RAKUTEN_KEYS);
  if (rkMissing.length) {
    throw new Error('商品あり投稿には楽天APIの設定が必要です（未設定: ' + rkMissing.join(', ') + '）。「初期セットアップ → ② APIキー・トークン設定」で楽天の項目を入力してください。共感・問いかけ投稿は、楽天の設定なしで使えます');
  }
  var keys = ['ANTHROPIC_API_KEY'].concat(RAKUTEN_KEYS);
  if (!dryRun) keys.push('ACCESS_TOKEN');
  assertSecrets_(keys);

  var source = getSetting_('PRODUCT_SOURCE');
  var provider = getProductProvider_(source);
  logInfo_('モード: 商品あり（' + provider.label + 'から取得 → 親投稿＋子投稿）');
  var settings = loadGeneratedSettings_('product');

  var allHistory = loadHistoryRecords_();
  var act = cleanProductHistory_(allHistory);
  logInfo_('履歴: 有効 ' + act.active.length + ' 件（直近' + getSetting_('COOLDOWN_DAYS') + '日以内） / クールダウン終了で除外 ' + act.expired + ' 件');

  var gate = { settings: settings, profileText: getSetting_('RELEVANCE_GATE_ENABLED') ? getProfileText_() : '', rejected: {} };
  var avoidKeys = recentSearchQueryKeys_(allHistory, getSetting_('RECENT_THEME_WINDOW'));

  var baseRec = { kind: 'product', runBy: runBy, source: source };
  var picked;
  var copy;
  var ending = null;
  var textSource = 'ai';
  try {
    picked = pickProduct_(provider, act.active, filterQueriesForNow_(settings.searchQueries), gate, avoidKeys, opts.overrides);
    var product = picked.product;
    baseRec = {
      kind: 'product', runBy: runBy, source: source, key: product.key, title: product.title, affiliateUrl: product.affiliateUrl,
      aliasKeys: product.aliasKeys, search: picked.search, price: product.price, theme: picked.search ? picked.search.query : '',
    };
    logInfo_('選択: 『' + product.title + '』 [' + (picked.isFallback ? 'フォールバック再投稿（全件投稿済み）' : '未投稿から選定') + ']');

    var recentOpeners = recordsOfKind_(allHistory, 'product')
      .slice(-getSetting_('RECENT_OPENERS_COUNT'))
      .map(function (h) { return String(h.replyText || '').split('\n')[0].trim(); })
      .filter(Boolean);
    var scenes = recentScenes_(allHistory, 'product', getSetting_('RECENT_OPENERS_COUNT'));
    ending = chooseEnding_(allHistory);
    if (ending) logInfo_('オチの型: ' + ending.label + '（直近: ' + (ending.recent.map(endingLabel_).join(' → ') || 'なし') + '）');
    try {
      copy = generateCopy_(settings, product, recentOpeners, scenes, ending, buildEndingPromptBlock_(ending, allHistory));
    } catch (e) {
      if (!getSetting_('USE_FALLBACK_ON_AI_ERROR')) throw e;
      logWarn_('⚠ AI生成に失敗したため、「例文」シートの商品例文で代用します: ' + e.message);
      copy = buildFallbackCopy_(settings);
      textSource = 'fallback';
      ending = null; // 例文での代用はオチを指定していない
    }
  } catch (e) {
    if (dryRun) throw e;
    failWithRecord_(baseRec, e);
  }
  var prod = picked.product;
  var childText = buildChildText_(copy, prod);
  logInfo_('シーン（AI抽出）: ' + (copy.scene || '(なし)') + ' / スタンス: ' + (copy.stance || '-') + ' / パターン: ' + (copy.pattern || '-'));
  logInfo_('--- parentText（' + charLen_(copy.parentText) + '文字） ---\n' + copy.parentText);
  logInfo_('--- 子投稿 ---\n' + childText);

  var rec = {
    kind: 'product', runBy: runBy, source: source, key: prod.key, aliasKeys: prod.aliasKeys, title: prod.title, price: prod.price,
    affiliateUrl: prod.affiliateUrl, theme: picked.search ? picked.search.query : '', scene: copy.scene, stance: copy.stance,
    pattern: copy.pattern, parentText: copy.parentText, replyText: copy.replyText, endingType: ending ? ending.id : '', textSource: textSource,
    model: getSetting_('CLAUDE_MODEL'), relevanceReason: picked.relevanceReason || '', search: picked.search, postedAtMs: Date.now(),
  };
  if (dryRun) {
    logInfo_('プレビューのため、Threadsへは投稿していません');
    return { kind: 'product', status: 'プレビュー', text: copy.parentText, childText: childText, title: prod.title };
  }

  // 投稿（親→子）。時間切れで親だけ出て止まらないよう、開始前に残り時間を確認する
  var parentId = null;
  try {
    assertTimeForPosting_(90000);
    var me = getThreadsMe_();
    logInfo_('userId: ' + me.id + ' (@' + me.username + ')');
    parentId = publishThreadsText_(me.id, unescapeNewlines_(copy.parentText), null);
    rec.parentPostId = parentId;
    rec.childPostId = publishThreadsText_(me.id, childText, parentId);
  } catch (e) {
    if (parentId) {
      rec.parentPostId = parentId;
      logError_('⚠ 親投稿は公開されましたが、子投稿（リンク）の投稿に失敗しました: ' + e.message);
      failWithRecord_(rec, e, STATUS_PARENT_ONLY);
    }
    failWithRecord_(rec, e);
  }
  rec.status = STATUS_OK;
  rec.postedAtMs = Date.now();
  appendHistoryRecord_(rec);
  return { kind: 'product', status: STATUS_OK, text: copy.parentText, childText: childText, title: prod.title, parentPostId: parentId, childPostId: rec.childPostId };
}

// =====================================================================
// 5. Threads アクセストークンの更新（長期トークンは約60日で失効する）
// =====================================================================
function refreshThreadsToken_() {
  var token = getSecret_('ACCESS_TOKEN');
  if (!token) throw new Error('ACCESS_TOKEN が未設定です');
  var data = fetchJson_('Threads トークン更新', INTERNAL.THREADS_REFRESH_URL + '?grant_type=th_refresh_token&access_token=' + encodeURIComponent(token), {
    retry: true,
    hint: '（長期アクセストークンのみ更新できます。短期トークンを使っている場合は長期に交換してください）',
  });
  if (!data.access_token) throw new Error('更新後のトークンが応答に含まれていません');
  setSecret_('ACCESS_TOKEN', data.access_token);
  var days = data.expires_in ? Math.round(Number(data.expires_in) / 86400) : '?';
  logInfo_('Threadsのアクセストークンを更新しました（有効期間 約' + days + '日）');
  return days;
}
