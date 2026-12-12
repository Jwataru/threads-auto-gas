/**
 * Insight.gs
 * 「インサイト祭り」投稿（4種類目の投稿タイプ）。
 *   - 決まった文面（「インサイト祭り」シート）から、直近と被らないものを選んで投稿する。AIは使わない（費用ゼロ）
 *   - Threads の「トピックタグ」（API の topic_tag）を付けて投稿する。タグは設定 INSIGHT_TOPIC_TAG（初期値: インサイト祭り）
 *   - どの文面にも必ず「フォロバ100%」を入れる（入っていない行は使わない）
 *   - 比率は「設定」の「投稿比率：インサイト祭り」（初期値 0 ＝ 抽選に入れない）
 */

var INSIGHT_REQUIRED_RE = /フォロバ\s*(?:100|１００)\s*[%％]/;
var INSIGHT_MAX_CHARS = 500; // Threads の1投稿の上限

// 初期の文面（購入者が自由に編集・追加できる）。どれも「フォロバ100%」入り・言い回しと構成を変えてある
var INSIGHT_SEED_TEXTS = [
  'インサイト祭り🎪\nフォロバ100%します！\n\n気軽にフォローしてもらえたら、すぐ見に行きますね☺️\nみんなでインサイト伸ばしましょう！',
  '【インサイト祭り】\nフォローしてくださった方には、フォロバ100%でお返しします🙏\n\nこの投稿にいいねしてもらえたら、見つけて回ります！',
  'インサイト祭りに参加してます✨\n\n・フォロバ100%\n・いいね＆リプも返します\n\nお互いに見てもらえる場になったらうれしいです☺️',
  'インサイト祭り、今日もやります！\nフォロー＆いいねしてくれた方には、フォロバ100%でお返しします🙌\n\n一緒に盛り上げましょう！',
  '今日もインサイト祭りです🎉\n\nフォロバ100%なので、「フォローしようかな」と思った方は遠慮なくどうぞ☺️\n見かけたらこちらからも見に行きます！',
  'インサイト祭り参加中📣\n\nフォローしてくれたら、もれなくフォロバ100%します。\n初めましての方も、気軽に声をかけてください🙏',
  'インサイト祭り✨ フォロバ100%です！\n\n同じように発信をがんばっている方と、つながれたらうれしいです。\nフォローしてもらえたら、必ず見に行きます☺️',
  '【インサイト祭り開催中】\n\nこの投稿を見てくれた方、フォロバ100%します！\nリポストやいいねも、見つけたらお返ししますね🙌',
  'インサイト祭りに便乗します🎪\n\nフォローしてもらえたら、フォロバ100%で返します。\nお互い、発信の励みになったらいいな☺️',
  'どなたでもどうぞ！インサイト祭りです🎉\n\nフォロバ100%なので、フォローしてもらえたらすぐに確認しに行きます。\nよろしくお願いします🙏',
  'インサイト祭りの時間です✨\n\n「いいね」と「フォロー」をくれた方へ、フォロバ100%でお返しします！\nコメントも、お待ちしてます☺️',
  '今日はインサイト祭り📣\nフォロバ100%で、いただいたフォローには必ずお返しします🙌\n\n気になった方は、気軽にフォローしてください！',
];

// タグとして使える形に整える（先頭の#を外す。1〜50文字。ピリオドとアンパサンドは不可）。使えないときは ''
function insightTopicTag_() {
  var tag = String(getSetting_('INSIGHT_TOPIC_TAG') || '').replace(/^[#＃]+/, '').trim();
  if (!tag || tag.length > 50 || /[.&]/.test(tag)) return '';
  return tag;
}

// 「インサイト祭り」シートの行 → { row, enabled, text, uses, valid, problem }
function loadInsightRows_() {
  var t = readTable_(SHEET.insight);
  var out = [];
  t.rows.forEach(function (r) {
    var text = String(r['投稿文'] === undefined || r['投稿文'] === null ? '' : r['投稿文']).trim();
    if (!text) return;
    var problem = '';
    if (!INSIGHT_REQUIRED_RE.test(text)) problem = '「フォロバ100%」が入っていません';
    else if (charLen_(text) > INSIGHT_MAX_CHARS) problem = INSIGHT_MAX_CHARS + '文字を超えています';
    var en = r['有効'];
    out.push({ row: r._row, enabled: !(en === false || String(en).toUpperCase() === 'FALSE'), text: text, uses: Number(r['使用回数']) || 0, problem: problem });
  });
  return { sheet: t.sheet, headers: t.headers, rows: out };
}

// 使える文面（有効で、「フォロバ100%」入りのもの）
function usableInsightRows_() {
  var all = loadInsightRows_().rows;
  all.forEach(function (r) { if (r.enabled && r.problem) logWarn_('「' + SHEET.insight + '」' + r.row + '行目は使いません: ' + r.problem); });
  return all.filter(function (r) { return r.enabled && !r.problem; });
}

function insightAvailable_() {
  try { return !!insightTopicTag_() && usableInsightRows_().length > 0; } catch (e) { return false; }
}

// 直近に使った文面を避けて1つ選ぶ（直近 min(件数-1, 6) 回ぶんを除く。残りからランダム）
function pickInsightText_(rows, history) {
  var recent = recordsOfKind_(history, 'insight').map(function (r) { return String(r.parentText || '').trim(); });
  var n = Math.min(rows.length - 1, 6);
  var avoid = n > 0 ? recent.slice(-n) : [];
  var cands = rows.filter(function (r) { return avoid.indexOf(r.text) === -1; });
  return pickRandom_(cands.length ? cands : rows);
}

function postInsight_(opts) {
  opts = opts || {};
  var dryRun = !!opts.dryRun;
  var runBy = opts.runBy || '手動';
  if (!dryRun) assertSecrets_(['ACCESS_TOKEN']);
  var tag = insightTopicTag_();
  if (!tag) throw new Error('設定「INSIGHT_TOPIC_TAG」（トピックタグ）が使えない値です。1〜50文字で、ピリオド（.）とアンパサンド（&）は使えません');
  var rows = usableInsightRows_();
  if (!rows.length) throw new Error('「' + SHEET.insight + '」シートに、使える文面がありません（有効で、「フォロバ100%」が入っている行が必要です）');
  logInfo_('モード: インサイト祭り（トピックタグ「' + tag + '」。AIは使いません）');
  var picked = pickInsightText_(rows, loadHistoryRecords_());
  var text = picked.text;
  logInfo_('--- 投稿文（' + charLen_(text.replace(/\s+/g, '')) + '文字） ---\n' + text);

  var rec = { kind: 'insight', theme: tag, runBy: runBy, parentText: text, textSource: 'template', note: 'トピックタグ: ' + tag, postedAtMs: Date.now() };
  if (dryRun) {
    logInfo_('プレビューのため、Threadsへは投稿していません');
    return { kind: 'insight', status: 'プレビュー', text: text, theme: tag };
  }
  var postId;
  try {
    assertTimeForPosting_(60000);
    var me = getThreadsMe_();
    logInfo_('userId: ' + me.id + ' (@' + me.username + ')');
    postId = publishThreadsText_(me.id, text, null, tag);
  } catch (e) {
    failWithRecord_(rec, e);
  }
  rec.parentPostId = postId;
  rec.status = STATUS_OK;
  rec.postedAtMs = Date.now();
  appendHistoryRecord_(rec);
  try { touchInsightUsage_(picked); } catch (e) { logWarn_('使用回数の更新に失敗: ' + e.message); }
  return { kind: 'insight', status: STATUS_OK, text: text, theme: tag, parentPostId: postId };
}

// 使った文面の「使用回数」「最終使用」を更新する
function touchInsightUsage_(picked) {
  var t = readTable_(SHEET.insight);
  var uc = t.headers.indexOf('使用回数'), lc = t.headers.indexOf('最終使用');
  if (!t.sheet) return;
  if (uc !== -1) t.sheet.getRange(picked.row, uc + 1).setValue(picked.uses + 1);
  if (lc !== -1) t.sheet.getRange(picked.row, lc + 1).setValue(formatDate_(new Date()));
}

// 「インサイト祭り」シートの用意（見出し・チェックボックス）。最初に作るときだけ、初期の文面を入れる
function syncInsightSheet_() {
  var existed = !!getSheet_(SHEET.insight);
  var info = syncOneSheet_(SHEET.insight, getSheetSchemas_()[SHEET.insight]);
  var seeded = 0;
  if (!existed && !readTable_(SHEET.insight).rows.length) {
    appendObjects_(SHEET.insight, INSIGHT_SEED_TEXTS.map(function (x) { return { '有効': true, '投稿文': x, '使用回数': 0, '追加元': '初期' }; }));
    seeded = INSIGHT_SEED_TEXTS.length;
  }
  var col = headerIndex_(info.sheet.getRange(1, 1, 1, info.sheet.getLastColumn()).getValues()[0].map(trimStr_));
  var rows = Math.max(info.sheet.getMaxRows() - 1, 1);
  if (col['有効'] !== undefined) info.sheet.getRange(2, col['有効'] + 1, rows, 1).setDataValidation(checkboxRule_());
  if (col['投稿文'] !== undefined) info.sheet.getRange(2, col['投稿文'] + 1, rows, 1).setWrap(true).setVerticalAlignment('top');
  setHeaderNotes_(info.sheet, info.headers, {
    '有効': 'チェックを外した文面は使われません',
    '投稿文': '「インサイト祭り」投稿の本文。必ず「フォロバ100%」を入れてください（入っていない行は使われません）。複数あると、直近と被らないように選びます。トピックタグは自動で付きます',
    '使用回数': '自動で数えます',
    '最終使用': '自動で入ります',
  });
  return { seeded: seeded, addedHeaders: info.added };
}
