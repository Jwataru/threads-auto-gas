/**
 * History.gs
 * 投稿履歴（「投稿履歴」シート）とテーマの使用状況の管理。
 * Node.js版の posted_history.json ＋ theme_history.mjs に相当。
 *
 * ■ 履歴レコード（内部表現）
 *   { kind: 'product'|'empathy'|'question', postedAtMs, status, theme, scene, pattern, stance,
 *     parentText, replyText, title, key, aliasKeys[], affiliateUrl, search:{query,keyword,...}|null, runBy, _row }
 * ■ ステータス
 *   「成功」「親のみ（子投稿失敗）」だけが「投稿済み」として扱われる（重複防止・テーマ回避の対象）。
 *   履歴の行を消さずに無かったことにしたいときは、ステータスを「取消」などに書き換えればよい。
 */

var STATUS_OK = '成功';
var STATUS_PARENT_ONLY = '親のみ（子投稿失敗）';

function isPostedStatus_(status) {
  var s = trimStr_(status);
  return s === STATUS_OK || s.indexOf('親のみ') === 0 || s === '';
}

function normalizeThemeKey_(s) {
  return String(s === null || s === undefined ? '' : s).normalize('NFKC').replace(/\s+/g, ' ').trim();
}

// =====================================================================
// 1. 読み書き
// =====================================================================
function parseJsonSafe_(v) {
  var s = trimStr_(v);
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch (e) {
    return null;
  }
}

function rowToRecord_(r) {
  var kind = labelToKey_(HISTORY_KIND_LABELS, r['種別']);
  var ms = toMs_(r['投稿日時']);
  if (!kind || isNaN(ms)) return null;
  return {
    kind: kind,
    postedAtMs: ms,
    status: trimStr_(r['ステータス']),
    runBy: trimStr_(r['実行元']),
    theme: trimStr_(r['テーマ／検索']),
    scene: trimStr_(r['シーン']),
    pattern: trimStr_(r['パターン']),
    parentText: str_(r['本文（親投稿）']),
    replyText: str_(r['子投稿']),
    title: trimStr_(r['商品名']),
    key: trimStr_(r['商品キー']),
    aliasKeys: splitList_(r['補助キー']),
    affiliateUrl: trimStr_(r['アフィリエイトURL']),
    search: parseJsonSafe_(r['検索条件']),
    endingType: endingIdFromLabel_(r['オチの型']), // 空欄・不明な表記は ''（本文から推定して使う）
    endingOrigin: trimStr_(r['オチ型の由来']),
    _row: r._row,
  };
}

// 履歴シートの末尾（最大 HISTORY_READ_ROWS 行）を読む。「投稿済み」のステータスのものだけ返す（opts.all=true で全ステータス）
function loadHistoryRecords_(opts) {
  opts = opts || {};
  var t = readTable_(SHEET.history, { lastN: opts.lastN || INTERNAL.HISTORY_READ_ROWS });
  var out = [];
  t.rows.forEach(function (r) {
    var rec = rowToRecord_(r);
    if (!rec) return;
    if (!opts.all && !isPostedStatus_(rec.status)) return;
    out.push(rec);
  });
  return out;
}

function recordToRow_(rec) {
  return {
    '投稿日時': new Date(rec.postedAtMs),
    '種別': HISTORY_KIND_LABELS[rec.kind],
    'テーマ／検索': rec.theme || '',
    '本文（親投稿）': rec.parentText || '',
    '子投稿': rec.replyText || '',
    '商品名': rec.title || '',
    '商品キー': rec.key ? String(rec.key) : '',
    '補助キー': (rec.aliasKeys || []).join(','),
    'アフィリエイトURL': rec.affiliateUrl || '',
    '価格': rec.price !== undefined && rec.price !== null ? rec.price : '',
    '取得元': rec.source || '',
    '親投稿ID': rec.parentPostId ? String(rec.parentPostId) : '',
    '子投稿ID': rec.childPostId ? String(rec.childPostId) : '',
    'ステータス': rec.status || STATUS_OK,
    '実行元': rec.runBy || '',
    'シーン': rec.scene || '',
    'パターン': rec.pattern || '',
    '検索条件': rec.search ? JSON.stringify(rec.search) : '',
    '選出理由': rec.relevanceReason || '',
    '文面生成元': rec.textSource || '',
    'モデル': rec.model || '',
    '備考': rec.note || '',
    'オチの型': rec.endingType ? endingLabel_(rec.endingType) : '',
    'オチ型の由来': rec.endingType ? '指定' : '',
    'ツールver': TOOL_VERSION,
  };
}

// 履歴に1件追加する。失敗したら例外（呼び出し側で「投稿は成功したが履歴に残せなかった」と警告する）
function appendHistoryRecord_(rec) {
  appendObjects_(SHEET.history, [recordToRow_(rec)]);
}

// =====================================================================
// 2. 商品履歴（クールダウン）
// =====================================================================
// COOLDOWN_DAYS 日以上経過した商品履歴を除外する
function cleanProductHistory_(records, nowMs) {
  var now = nowMs || Date.now();
  var cooldownMs = getSetting_('COOLDOWN_DAYS') * 24 * 60 * 60 * 1000;
  var active = [];
  var expired = 0;
  records.forEach(function (h) {
    if (h.kind !== 'product' || !h.key) return;
    if (now - h.postedAtMs >= cooldownMs) expired++;
    else active.push(h);
  });
  active.sort(function (a, b) { return a.postedAtMs - b.postedAtMs; });
  return { active: active, expired: expired };
}

// 今日の自動投稿の回数（1日の上限チェック用）。手動テストは数えない
function countAutoPostsToday_() {
  var today = todayKey_();
  var recs = loadHistoryRecords_({ lastN: 200 });
  return recs.filter(function (r) {
    return r.runBy === '自動' && formatDate_(r.postedAtMs, 'yyyy-MM-dd') === today;
  }).length;
}

// =====================================================================
// 3. テーマの使用状況（直近のテーマを避ける）
// =====================================================================
function recordsOfKind_(history, kind) {
  return history
    .filter(function (r) { return r.kind === kind && isFinite(r.postedAtMs); })
    .map(function (r, i) { return { r: r, i: i }; })
    .sort(function (a, b) { return a.r.postedAtMs - b.r.postedAtMs || a.i - b.i; })
    .map(function (x) { return x.r; });
}

// そのレコードが使ったテーマのキー群（共感・問いかけ=テーマ / 商品=検索ラベルとキーワード）
function themeKeysOf_(rec) {
  if (rec.kind === 'product') {
    var out = [];
    if (rec.search && rec.search.query) out.push(rec.search.query);
    if (rec.search && rec.search.keyword) out.push(rec.search.keyword);
    if (!out.length && rec.theme) out.push(rec.theme);
    return out.filter(function (v) { return trimStr_(v); }).map(normalizeThemeKey_);
  }
  return rec.theme ? [normalizeThemeKey_(rec.theme)] : [];
}

// 直近 window 件（その種別）で使われたテーマキーの集合（{キー: true}）
function recentThemeKeys_(history, kind, window) {
  var recent = recordsOfKind_(history, kind).slice(-Math.max(0, window));
  var set = {};
  recent.forEach(function (r) { themeKeysOf_(r).forEach(function (k) { set[k] = true; }); });
  return set;
}

// 直近 count 件のシーン（重複なし・新しい順）
function recentScenes_(history, kind, count) {
  var scenes = recordsOfKind_(history, kind)
    .map(function (r) { return trimStr_(r.scene); })
    .filter(Boolean)
    .reverse();
  var out = [];
  for (var i = 0; i < scenes.length && out.length < count; i++) {
    if (out.indexOf(scenes[i]) === -1) out.push(scenes[i]);
  }
  return out;
}

// 直近の商品投稿が使った検索テーマのキー集合
function recentSearchQueryKeys_(history, window) {
  return recentThemeKeys_(history, 'product', window);
}

function searchQueryIsIn_(q, keys) {
  return !!(keys[normalizeThemeKey_(q && q.label)] || keys[normalizeThemeKey_(q && q.keyword)]);
}

// 「直近 window 件で使われていないテーマ」の集計。items: 共感・問いかけ=文字列の配列 / 検索テーマ={label, keyword}の配列
function countUnused_(items, history, kind, window) {
  var keys = recentThemeKeys_(history, kind, window);
  var used = items.filter(function (it) {
    return typeof it === 'string' ? !!keys[normalizeThemeKey_(it)] : searchQueryIsIn_(it, keys);
  }).length;
  return { total: items.length, unused: items.length - used, used: used };
}

// themes: 文字列の配列。直近 window 件で使われていないテーマからランダムに選ぶ。
// すべて直近で使われている場合は、使ったのが最も古いテーマの中から選ぶ。戻り値: { theme, unusedCount, fallback }
function pickThemeAvoidingRecent_(themes, history, kind, window) {
  if (!themes || themes.length === 0) throw new Error('テーマが空です（「テーマ管理」シートに有効なテーマがありません）');
  var recent = recordsOfKind_(history, kind).slice(-Math.max(0, window));
  var keys = {};
  recent.forEach(function (r) { themeKeysOf_(r).forEach(function (k) { keys[k] = true; }); });
  var unused = themes.filter(function (t) { return !keys[normalizeThemeKey_(t)]; });
  if (unused.length > 0) return { theme: pickRandom_(unused), unusedCount: unused.length, fallback: false };

  var lastIndex = {};
  recent.forEach(function (r, i) { themeKeysOf_(r).forEach(function (k) { lastIndex[k] = i; }); });
  var ranked = themes.slice().sort(function (a, b) {
    var ia = lastIndex[normalizeThemeKey_(a)];
    var ib = lastIndex[normalizeThemeKey_(b)];
    return (ia === undefined ? -1 : ia) - (ib === undefined ? -1 : ib);
  });
  return { theme: pickRandom_(ranked.slice(0, Math.max(1, Math.ceil(ranked.length / 2)))), unusedCount: 0, fallback: true };
}

// =====================================================================
// 4. 「テーマ管理」シート
// =====================================================================
function isDisabledCell_(v) {
  if (v === false) return true;
  var s = trimStr_(v).toLowerCase();
  return s === 'false' || s === 'いいえ' || s === 'off' || s === '無効' || s === '0';
}

// テーマ管理の全行（無効も含む）。{ enabled, kind('empathy'|'question'|'search'), text, keyword, genreId, sort, source, _row }
function loadThemeRows_() {
  var t = readTable_(SHEET.themes);
  var out = [];
  t.rows.forEach(function (r) {
    var kind = labelToKey_(THEME_KIND_LABELS, r['種別']);
    var text = trimStr_(r['テーマ／ラベル']);
    var keyword = trimStr_(r['キーワード（商品検索のみ）']);
    if (!kind || (!text && !keyword)) return;
    out.push({
      enabled: !isDisabledCell_(r['有効']),
      kind: kind,
      text: text || keyword,
      keyword: keyword,
      genreId: trimStr_(r['ジャンルID']),
      sort: trimStr_(r['ソート']),
      source: trimStr_(r['追加元']),
      _row: r._row,
    });
  });
  return out;
}

// 有効なテーマだけ { empathy:[文字列], question:[文字列], search:[{label,keyword,genreId,sort}] }
function loadActiveThemes_() {
  var out = { empathy: [], question: [], search: [] };
  loadThemeRows_().forEach(function (r) {
    if (!r.enabled) return;
    if (r.kind === 'search') {
      var q = { label: r.text, keyword: r.keyword || r.text };
      if (r.genreId) q.genreId = r.genreId;
      if (r.sort) q.sort = r.sort;
      out.search.push(q);
    } else {
      out[r.kind].push(r.text);
    }
  });
  return out;
}

// 「テーマ管理」の 使用回数・最終使用・直近で使用済み を、履歴から計算して更新する
function updateThemeUsageColumns_() {
  var t = readTable_(SHEET.themes);
  if (!t.sheet || !t.rows.length) return;
  var history = loadHistoryRecords_({ lastN: 3000 });
  var window = getSetting_('RECENT_THEME_WINDOW');
  var historyKindOf = { empathy: 'empathy', question: 'question', search: 'product' };

  // 種別ごとに「テーマキー → {count, last}」を作る
  var stats = { empathy: {}, question: {}, search: {} };
  var recentKeys = {};
  Object.keys(historyKindOf).forEach(function (k) {
    recordsOfKind_(history, historyKindOf[k]).forEach(function (r) {
      themeKeysOf_(r).forEach(function (key) {
        var s = stats[k][key] || (stats[k][key] = { count: 0, last: 0 });
        s.count++;
        if (r.postedAtMs > s.last) s.last = r.postedAtMs;
      });
    });
    recentKeys[k] = recentThemeKeys_(history, historyKindOf[k], window);
  });

  var col = headerIndex_(t.headers);
  var lastRow = t.sheet.getLastRow();
  var n = lastRow - 1;
  if (n < 1) return;
  var counts = [];
  var lasts = [];
  var recents = [];
  for (var i = 0; i < n; i++) {
    counts.push(['']);
    lasts.push(['']);
    recents.push(['']);
  }
  t.rows.forEach(function (r) {
    var kind = labelToKey_(THEME_KIND_LABELS, r['種別']);
    if (!kind) return;
    var text = trimStr_(r['テーマ／ラベル']);
    var keyword = trimStr_(r['キーワード（商品検索のみ）']);
    var keys = [normalizeThemeKey_(text)];
    if (kind === 'search' && keyword) keys.push(normalizeThemeKey_(keyword));
    var count = 0;
    var last = 0;
    var isRecent = false;
    var seen = {};
    keys.forEach(function (key) {
      if (!key || seen[key]) return;
      seen[key] = true;
      var s = stats[kind][key];
      if (s) {
        count = Math.max(count, s.count);
        last = Math.max(last, s.last);
      }
      if (recentKeys[kind][key]) isRecent = true;
    });
    var idx = r._row - 2;
    counts[idx] = [count];
    lasts[idx] = [last ? new Date(last) : ''];
    recents[idx] = [isRecent ? '●' : ''];
  });
  [['使用回数', counts], ['最終使用', lasts], ['直近で使用済み', recents]].forEach(function (pair) {
    var c = col[pair[0]];
    if (c === undefined) return;
    t.sheet.getRange(2, c + 1, n, 1).setValues(pair[1]);
  });
}

// 商品あり例文が「体験ベース」か「検討ベース」かは、本文の言い回しから自動で決める（シートに印は付けない）
//   体験の言い回し（「買ってよかった」「使ってる」など）があれば experience、なければ considering
function exampleStance_(parentText, replyText) {
  var P = COPY_PATTERNS;
  return P.experienceClaim.test(parentText + '\n' + replyText) || P.experienceInReply.test(replyText) ? 'experience' : 'considering';
}

// 体験談（使った・買ってよかった）を書いてよいか: 「例文」シートの商品あり例文に、体験の言い回しのものが1つでもあれば true
//   無ければ検討ベースだけで書く（「使った・試した」の断定は自動チェックで弾く）
function claimOwnExperience_() {
  return loadExamples_().product.some(function (e) { return e.stance === 'experience'; });
}

// 「例文」シートから、例文（「パターンの設定」より上の行）を種別ごとに取り出す
//   戻り値: { product:[{scene,stance,pattern,parentText,replyText}], empathy:[{scene,pattern,text}], question:[...] }
function loadExamples_() {
  var t = readExampleRows_();
  var out = { product: [], empathy: [], question: [] };
  t.examples.forEach(function (r) {
    var kind = labelToKey_(EXAMPLE_KIND_LABELS, r['種別']);
    var body = str_(r['本文（親投稿・つぶやき）']);
    if (!kind || !body.trim()) return;
    var scene = trimStr_(r['シーン']);
    var pattern = trimStr_(r['パターン（特徴）']);
    if (kind === 'product') {
      var reply = str_(r['子投稿（商品のみ）']);
      if (!reply.trim()) return;
      out.product.push({ scene: scene, stance: exampleStance_(unescapeNewlines_(body), unescapeNewlines_(reply)), pattern: pattern, parentText: unescapeNewlines_(body), replyText: unescapeNewlines_(reply) });
    } else {
      out[kind].push({ scene: scene, pattern: pattern, text: unescapeNewlines_(body) });
    }
  });
  return out;
}
