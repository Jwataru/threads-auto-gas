/**
 * Sheets.gs
 * スプレッドシートの読み書きとシート構造の管理（setupSheets / migrateSheets の本体）。
 *
 * ■ 設計方針（アップデートしても購入者のデータを壊さない）
 *   1. 列は「見出し名」で読み書きする（列番号に依存しない）→ 列の追加・並べ替え・非表示に強い
 *   2. migrateSheets() は「追加するだけ」: 足りないシート・見出し・設定行だけを足す。既存の値は上書きしない
 *      （「設定」シートの 項目名・説明 は説明文なので最新に更新するが、「値」は触らない）
 *   3. 構造そのものを変える場合（列名の変更・値の変換など）は MIGRATIONS に移行処理を書く。
 *      適用済みの SCHEMA_VERSION は「生成設定」シートに保存され、未適用の移行だけが順番に1回ずつ実行される
 */

// =====================================================================
// 1. シート定義（見出し・書式）
// =====================================================================
var THEME_KIND_LABELS = { empathy: '共感', question: '問いかけ', search: '商品検索' };
var EXAMPLE_KIND_LABELS = { product: '商品', empathy: '共感', question: '問いかけ' };
var HISTORY_KIND_LABELS = { empathy: '共感', question: '問いかけ', product: '商品' };

function labelToKey_(map, label) {
  var s = String(label === null || label === undefined ? '' : label).trim();
  for (var k in map) if (map[k] === s || k === s) return k;
  return null;
}

function getSheetSchemas_() {
  var S = SHEET;
  var schemas = {};
  schemas[S.settings] = {
    headers: ['項目名', '値', '説明', 'キー'],
    widths: [280, 300, 520, 200],
    textCols: [],
  };
  schemas[S.generated] = {
    headers: ['項目名', '値', '説明', 'キー'],
    widths: [260, 560, 420, 220],
    textCols: ['値'],
  };
  schemas[S.themes] = {
    headers: ['有効', '種別', 'テーマ／ラベル', 'キーワード（商品検索のみ）', 'ジャンルID', 'ソート', '使用回数', '最終使用', '直近で使用済み', '追加元', '追加日', '時間帯'],
    widths: [50, 90, 420, 220, 90, 110, 80, 150, 100, 90, 140],
    textCols: ['テーマ／ラベル', 'キーワード（商品検索のみ）', 'ジャンルID', 'ソート'],
    dateCols: ['最終使用', '追加日'],
  };
  schemas[S.examples] = {
    headers: ['種別', 'シーン', '本文（親投稿・つぶやき）', 'パターン（特徴）', '子投稿（商品のみ）', '追加元'],
    widths: [80, 220, 520, 260, 360, 90],
    textCols: ['シーン', '本文（親投稿・つぶやき）', 'パターン（特徴）', '子投稿（商品のみ）'],
  };
  schemas[S.history] = {
    headers: ['投稿日時', '種別', 'テーマ／検索', '本文（親投稿）', '子投稿', '商品名', '商品キー', '補助キー', 'アフィリエイトURL', '価格', '取得元', '親投稿ID', '子投稿ID', 'ステータス', '実行元', 'シーン', 'パターン', '検索条件', '選出理由', '文面生成元', 'モデル', '備考', 'オチの型', 'オチ型の由来', 'ツールver'],
    widths: [150, 70, 200, 420, 300, 240, 130, 130, 260, 70, 70, 160, 160, 130, 70, 200, 200, 260, 220, 80, 130, 200, 170, 90, 80],
    textCols: ['本文（親投稿）', '子投稿', '商品キー', '補助キー', '親投稿ID', '子投稿ID', 'テーマ／検索', '商品名', 'シーン', '検索条件', '選出理由', '備考', 'オチの型', 'オチ型の由来', 'ツールver'],
    dateCols: ['投稿日時'],
  };
  schemas[S.changes] = {
    headers: ['日時', 'バージョン', '内容'],
    widths: [150, 90, 900],
    textCols: ['バージョン', '内容'],
    dateCols: ['日時'],
  };
  schemas[S.logs] = {
    headers: ['日時', 'レベル', '実行', 'メッセージ'],
    widths: [150, 70, 160, 900],
    textCols: ['メッセージ'],
    dateCols: ['日時'],
  };
  return schemas;
}

// =====================================================================
// 2. 基本操作
// =====================================================================
function getSpreadsheet_() {
  var ss = null;
  try {
    ss = SpreadsheetApp.getActiveSpreadsheet();
  } catch (e) {
    ss = null;
  }
  if (ss) return ss;
  var id = getSecret_('SPREADSHEET_ID'); // スタンドアロン運用（clasp など）用の任意設定
  if (id) return SpreadsheetApp.openById(id);
  throw new Error('スプレッドシートに紐づいたスクリプトではありません。スプレッドシートの「拡張機能 → Apps Script」からスクリプトを作成してください');
}

function getSheet_(name) {
  return getSpreadsheet_().getSheetByName(name);
}

function ensureSheet_(name) {
  var ss = getSpreadsheet_();
  var sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  return sheet;
}

function trimStr_(v) {
  return String(v === null || v === undefined ? '' : v).trim();
}

// 1行目の見出し → 列番号（0始まり）
function headerIndex_(headers) {
  var idx = {};
  headers.forEach(function (h, i) {
    if (h && idx[h] === undefined) idx[h] = i;
  });
  return idx;
}

// 足りない見出しだけを右端に追加する（既存の見出し・列順は変えない）。追加した見出しの配列を返す
function ensureHeaders_(sheet, headers) {
  var lastCol = sheet.getLastColumn();
  var current = lastCol > 0 ? sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(trimStr_) : [];
  var added = [];
  var next = current.slice();
  headers.forEach(function (h) {
    if (next.indexOf(h) === -1) {
      next.push(h);
      added.push(h);
    }
  });
  if (added.length) {
    if (current.length === 0) {
      sheet.getRange(1, 1, 1, next.length).setValues([next]);
    } else {
      // 既存の見出し行の右隣から追加する（既存の列順は変えない）
      sheet.getRange(1, current.length + 1, 1, added.length).setValues([added]);
    }
  }
  return added;
}

// チェックボックス（未チェック＝false）だけが入っている行は「空行」とみなす。
// 実機の Google スプレッドシートでは、チェックボックスを設定した空のセルも「値あり」として getLastRow に数えられるため
function rowIsBlank_(values) {
  for (var i = 0; i < values.length; i++) {
    var v = values[i];
    if (v !== '' && v !== null && v !== false) return false;
  }
  return true;
}

// 実際にデータがある最後の行（チェックボックスだけの行は数えない）。無ければ 1（見出し行）
function lastDataRow_(sheet) {
  var last = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (last < 2 || lastCol < 1) return 1;
  var CHUNK = 200;
  var end = last;
  while (end >= 2) {
    var start = Math.max(2, end - CHUNK + 1);
    var values = sheet.getRange(start, 1, end - start + 1, lastCol).getValues();
    for (var i = values.length - 1; i >= 0; i--) {
      if (!rowIsBlank_(values[i])) return start + i;
    }
    end = start - 1;
  }
  return 1;
}

// 表を読む。rows は { 見出し名: 値, _row: シート上の行番号 } の配列（空行は除く）
//   opts.lastN: 末尾からこの行数だけ読む（履歴の高速化）
function readTable_(name, opts) {
  opts = opts || {};
  var sheet = getSheet_(name);
  if (!sheet) return { sheet: null, headers: [], rows: [] };
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 1 || lastCol < 1) return { sheet: sheet, headers: [], rows: [] };
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(trimStr_);
  var rows = [];
  if (lastRow >= 2) {
    var startRow = 2;
    if (opts.lastN && lastRow - 1 > opts.lastN) startRow = lastRow - opts.lastN + 1;
    var values = sheet.getRange(startRow, 1, lastRow - startRow + 1, lastCol).getValues();
    for (var i = 0; i < values.length; i++) {
      if (rowIsBlank_(values[i])) continue;
      var obj = { _row: startRow + i };
      for (var c = 0; c < headers.length; c++) if (headers[c]) obj[headers[c]] = values[i][c];
      rows.push(obj);
    }
  }
  return { sheet: sheet, headers: headers, rows: rows };
}

function applyColumnFormats_(sheet, startRow, numRows, headers, schema) {
  if (!schema || numRows < 1) return;
  (schema.textCols || []).forEach(function (h) {
    var i = headers.indexOf(h);
    if (i !== -1) sheet.getRange(startRow, i + 1, numRows, 1).setNumberFormat('@');
  });
  (schema.dateCols || []).forEach(function (h) {
    var i = headers.indexOf(h);
    if (i !== -1) sheet.getRange(startRow, i + 1, numRows, 1).setNumberFormat('yyyy-mm-dd hh:mm:ss');
  });
}

function ensureRowCapacity_(sheet, lastNeededRow) {
  var max = sheet.getMaxRows();
  if (lastNeededRow > max) sheet.insertRowsAfter(max, lastNeededRow - max + 50);
}

// オブジェクトの配列を、見出し名に合わせて末尾に追加する（見出しに無いキーは無視・無い列は空欄）
function appendObjects_(name, objs) {
  if (!objs.length) return;
  var sheet = getSheet_(name);
  if (!sheet) throw new Error('シート「' + name + '」がありません。メニュー「初期セットアップ → ① シート生成」を実行してください');
  var schema = getSheetSchemas_()[name];
  var lastCol = sheet.getLastColumn();
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(trimStr_);
  var arr = objs.map(function (o) {
    return headers.map(function (h) {
      var v = h && o[h] !== undefined && o[h] !== null ? o[h] : '';
      return v;
    });
  });
  var start = lastDataRow_(sheet) + 1;
  ensureRowCapacity_(sheet, start + arr.length - 1);
  applyColumnFormats_(sheet, start, arr.length, headers, schema);
  sheet.getRange(start, 1, arr.length, headers.length).setValues(arr);
}

// 表の中身（2行目以降）を丸ごと書き換える。objs は readTable_ で読んだオブジェクトを加工したもの（_row は無視）。
// 列は見出し名で対応づけるので、ユーザーが追加した列の値も（objs に含まれていれば）保たれる
function rewriteTable_(name, objs) {
  var sheet = getSheet_(name);
  if (!sheet) throw new Error('シート「' + name + '」がありません');
  var schema = getSheetSchemas_()[name];
  var lastCol = sheet.getLastColumn();
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(trimStr_);
  var oldLast = sheet.getLastRow();
  if (oldLast >= 2) sheet.getRange(2, 1, oldLast - 1, lastCol).clearContent();
  if (!objs.length) return;
  var arr = objs.map(function (o) {
    return headers.map(function (h) { return h && o[h] !== undefined && o[h] !== null ? o[h] : ''; });
  });
  ensureRowCapacity_(sheet, 1 + arr.length);
  applyColumnFormats_(sheet, 2, arr.length, headers, schema);
  sheet.getRange(2, 1, arr.length, headers.length).setValues(arr);
}

// ---------------------------------------------------------------------
// 「例文」シート: 商品 → 共感 → 問いかけ の順に、種別ごとにまとめて並べる（各種別5行。自動生成は上の2行だけ入り、残りは空き枠。種別ごとに【上から5件まで】がAIに渡される）
//   各行の「パターン（特徴）」に、その例文の意図・型を書く（AIはそれを見て、書き分ける）
// ---------------------------------------------------------------------
var EXAMPLE_KIND_ORDER = ['product', 'empathy', 'question'];
var EXAMPLE_KIND_BG = { product: '#fff8e1', empathy: '#fce4ec', question: '#e8f0fe' };
var EXAMPLE_PATTERN_HEADER = 'パターン（特徴）';
var EXAMPLE_BODY_HEADER = '本文（親投稿・つぶやき）';

// 設定生成のとき、AIに「こんな型の例文を作って」と渡す参考（例文の「パターン（特徴）」に入る文の見本）
var PATTERN_TYPE_HINTS = {
  product: [
    '悩み・課題 → 前向きな着地（ターゲットのあるある悩みから入り、後半で前向きに着地する）',
    '前向きな出来事・気づき（日常のちょっといい瞬間・小さな達成・うれしい発見）',
    '小さな失敗談 → 気づき（ちょっとした失敗から入り、次はこうしてみようと前向きにまとめる）',
    '1日の中の一場面の描写（朝・夜など、具体的な場面を切り取って、気持ちの動きを書く）',
    '「こういうのがあったらいいな」という願い・探している気持ち（欲しい状態を具体的に書く）'
  ],
  empathy: [
    '悩み・あるある → ちょっとした救い（あるあるの悩みから入り、後半で前向きに着地する）',
    '前向きな出来事・小さな喜びや気づき（日常のちょっといい瞬間・小さな達成・うれしい発見）',
    'ちょっとした失敗談 → 笑える気づき（失敗から入り、軽いユーモアでまとめる）',
    '1日の中の一場面の描写（朝・夜など、具体的な場面を切り取って、気持ちの動きを書く）',
    'ひとりごと・本音（がんばりすぎない、肩の力が抜けた一言）'
  ],
  question: [
    '「A派？B派？」など一言で答えられる質問（例：「どちらですか？」「何回くらいですか？」）',
    '「どうしてますか？」とやり方・工夫を聞く質問（例：「何かいい方法ありますか？」「教えてほしいです🙏」）',
    '経験談を聞く質問（例：「こんなことありませんでしたか？」「みなさんはどうでしたか？」）',
    'おすすめを聞く質問（例：「何かおすすめありますか？」「いいものあれば教えてほしいです🙏」）',
    '頻度や量を聞く質問（例：「週に何回くらいですか？」「どのくらいの時間ですか？」）'
  ]
};
// v1.24.0 より前の「パターンの設定」の初期値（旧シートを新しい形に変換するときだけ使う）
var LEGACY_PATTERN_DEFAULTS = {
  product: { A: PATTERN_TYPE_HINTS.product[0], B: PATTERN_TYPE_HINTS.product[1] },
  empathy: { A: PATTERN_TYPE_HINTS.empathy[0], B: PATTERN_TYPE_HINTS.empathy[1] },
  question: { A: PATTERN_TYPE_HINTS.question[0], B: PATTERN_TYPE_HINTS.question[1] }
};

// 「例文」シートの行を読む（{ sheet, headers, examples:[行オブジェクト] }）
function readExampleRows_() {
  var t = readTable_(SHEET.examples);
  return { sheet: t.sheet, headers: t.headers, examples: t.rows };
}

// 例文オブジェクトを、種別ごと（商品 → 共感 → 問いかけ）にまとめた並びにする（各種別は最低5行。足りない分は空き枠）
//   戻り値: { rows:[obj], spans:[{kind,start,size}] }（start は2行目を0とする位置）
function planExampleLayout_(objs) {
  var groups = { product: [], empathy: [], question: [] };
  var others = [];
  objs.forEach(function (o) {
    if (!str_(o[EXAMPLE_BODY_HEADER]).trim()) return;
    var k = labelToKey_(EXAMPLE_KIND_LABELS, o['種別']);
    if (k) groups[k].push(o); else others.push(o);
  });
  var rows = [];
  var spans = [];
  EXAMPLE_KIND_ORDER.forEach(function (k) {
    var start = rows.length;
    groups[k].forEach(function (o) {
      var c = {}; Object.keys(o).forEach(function (h) { c[h] = o[h]; });
      c['種別'] = EXAMPLE_KIND_LABELS[k];
      rows.push(c);
    });
    // 種別ごとに、AIに渡される件数ぶんの行（空き枠）を用意する。空き枠には、自分の例文を自由に入れられる
    for (var n = groups[k].length; n < INTERNAL.MAX_EXAMPLES_IN_PROMPT; n++) {
      var e = {}; e['種別'] = EXAMPLE_KIND_LABELS[k];
      rows.push(e);
    }
    spans.push({ kind: k, start: start, size: rows.length - start });
  });
  others.forEach(function (o) { rows.push(o); });
  return { rows: rows, spans: spans };
}

// 例文のオブジェクト配列（本文のある行だけ）を、種別ごとにまとめて書き込む
function writeExampleSlots_(objs) {
  var name = SHEET.examples;
  var sheet = getSheet_(name);
  if (!sheet) throw new Error('シート「' + name + '」がありません');
  var schema = getSheetSchemas_()[name];
  var lastCol = sheet.getLastColumn();
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(trimStr_);
  var plan = planExampleLayout_(objs);
  var arr = plan.rows.map(function (o) {
    return headers.map(function (h) { return h && o[h] !== undefined && o[h] !== null ? o[h] : ''; });
  });
  var oldLast = sheet.getLastRow();
  ensureRowCapacity_(sheet, 1 + Math.max(arr.length, 1));
  applyColumnFormats_(sheet, 2, Math.max(arr.length, 1), headers, schema);
  if (arr.length) sheet.getRange(2, 1, arr.length, headers.length).setValues(arr);
  var rest = oldLast - (1 + arr.length);
  if (rest > 0) sheet.getRange(2 + arr.length, 1, rest, headers.length).clearContent();
  styleExampleSlots_(sheet, plan, headers.length);
  return arr.length;
}

// 種別ごとの色分けと区切り線
function styleExampleSlots_(sheet, plan, lastCol) {
  try {
    var maxRows = sheet.getMaxRows();
    if (maxRows > 1) sheet.getRange(2, 1, maxRows - 1, lastCol).setBackground(null).setFontColor('#000000').setFontWeight('normal').setBorder(false, false, false, false, false, false);
    sheet.setConditionalFormatRules([]);
    plan.spans.forEach(function (s) {
      if (!s.size) return;
      var r = sheet.getRange(2 + s.start, 1, s.size, lastCol);
      r.setBackground(EXAMPLE_KIND_BG[s.kind]);
      r.setBorder(true, null, null, null, null, null, '#5f6368', SpreadsheetApp.BorderStyle.SOLID_MEDIUM);
    });
  } catch (e) {
    try { Logger.log('例文シートの色分けに失敗: ' + e.message); } catch (e2) { /* ignore */ }
  }
}

function columnLetter_(n) {
  var s = '';
  while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

// 旧バージョンの「有効」列を取り除く（全部有効として扱うため）。戻り値: 無効だった例文の件数（列が無ければ -1）
function dropExampleEnabledColumn_() {
  var sheet = getSheet_(SHEET.examples);
  if (!sheet || sheet.getLastColumn() < 1) return -1;
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(trimStr_);
  var idx = headers.indexOf('有効');
  if (idx === -1) return -1;
  var t = readTable_(SHEET.examples);
  var disabled = 0;
  t.rows.forEach(function (r) { if (isDisabledCell_(r['有効']) && str_(r['本文（親投稿・つぶやき）']).trim()) disabled++; });
  sheet.deleteColumn(idx + 1);
  return disabled;
}

// 旧バージョンの「例文」シート（パターンA〜Dの記号＋下の「パターンの設定」表）を、「パターン（特徴）」列の形に変換する
//   記号の意味（下の表の文）を、各例文の「パターン（特徴）」に書き写す。戻り値: 変換した例文の件数（変換が要らなければ -1）
function convertLegacyExamplePatterns_() {
  var sheet = getSheet_(SHEET.examples);
  if (!sheet || sheet.getLastColumn() < 1) return -1;
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(trimStr_);
  if (headers.indexOf('パターン') === -1 || headers.indexOf(EXAMPLE_PATTERN_HEADER) !== -1) return -1;
  var t = readTable_(SHEET.examples);
  var markerRow = 0;
  t.rows.forEach(function (r) { if (!markerRow && str_(r['種別']).indexOf('■') === 0) markerRow = r._row; });
  var defs = { product: {}, empathy: {}, question: {} };
  var examples = [];
  t.rows.forEach(function (r) {
    if (markerRow && r._row > markerRow) {
      var k = labelToKey_(EXAMPLE_KIND_LABELS, r['種別']);
      var p = trimStr_(r['パターン']).toUpperCase();
      var d = trimStr_(r[EXAMPLE_BODY_HEADER]);
      if (k && /^[A-D]$/.test(p) && d) defs[k][p] = d;
    } else if (!markerRow || r._row < markerRow) {
      examples.push(r);
    }
  });
  var objs = [];
  examples.forEach(function (r) {
    if (!str_(r[EXAMPLE_BODY_HEADER]).trim()) return;
    var k = labelToKey_(EXAMPLE_KIND_LABELS, r['種別']);
    var p = trimStr_(r['パターン']).toUpperCase();
    var o = {};
    o['種別'] = r['種別'];
    o['シーン'] = r['シーン'];
    o[EXAMPLE_BODY_HEADER] = r[EXAMPLE_BODY_HEADER];
    o[EXAMPLE_PATTERN_HEADER] = (k && (defs[k][p] || (LEGACY_PATTERN_DEFAULTS[k] || {})[p])) || '';
    o['子投稿（商品のみ）'] = r['子投稿（商品のみ）'];
    o['追加元'] = r['追加元'];
    objs.push(o);
  });
  // 見出しを新しい並びに書き換え、古い入力規則・書式を消してから、種別ごとにまとめて書き直す
  var schema = getSheetSchemas_()[SHEET.examples];
  var width = Math.max(sheet.getLastColumn(), schema.headers.length);
  var newHeaders = schema.headers.slice();
  while (newHeaders.length < width) newHeaders.push('');
  sheet.getRange(1, 1, 1, width).setValues([newHeaders]);
  var maxRows = Math.max(sheet.getMaxRows() - 1, 1);
  var body = sheet.getRange(2, 1, maxRows, width);
  if (typeof body.clearDataValidations === 'function') body.clearDataValidations();
  body.clearContent();
  writeExampleSlots_(objs);
  return objs.length;
}

// 既存の「例文」シートを、種別ごと（商品・共感・問いかけ）にまとまった並びに直す（すでに同じ並びなら見た目だけ更新）。戻り値: true=並べ直した
function layoutExampleSlots_() {
  var ex = readExampleRows_();
  if (!ex.sheet) return false;
  var plan = planExampleLayout_(ex.examples);
  var sig = function (o, row) { return row + ':' + str_(o['種別']) + ':' + str_(o[EXAMPLE_BODY_HEADER]); };
  var want = plan.rows.map(function (o, i) { return sig(o, i + 2); });
  var t = readTable_(SHEET.examples);
  var have = t.rows.map(function (o) { return sig(o, o._row); });
  if (want.join('|') === have.join('|')) {
    styleExampleSlots_(t.sheet, plan, t.sheet.getLastColumn());
    return false;
  }
  writeExampleSlots_(ex.examples);
  return true;
}

// 空行（チェックボックスだけの行）を取り除き、データを2行目から詰める。すでに詰まっていれば何もしない。戻り値: 詰めた行数
// （v1.3.0 までは、設定生成のたびにチェックボックスだけの行が「手入力の行」として残り、実データが 1000 行目より下に押し出される不具合があった）
// 安全のため、先に新しい位置へ書き込んでから、余った古い行だけを消す
function compactTable_(name) {
  var t = readTable_(name);
  if (!t.sheet || !t.rows.length) return 0;
  var tight = t.rows.every(function (r, i) { return r._row === i + 2; });
  if (tight) return 0;
  var schema = getSheetSchemas_()[name];
  var sheet = t.sheet;
  var lastCol = sheet.getLastColumn();
  var headers = t.headers;
  var arr = t.rows.map(function (o) {
    var line = [];
    for (var c = 0; c < lastCol; c++) {
      var h = headers[c];
      var v = h && o[h] !== undefined && o[h] !== null ? o[h] : '';
      line.push(v);
    }
    return line;
  });
  var oldLast = sheet.getLastRow();
  ensureRowCapacity_(sheet, 1 + arr.length);
  applyColumnFormats_(sheet, 2, arr.length, headers, schema);
  sheet.getRange(2, 1, arr.length, lastCol).setValues(arr);
  var rest = oldLast - (1 + arr.length);
  if (rest > 0) sheet.getRange(2 + arr.length, 1, rest, lastCol).clearContent();
  return arr.length;
}

// 1列だけを更新する（行番号つき）。values は [{row, value}]
function writeColumnValues_(sheet, headers, headerName, items) {
  var col = headers.indexOf(headerName);
  if (col === -1 || !items.length) return;
  items.forEach(function (it) {
    sheet.getRange(it.row, col + 1).setValue(it.value);
  });
}

// =====================================================================
// 3. キー／値形式のシート（設定・生成設定）
// =====================================================================
// 「設定」シート → { キー: 値(生の値) }
function readSettingsRaw_() {
  var t = readTable_(SHEET.settings);
  var out = {};
  t.rows.forEach(function (r) {
    var k = trimStr_(r['キー']);
    if (k) out[k] = r['値'];
  });
  return out;
}

// 設定の値を書き込む（メニューやコードから設定を変えるとき用。行が無ければ追加）
function writeSetting_(key, value) {
  var t = readTable_(SHEET.settings);
  for (var i = 0; i < t.rows.length; i++) {
    if (trimStr_(t.rows[i]['キー']) === key) {
      t.sheet.getRange(t.rows[i]._row, t.headers.indexOf('値') + 1).setValue(value);
      resetSettingsCache_();
      return;
    }
  }
  throw new Error('「設定」シートに ' + key + ' の行がありません（メニュー「メンテナンス → 最新版にアップデート」を実行してください）');
}

// 「生成設定」シートの値を { キー: 値 } で返す
function readGeneratedKv_() {
  var t = readTable_(SHEET.generated);
  var out = {};
  t.rows.forEach(function (r) {
    var k = trimStr_(r['キー']);
    if (k) out[k] = r['値'];
  });
  // シートに出さない内部用のキー（スクリプトプロパティ保存）。古い版でシートに残っている値は、プロパティが空のときだけ使う
  HIDDEN_GENERATED_KEYS.forEach(function (k) {
    var v = getSecret_(HIDDEN_KV_PREFIX + k);
    if (v) out[k] = v;
  });
  return out;
}

// 購入者に見せない内部用のキー（アップデート判定の記録）。「生成設定」シートには出さず、スクリプトプロパティに持つ
var HIDDEN_KV_PREFIX = 'GEN_';
var HIDDEN_GENERATED_KEYS = ['SCHEMA_VERSION_APPLIED', 'TOOL_VERSION_APPLIED', 'PROFILE_HASH'];
// 以前の版で作られ、いまは不要になった行（同期のときにシートから消す）
var RETIRED_GENERATED_KEYS = ['PREV_PERSONA_SUMMARY'];

// 「生成設定」シートに値を書く（無ければ追加）。label・desc は新規追加時のみ使う
function writeGeneratedKv_(key, value, label, desc) {
  if (HIDDEN_GENERATED_KEYS.indexOf(key) !== -1) {
    setSecret_(HIDDEN_KV_PREFIX + key, value);
    return;
  }
  var t = readTable_(SHEET.generated);
  if (!t.sheet) throw new Error('シート「' + SHEET.generated + '」がありません。メニュー「初期セットアップ → ① シート生成」を実行してください');
  var valCol = t.headers.indexOf('値') + 1;
  for (var i = 0; i < t.rows.length; i++) {
    if (trimStr_(t.rows[i]['キー']) === key) {
      t.sheet.getRange(t.rows[i]._row, valCol).setNumberFormat('@').setValue(String(value));
      return;
    }
  }
  appendObjects_(SHEET.generated, [{ '項目名': label || key, '値': String(value), '説明': desc || '', 'キー': key }]);
}

// 生成設定シートで管理するキーの定義（label/desc は説明用。値は初回は空）
// 内部の照合に使う「キー」列は、購入者に見せない（列は残し、非表示にする）
function hideKeyColumn_(sheet) {
  var lastCol = sheet.getLastColumn();
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(trimStr_);
  var i = headers.indexOf('キー');
  if (i !== -1) sheet.hideColumns(i + 1);
}

var GENERATED_KEYS = [
  { key: 'PERSONA_SUMMARY', label: '発信者像（ペルソナ）', desc: 'AIが投稿文を書くときの土台。自由に編集できます。「設定を生成」を実行すると作り直されます' },
  { key: 'PRODUCT_SOURCE_AT_GENERATION', label: '生成時の商品取得元', desc: '自動入力。取得元を変えたのに検索テーマが古いままのときに警告します' },
  { key: 'GENERATED_AT', label: '最終生成日時', desc: '自動入力' },
  { key: 'GENERATED_MODEL', label: '生成に使ったモデル', desc: '自動入力' },
  { key: 'LAST_APPEND_AT', label: '最終テーマ追加日時', desc: '自動入力' },
  { key: 'MIGRATED_AT', label: '最終マイグレーション日時', desc: '自動入力' },
];

// =====================================================================
// 4. ログシート
// =====================================================================
function appendLogRows_(rows) {
  var sheet = getSheet_(SHEET.logs);
  if (!sheet) sheet = ensureLogsSheet_();
  var lastCol = sheet.getLastColumn();
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(trimStr_);
  var idx = headerIndex_(headers);
  var arr = rows.map(function (r) {
    var line = new Array(headers.length);
    for (var i = 0; i < line.length; i++) line[i] = '';
    if (idx['日時'] !== undefined) line[idx['日時']] = r[0];
    if (idx['レベル'] !== undefined) line[idx['レベル']] = r[1];
    if (idx['実行'] !== undefined) line[idx['実行']] = r[2];
    if (idx['メッセージ'] !== undefined) line[idx['メッセージ']] = truncate_(r[3], 4000);
    return line;
  });
  var start = sheet.getLastRow() + 1;
  ensureRowCapacity_(sheet, start + arr.length - 1);
  sheet.getRange(start, idx['メッセージ'] !== undefined ? idx['メッセージ'] + 1 : 1, arr.length, 1).setNumberFormat('@');
  sheet.getRange(start, 1, arr.length, headers.length).setValues(arr);

  var total = sheet.getLastRow() - 1;
  var max = INTERNAL.LOG_MAX_ROWS;
  if (total > max + 100) sheet.deleteRows(2, total - max);
}

function ensureLogsSheet_() {
  var sheet = ensureSheet_(SHEET.logs);
  ensureHeaders_(sheet, getSheetSchemas_()[SHEET.logs].headers);
  return sheet;
}

// =====================================================================
// 5. シートの作成・書式（setupSheets / migrateSheets の部品）
// =====================================================================
function styleHeader_(sheet, numCols) {
  var r = sheet.getRange(1, 1, 1, numCols);
  r.setFontWeight('bold').setBackground('#1f3a5f').setFontColor('#ffffff').setVerticalAlignment('middle').setWrap(true);
  sheet.setFrozenRows(1);
}

function applyWidths_(sheet, headers, schema) {
  headers.forEach(function (h, i) {
    var w = schema.widths && schema.widths[schema.headers.indexOf(h)];
    if (w) sheet.setColumnWidth(i + 1, w);
  });
}

// シート1枚を作る／足りない見出しを足す。追加した見出しを返す
function syncOneSheet_(name, schema) {
  var sheet = ensureSheet_(name);
  var added = ensureHeaders_(sheet, schema.headers);
  var lastCol = sheet.getLastColumn();
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(trimStr_);
  styleHeader_(sheet, lastCol);
  applyWidths_(sheet, headers, schema);
  // 書式（IDを数値にされない・日時の表示）を、現在のデータ範囲の全体に適用
  var maxRows = sheet.getMaxRows();
  if (maxRows >= 2) applyColumnFormats_(sheet, 2, maxRows - 1, headers, schema);
  return { sheet: sheet, headers: headers, added: added };
}

// 見出しセルにメモ（マウスを乗せると出る説明）を付ける。見出しが無い列は無視
function setHeaderNotes_(sheet, headers, notes) {
  Object.keys(notes).forEach(function (h) {
    var i = headers.indexOf(h);
    if (i !== -1) sheet.getRange(1, i + 1).setNote(notes[h]);
  });
}

function checkboxRule_() {
  return SpreadsheetApp.newDataValidation().requireCheckbox().build();
}

function listRule_(values) {
  return SpreadsheetApp.newDataValidation().requireValueInList(values, true).setAllowInvalid(false).build();
}

// 「設定」シート: 不足している設定行だけを足し、説明文を最新に更新する（値は上書きしない）
function syncSettingsRows_() {
  var name = SHEET.settings;
  removeLegacyColumn_(name, '区分'); // v1.20.0 で廃止した「区分」列（基本／詳細）
  var info = syncOneSheet_(name, getSheetSchemas_()[name]);
  var sheet = info.sheet;
  var t = readTable_(name);
  var col = headerIndex_(t.headers);
  var existing = {};
  t.rows.forEach(function (r) {
    var k = trimStr_(r['キー']);
    if (k) existing[k] = r;
  });

  var toAdd = [];
  var updatedDocs = 0;
  var removeRows = [];
  var keptCustom = [];
  // 取り下げた項目（v1.17.0 で追加した「インサイト祭り」関連）が残っていれば消す
  ['WEIGHT_INSIGHT', 'INSIGHT_TOPIC_TAG', 'POST_ENABLED', 'DAILY_POST_LIMIT', 'CLAIM_OWN_EXPERIENCE', 'MIN_UNUSED_THEMES_THRESHOLD', 'APPEND_BATCH_COUNT', 'TIME_AWARE_POSTING'].forEach(function (k) { if (existing[k]) removeRows.push(existing[k]._row); });
  SETTING_DEFS.forEach(function (def) {
    var row = existing[def.key];
    if (!isSettingVisible_(def.key)) {
      // 表示しない項目: 初期値のままの行は消す。値を変えてある行は、動作が変わらないよう残す
      if (row) {
        if (settingIsDefault_(def, row['値'])) removeRows.push(row._row);
        else keptCustom.push(def.label);
      }
      return;
    }
    if (!row) {
      toAdd.push({ '項目名': def.label, '値': def.def, '説明': def.desc, 'キー': def.key });
      return;
    }
    // 説明用の列だけ最新に（値は触らない）
    var docs = { '項目名': def.label, '説明': def.desc };
    Object.keys(docs).forEach(function (h) {
      if (trimStr_(row[h]) !== trimStr_(docs[h])) {
        sheet.getRange(row._row, col[h] + 1).setValue(docs[h]);
        updatedDocs++;
      }
    });
  });
  removeRows.sort(function (a, b) { return b - a; }).forEach(function (r) { sheet.deleteRow(r); });
  if (toAdd.length) {
    // 値の列はテキスト書式にしてから書く（「8:00」が時刻に化けるのを防ぐ）。bool は checkbox にするので後で上書き
    var start = lastDataRow_(sheet) + 1;
    ensureRowCapacity_(sheet, start + toAdd.length - 1);
    sheet.getRange(start, col['値'] + 1, toAdd.length, 1).setNumberFormat('@');
    appendObjects_(name, toAdd);
  }

  reorderSettingsRows_(sheet, name);

  // 項目の並びを SETTING_VISIBLE_KEYS の順にそろえる（旧シートも並べ直す。値はそのまま）
  reorderSettingRows_(sheet, col);

  // 入力規則・書式を全行に適用（行ごとに型が違うため）
  var t2 = readTable_(name);
  var valCol = col['値'] + 1;
  // 先に「値」列の入力規則（プルダウン・チェックボックス）を全部消す。別の行から残ったものが出ないように、あとで行ごとに付け直す
  var valRange = sheet.getRange(2, valCol, Math.max(1, sheet.getLastRow() - 1), 1);
  if (typeof valRange.clearDataValidations === 'function') valRange.clearDataValidations();
  t2.rows.forEach(function (r) {
    var def = findSettingDef_(trimStr_(r['キー']));
    if (!def) return;
    var cell = sheet.getRange(r._row, valCol);
    if (def.type === 'bool') {
      cell.setNumberFormat('General').setDataValidation(checkboxRule_());
      var cur = r['値'];
      if (cur === '' || cur === null) cell.setValue(def.def);
      else if (typeof cur === 'string') {
        var p = parseSettingValue_(def, cur);
        if (p.ok) cell.setValue(p.value);
      }
    } else if (def.options) {
      cell.setNumberFormat('@').setDataValidation(listRule_(def.options));
    } else if (def.type === 'int' || def.type === 'float') {
      cell.setNumberFormat('General')
      if (typeof r['値'] === 'string') { var pn = parseSettingValue_(def, r['値']); if (pn.ok) cell.setValue(pn.value); }
    } else {
      cell.setNumberFormat('@');
    }
    cell.setBackground('#fff8e1').setVerticalAlignment('top').setWrap(true);
    sheet.setRowHeight(r._row, def.type === 'text' ? 110 : 40);
  });
  var descCol = col['説明'] + 1;
  sheet.getRange(2, descCol, Math.max(1, sheet.getLastRow() - 1), 1).setWrap(true).setVerticalAlignment('top').setFontColor('#555555');
  hideKeyColumn_(sheet);
  sheet.getRange(2, col['項目名'] + 1, Math.max(1, sheet.getLastRow() - 1), 1).setWrap(true).setVerticalAlignment('top');
  return { addedRows: toAdd.length, addedHeaders: info.added, updatedDocs: updatedDocs, removedRows: removeRows.length, keptCustom: keptCustom };
}

// 「設定」シートの行を、表示項目の並び順（SETTING_VISIBLE_KEYS）にそろえる。順番が合っていれば何もしない
function reorderSettingRows_(sheet, col) {
  var last = lastDataRow_(sheet);
  if (last < 2) return false;
  var lastCol = sheet.getLastColumn();
  var rows = sheet.getRange(2, 1, last - 1, lastCol).getValues();
  var kc = col['キー'];
  var order = function (r, i) {
    var k = trimStr_(r[kc]);
    var idx = SETTING_VISIBLE_KEYS.indexOf(k);
    return (idx === -1 ? 1000 : idx) * 10000 + i; // 表示項目以外は末尾（元の順）
  };
  var sorted = rows.map(function (r, i) { return { r: r, o: order(r, i) }; })
    .sort(function (a, b) { return a.o - b.o; }).map(function (x) { return x.r; });
  var same = sorted.every(function (r, i) { return r === rows[i]; });
  if (same) return false;
  var range = sheet.getRange(2, 1, sorted.length, lastCol);
  if (typeof range.clearDataValidations === 'function') range.clearDataValidations();
  sheet.getRange(2, col['値'] + 1, sorted.length, 1).setNumberFormat('@');
  range.setValues(sorted);
  for (var i = 0; i < sorted.length; i++) sheet.setRowHeight(i + 2, 30); // 本文の行の高さは、あとの書式処理で付け直す
  return true;
}

// 廃止した列が旧シートに残っていれば削除する（見出し名で探す。無ければ何もしない）
function removeLegacyColumn_(sheetName, header) {
  var sheet = getSpreadsheet_().getSheetByName(sheetName);
  if (!sheet || sheet.getLastColumn() < 1) return false;
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(trimStr_);
  var i = headers.indexOf(header);
  if (i === -1) return false;
  sheet.deleteColumn(i + 1);
  return true;
}

// 「設定」シートの行を、SETTING_VISIBLE_KEYS の順に並べ替える（表示する項目が先頭・それ以外の残した行は末尾。順序が同じなら何もしない）
function reorderSettingsRows_(sheet, name) {
  var t = readTable_(name);
  if (!t.rows.length) return false;
  var rank = function (r) { var i = SETTING_VISIBLE_KEYS.indexOf(trimStr_(r['キー'])); return i === -1 ? 1000 : i; };
  var ordered = t.rows.map(function (r, i) { return { r: r, i: i }; }).sort(function (a, b) { return (rank(a.r) - rank(b.r)) || (a.i - b.i); });
  if (ordered.every(function (o, idx) { return o.i === idx; })) return false;
  var firstRow = t.rows[0]._row;
  if (t.rows[t.rows.length - 1]._row - firstRow + 1 !== t.rows.length) return false; // 途中に空行があるときは触らない
  var lastCol = sheet.getLastColumn();
  var range = sheet.getRange(firstRow, 1, t.rows.length, lastCol);
  var values = range.getValues();
  var out = ordered.map(function (o) { return values[o.i]; });
  // 値が時刻などに化けないよう、いったん全体をテキスト書式にしてから書く（書式はこの後の処理で行ごとに直す）
  range.setNumberFormat('@');
  range.setValues(out);
  return true;
}

// 設定の値が、既定値と同じか（空欄も既定値扱い）
function settingIsDefault_(def, cur) {
  var p = parseSettingValue_(def, cur);
  if (!p.ok) return !!p.empty;
  var d = def.type === 'list' ? splitList_(def.def) : def.def;
  return JSON.stringify(p.value) === JSON.stringify(d);
}

// 「生成設定」シート: 不足しているキー行を足す
function syncGeneratedRows_() {
  var name = SHEET.generated;
  var info = syncOneSheet_(name, getSheetSchemas_()[name]);
  var t = readTable_(name);
  var have = {};
  t.rows.forEach(function (r) {
    have[trimStr_(r['キー'])] = true;
  });
  // 不要になった行・内部用に移した行を消す（内部用の値は、スクリプトプロパティが空なら引き継ぐ）
  var drop = RETIRED_GENERATED_KEYS.concat(HIDDEN_GENERATED_KEYS);
  var rowsToDrop = [];
  t.rows.forEach(function (r) {
    var k = trimStr_(r['キー']);
    if (drop.indexOf(k) === -1) return;
    if (HIDDEN_GENERATED_KEYS.indexOf(k) !== -1 && trimStr_(r['値']) && !getSecret_(HIDDEN_KV_PREFIX + k)) {
      setSecret_(HIDDEN_KV_PREFIX + k, trimStr_(r['値']));
    }
    rowsToDrop.push(r._row);
  });
  rowsToDrop.sort(function (a, b) { return b - a; }).forEach(function (row) { info.sheet.deleteRow(row); });
  if (rowsToDrop.length) {
    t = readTable_(name);
    have = {};
    t.rows.forEach(function (r) { have[trimStr_(r['キー'])] = true; });
  }
  var toAdd = [];
  GENERATED_KEYS.forEach(function (g) {
    if (!have[g.key]) toAdd.push({ '項目名': g.label, '値': getSecret_(HIDDEN_KV_PREFIX + g.key) || '', '説明': g.desc, 'キー': g.key });
  });
  if (toAdd.length) appendObjects_(name, toAdd);
  // 説明文は最新に
  var t2 = readTable_(name);
  var col = headerIndex_(t2.headers);
  t2.rows.forEach(function (r) {
    var g = GENERATED_KEYS.filter(function (x) { return x.key === trimStr_(r['キー']); })[0];
    if (!g) return;
    if (trimStr_(r['項目名']) !== g.label) info.sheet.getRange(r._row, col['項目名'] + 1).setValue(g.label);
    if (trimStr_(r['説明']) !== g.desc) info.sheet.getRange(r._row, col['説明'] + 1).setValue(g.desc);
  });
  var n = Math.max(1, info.sheet.getLastRow() - 1);
  info.sheet.getRange(2, 1, n, info.sheet.getLastColumn()).setWrap(true).setVerticalAlignment('top');
  hideKeyColumn_(info.sheet);
  return { addedRows: toAdd.length, addedHeaders: info.added };
}

// 「テーマ管理」「例文」: 見出しの追加と、チェックボックス・プルダウンの設定
function syncThemeSheet_() {
  var name = SHEET.themes;
  var info = syncOneSheet_(name, getSheetSchemas_()[name]);
  var col = headerIndex_(info.headers);
  var rows = Math.max(info.sheet.getMaxRows() - 1, 1);
  info.sheet.getRange(2, col['有効'] + 1, rows, 1).setDataValidation(checkboxRule_());
  info.sheet.getRange(2, col['種別'] + 1, rows, 1).setDataValidation(listRule_(['共感', '問いかけ', '商品検索']));
  info.sheet.getRange(2, col['テーマ／ラベル'] + 1, rows, 1).setWrap(true);
  info.sheet.getRange(2, col['時間帯'] + 1, rows, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList([SLOT_AUTO_LABEL, '指定なし'].concat(TIME_SLOT_NAMES), true).setAllowInvalid(true).build()
  );
  // 「時間帯」が空欄のテーマには「自動判定」と入れる（空欄と同じ扱い。自動で判定していることが見てわかるように）
  var tt = readTable_(name);
  tt.rows.forEach(function (r) {
    if (trimStr_(r['時間帯'])) return;
    if (!trimStr_(r['テーマ／ラベル']) && !trimStr_(r['キーワード（商品検索のみ）'])) return;
    info.sheet.getRange(r._row, col['時間帯'] + 1).setValue(SLOT_AUTO_LABEL);
  });
  setHeaderNotes_(info.sheet, info.headers, {
    '有効': 'チェックを外したテーマは使われません',
    '時間帯': '任意。このテーマを使う時間帯（朝5〜10時／昼11〜15時／夕方16〜18時／夜19〜23時／深夜0〜4時）。「朝・昼」のように複数書けます。「自動判定」のままだと、「寝かしつけ」「朝の支度」など時間帯が決まった言葉を含むテーマだけ、その時間帯に使います（言葉が無いテーマはいつでも使います）。「指定なし」にすると、いつでも使います',
    '種別': '共感／問いかけ＝投稿の話題。商品検索＝商品あり投稿で商品（本・市場の商品・宿泊施設）を探すキーワード',
    'テーマ／ラベル': '共感・問いかけ＝投稿の話題。商品検索＝検索のラベル（メモ）',
    'キーワード（商品検索のみ）': '種別が「商品検索」のとき、商品を探すキーワード',
    'ジャンルID': '任意。楽天ブックスのジャンルID（検索結果が無関係なジャンルに流れにくくなります）',
    'ソート': '任意。楽天の並び順の指定（空欄でOK）',
    '使用回数': '自動で更新されます（触らなくてOK）',
    '最終使用': '自動で更新されます（触らなくてOK）',
    '直近で使用済み': '●のテーマは、同じ話題が続かないように今回は避けられます（自動）',
    '追加元': 'AIが作った行は、④ 設定生成をやり直すと入れ替わります。手で足した行は残ります',
  });
  return { addedHeaders: info.added };
}

function syncExampleSheet_() {
  var name = SHEET.examples;
  var info = syncOneSheet_(name, getSheetSchemas_()[name]);
  var col = headerIndex_(info.headers);
  var rows = Math.max(info.sheet.getMaxRows() - 1, 1);
  info.sheet.getRange(2, col['種別'] + 1, rows, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['商品', '共感', '問いかけ'], true).setAllowInvalid(true).build()
  );
  ['本文（親投稿・つぶやき）', 'パターン（特徴）', '子投稿（商品のみ）', 'シーン'].forEach(function (h) {
    info.sheet.getRange(2, col[h] + 1, rows, 1).setWrap(true).setVerticalAlignment('top');
  });
  setHeaderNotes_(info.sheet, info.headers, {
    '種別': 'どの投稿づくりの「お手本」か（商品・共感・問いかけ）。各種別の【上から5件まで】がAIに渡されます。空き枠（各種別5行のうち、AIが入れなかった行）に、お気に入りの投稿などを自由に入れられます',
    'シーン': 'その例がどんな場面かのメモ（AIにも渡ります）',
    'パターン（特徴）': 'その例文の意図・型を一言で（例：「悩み → 前向きな着地」「A派？B派？の2択の質問」）。AIはこれを見て、投稿のテーマに合う型を選び、その例文の流れに似せて書きます。空欄でもOK',
    '本文（親投稿・つぶやき）': 'お手本の文章。AIはこの温度感・改行のリズム・長さ・書き方（「使ってる」のような体験談か、「気になってる」のような検討か）を真似します。内容の正しさまでは保証されないので、AIが書いた文は必ず確認してください',
    '子投稿（商品のみ）': '商品あり投稿で、コメント欄に付くリンクへの一言。親投稿の流れを受けて書きます',
    '追加元': 'AIが作った行は、④ 設定生成をやり直すと入れ替わります。手で足した行は残ります',
  });
  return { addedHeaders: info.added };
}

function syncHistorySheet_() {
  var name = SHEET.history;
  var info = syncOneSheet_(name, getSheetSchemas_()[name]);
  info.sheet.setFrozenColumns(3);
  return { addedHeaders: info.added };
}

// 「更新履歴」: アップデートで何が変わったかを、購入者に見える形で残す（新しいものが上）。
//   日時＝そのバージョンをこのシートに反映した日時。内容は CHANGELOG の文（開発者向けの「変更:」以降は除く）
//   前回までのバージョンより新しいものだけを追加する（同じバージョンで2回実行しても増えない）
function recordChangeHistory_(beforeTool, seed) {
  var name = SHEET.changes;
  var info = syncOneSheet_(name, getSheetSchemas_()[name]);
  setHeaderNotes_(info.sheet, info.headers, { '日時': 'このバージョンをシートに反映した日時', 'バージョン': 'ツールのバージョン', '内容': '変更内容' });
  if (beforeTool === TOOL_VERSION) return 0;
  var now = formatDate_(new Date());
  var clean = function (note) { return String(note || '').replace(/\s*変更[:：].*$/, '').trim(); };
  var fresh = [];
  if (!beforeTool) {
    var cur = CHANGELOG.filter(function (c) { return c.version === TOOL_VERSION; })[0];
    fresh.push({ '日時': now, 'バージョン': 'v' + TOOL_VERSION, '内容': (seed ? '初期セットアップ。' : 'この版から更新履歴を記録します。') + (cur ? ' ' + clean(cur.note) : '') });
  } else {
    CHANGELOG.filter(function (c) { return versionLess_(beforeTool, c.version) && !versionLess_(TOOL_VERSION, c.version); })
      .sort(function (a, b) { return versionLess_(a.version, b.version) ? 1 : -1; })
      .forEach(function (c) { fresh.push({ '日時': now, 'バージョン': 'v' + c.version, '内容': clean(c.note) }); });
  }
  if (!fresh.length) return 0;
  var t = readTable_(name);
  rewriteTable_(name, fresh.concat(t.rows.filter(function (r) { return trimStr_(r['バージョン']) || trimStr_(r['内容']); })));
  return fresh.length;
}

// 旧版にあった「プロフィール例」シート（ドキュメント用でユーザーのデータではない）を消す。例は別ファイル（プロフィール例10選）で配布する
function removeProfileSamplesSheet_() {
  var ss = getSpreadsheet_();
  var sheet = ss.getSheetByName('プロフィール例');
  if (!sheet || ss.getSheets().length < 2) return false;
  ss.deleteSheet(sheet);
  return true;
}

// =====================================================================
// 6. 移行（マイグレーション）
// =====================================================================
// 構造を「変える」ときだけここに足す（列名の変更・値の変換・不要になった行の整理など）。
// 「新しいシート・見出し・設定行を足すだけ」の変更は、コードを足すだけで自動的に追加されるので移行処理は不要。
//   { to: 2, name: '説明', run: function (ctx) { ... } }
//   - to  : この移行を適用した後の SCHEMA_VERSION
//   - run : 何度実行しても結果が同じ（冪等）になるように書く。失敗したら例外を投げる（次回やり直される）
var MIGRATIONS = [
  // v2: 履歴に「オチの型」「オチ型の由来」「ツールver」列を追加。列の追加は syncHistorySheet_ が済ませるので、ここでは既存行に触らない。
  //     過去行のオチ型は空欄のまま（空欄でも動作する。シートへの書き込みは、Apps Script で関数 fillEndingTypes を実行したときだけ行う）
  { to: 2, name: '履歴に「オチの型」列を追加（既存行は変更しない）', run: function (ctx) {
    var t = readTable_(SHEET.history);
    ['オチの型', 'オチ型の由来', 'ツールver'].forEach(function (h) {
      if (t.headers.indexOf(h) === -1) throw new Error('「投稿履歴」に列「' + h + '」がありません');
    });
  } },
  // 例（SCHEMA_VERSION を 2 に上げるとき）:
  // { to: 2, name: '履歴の「価格」列を数値に揃える', run: function (ctx) { /* readTable_ / rewriteTable_ などで変換 */ } },
];

function getAppliedSchemaVersion_() {
  try {
    if (!getSheet_(SHEET.generated)) return 0;
    var kv = readGeneratedKv_();
    var v = Number(kv['SCHEMA_VERSION_APPLIED']);
    return isFinite(v) && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function getAppliedToolVersion_() {
  try {
    if (!getSheet_(SHEET.generated)) return '';
    return trimStr_(readGeneratedKv_()['TOOL_VERSION_APPLIED']);
  } catch (e) {
    return '';
  }
}

// シートの構造が最新のコードに追いついているか
function isSchemaCurrent_() {
  return getAppliedSchemaVersion_() >= SCHEMA_VERSION && getAppliedToolVersion_() === TOOL_VERSION;
}

// 本体。追加だけの同期 → 未適用の移行を順番に実行 → バージョンを記録。戻り値は結果のサマリ（文字列の配列）
//   opts.seed: true のとき、初回セットアップ（サンプルの投入などを許可）
function migrateSheetsCore_(opts) {
  opts = opts || {};
  var report = [];
  var before = getAppliedSchemaVersion_();
  var beforeTool = getAppliedToolVersion_();

  var s = syncSettingsRows_();
  report.push('「' + SHEET.settings + '」: 設定行 +' + s.addedRows + '件 / 見出し +' + s.addedHeaders.length + ' / 説明文更新 ' + s.updatedDocs + '件');
  if (s.removedRows) report.push('「' + SHEET.settings + '」: 通常は変更しない項目 ' + s.removedRows + '件を、シートから外しました（初期値のまま動きます）');
  if (s.keptCustom.length) report.push('「' + SHEET.settings + '」: 値を変更してある項目は、そのままシートに残しています（' + s.keptCustom.join('、') + '）'); 
  var g = syncGeneratedRows_();
  report.push('「' + SHEET.generated + '」: 行 +' + g.addedRows + '件');
  var th = syncThemeSheet_();
  removeLegacyColumn_(SHEET.examples, 'スタンス'); // v1.22.0 で廃止（体験／検討は本文の言い回しから自動で判断）
  removeLegacyColumn_(SHEET.history, 'スタンス');
  var droppedEnabled = dropExampleEnabledColumn_();
  if (droppedEnabled >= 0) report.push('「' + SHEET.examples + '」: 「有効」列を廃止しました（全部有効として扱います）' + (droppedEnabled ? '。これまで無効だった例文が' + droppedEnabled + '件あり、有効になりました。不要なら行ごと削除してください' : ''));
  var convertedPatterns = convertLegacyExamplePatterns_();
  if (convertedPatterns >= 0) report.push('「' + SHEET.examples + '」: パターンの記号（A〜D）と「パターンの設定」の表をやめて、各例文の「パターン（特徴）」列に書き写しました（' + convertedPatterns + '件）');
  var ex = syncExampleSheet_();
  var hi = syncHistorySheet_();
  var lg = syncOneSheet_(SHEET.logs, getSheetSchemas_()[SHEET.logs]);
  report.push(
    '見出しの追加: テーマ管理 ' + th.addedHeaders.length + ' / 例文 ' + ex.addedHeaders.length + ' / 投稿履歴 ' + hi.addedHeaders.length + ' / ログ ' + lg.added.length
  );
  if (removeProfileSamplesSheet_()) report.push('「プロフィール例」シートを削除しました（例は別ファイルの「プロフィール例10選」にあります）');
  // 空行（チェックボックスだけの行）で押し下げられたデータを詰める（詰まっていれば何もしない）
  var movedThemes = compactTable_(SHEET.themes);
  if (movedThemes) report.push('「' + SHEET.themes + '」: 空行を取り除き、' + movedThemes + '行を上に詰めました');
  // 「例文」は、種別ごと（商品・共感・問いかけ）にまとめた並びにする（入力済みの例文はそのまま）
  if (layoutExampleSlots_()) report.push('「' + SHEET.examples + '」: 種別ごと（商品・共感・問いかけ）にまとめて並べました');

  // 未適用の移行を順番に（途中で失敗したら、そこまでの適用済みバージョンを記録して止める）
  var applied = before;
  var pending = MIGRATIONS.filter(function (m) { return m.to > applied && m.to <= SCHEMA_VERSION; }).sort(function (a, b) { return a.to - b.to; });
  for (var i = 0; i < pending.length; i++) {
    var m = pending[i];
    try {
      m.run({ from: applied, to: m.to });
    } catch (e) {
      writeGeneratedKv_('SCHEMA_VERSION_APPLIED', applied);
      throw new Error('移行処理「' + m.name + '」（→ v' + m.to + '）に失敗しました: ' + e.message + '。もう一度マイグレーションを実行してください');
    }
    applied = m.to;
    writeGeneratedKv_('SCHEMA_VERSION_APPLIED', applied);
    report.push('移行: v' + m.to + '「' + m.name + '」を適用しました');
  }
  applied = Math.max(applied, SCHEMA_VERSION);
  writeGeneratedKv_('SCHEMA_VERSION_APPLIED', applied);
  writeGeneratedKv_('TOOL_VERSION_APPLIED', TOOL_VERSION);
  writeGeneratedKv_('MIGRATED_AT', formatDate_(new Date()));

  var recorded = recordChangeHistory_(beforeTool, !!opts.seed);
  if (recorded) report.push('「' + SHEET.changes + '」: ' + recorded + '件を記録しました');
  report.push('構造バージョン: v' + before + ' → v' + applied + ' / ツール: ' + (beforeTool || '（未記録）') + ' → ' + TOOL_VERSION);
  resetSettingsCache_();
  return report;
}

// 指定の名前でスプレッドシートをコピー（バックアップ）する。コピーのURLを返す
function backupSpreadsheet_() {
  var ss = getSpreadsheet_();
  var copy = ss.copy(ss.getName() + ' バックアップ ' + formatDate_(new Date(), 'yyyyMMdd-HHmm'));
  return copy.getUrl();
}
