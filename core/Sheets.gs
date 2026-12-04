/**
 * Sheets.gs
 * スプレッドシートの読み書きとシート構造の管理（setupSheets / migrateSheets の本体）。
 *
 * ■ 設計方針（アップデートしても購入者のデータを壊さない）
 *   1. 列は「見出し名」で読み書きする（列番号に依存しない）→ 列の追加・並べ替え・非表示に強い
 *   2. migrateSheets() は「追加するだけ」: 足りないシート・見出し・設定行だけを足す。既存の値は上書きしない
 *      （「設定」シートの 項目名・説明・区分 は説明文なので最新に更新するが、「値」は触らない）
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
    headers: ['区分', '項目名', '値', '説明', 'キー'],
    widths: [70, 280, 300, 520, 200],
    textCols: [],
  };
  schemas[S.generated] = {
    headers: ['項目名', '値', '説明', 'キー'],
    widths: [260, 560, 420, 220],
    textCols: ['値'],
  };
  schemas[S.themes] = {
    headers: ['有効', '種別', 'テーマ／ラベル', 'キーワード（商品検索のみ）', 'ジャンルID', 'ソート', '使用回数', '最終使用', '直近で使用済み', '追加元', '追加日'],
    widths: [50, 90, 420, 220, 90, 110, 80, 150, 100, 90, 140],
    textCols: ['テーマ／ラベル', 'キーワード（商品検索のみ）', 'ジャンルID', 'ソート'],
    dateCols: ['最終使用', '追加日'],
  };
  schemas[S.examples] = {
    headers: ['有効', '種別', 'シーン', 'パターン', 'スタンス', '本文（親投稿・つぶやき）', '子投稿（商品のみ）', '追加元'],
    widths: [50, 80, 220, 70, 90, 520, 360, 90],
    textCols: ['シーン', '本文（親投稿・つぶやき）', '子投稿（商品のみ）'],
  };
  schemas[S.history] = {
    headers: ['投稿日時', '種別', 'テーマ／検索', '本文（親投稿）', '子投稿', '商品名', '商品キー', '補助キー', 'アフィリエイトURL', '価格', '取得元', '親投稿ID', '子投稿ID', 'ステータス', '実行元', 'シーン', 'パターン', 'スタンス', '検索条件', '選出理由', '文面生成元', 'モデル', '備考', 'オチの型', 'オチ型の由来', 'ツールver'],
    widths: [150, 70, 200, 420, 300, 240, 130, 130, 260, 70, 70, 160, 160, 130, 70, 200, 60, 90, 260, 220, 80, 130, 200, 170, 90, 80],
    textCols: ['本文（親投稿）', '子投稿', '商品キー', '補助キー', '親投稿ID', '子投稿ID', 'テーマ／検索', '商品名', 'シーン', '検索条件', '選出理由', '備考', 'オチの型', 'オチ型の由来', 'ツールver'],
    dateCols: ['投稿日時'],
  };
  schemas[S.logs] = {
    headers: ['日時', 'レベル', '実行', 'メッセージ'],
    widths: [150, 70, 160, 900],
    textCols: ['メッセージ'],
    dateCols: ['日時'],
  };
  return schemas;
}

// 初期表示用のプロフィール例（「プロフィール例」シート。ドキュメント用なので migrateSheets のたびに最新に更新される）
var PROFILE_SAMPLES = [
  {
    genre: '筋トレ系',
    text: '＼自宅で続く、ゆる筋トレ／\n筋トレ歴1年の会社員。初心者向けのトレーニング本・食事本をチェック💪\n続けるコツ／自宅トレのメニュー／食事の悩み\nゆるく続けるリアルな独り言を投稿中👇',
    supplement: '- 立場・状況：筋トレ歴1年。平日は仕事終わりに自宅でトレーニング\n- ターゲット：筋トレを始めたい・三日坊主になりがちな20〜30代\n- 口調：友だちに話すような独り言\n- 扱いたい商品：入門書・トレーニングメニュー本・高たんぱくレシピ本・習慣化の本\n- 避けたい商品・話題：「痩せる」「筋肉が増える」など効果の断定、医療やケガに関する助言、他人の体型への批判\n- 取得元の制約：楽天ブックスAPIを利用するため、書籍・雑誌を中心に選定する',
    note: '設定: 商品の取得元=books',
  },
  {
    genre: '美容系',
    text: '＼敏感肌でも続けやすいスキンケア／\n30代・敏感肌。毎日のスキンケアとヘアケアの気づきを発信しています\n肌の悩み／時短ケア／プチプラのお手入れ道具\n無理なく続ける工夫を、ゆるく投稿中です',
    supplement: '- 立場・状況：30代の会社員。敏感肌で、ケアはシンプルに続けたい派\n- ターゲット：肌やヘアの悩みがある20〜40代\n- 口調：丁寧語（です・ます）で、押しつけがましくない\n- 扱いたい商品：スキンケア・ヘアケア用品、美容道具、美容に関する書籍\n- 避けたい商品・話題：効能効果の断定（「シミが消える」など）、医薬品・サプリメント、他の商品や人の批判\n- 取得元の制約：楽天市場APIを利用するため、実用品・日用品を中心に選定する',
    note: '設定: 商品の取得元=ichiba ／ 砕けた独り言口調=FALSE ／ 追加の広すぎる検索語=美容,スキンケア ／ 問いかけの絵文字=☺️,🙏,🥹',
  },
  {
    genre: 'ガジェット系',
    text: '＼在宅ワークをちょっと快適に／\nガジェット好きの会社員。デスク周りの小物や時短アイテムをチェック🖥️\n作業環境の悩み／コスパ重視の便利グッズ／買い替えの迷い\nゆるいガジェット日記を投稿中👇',
    supplement: '- 立場・状況：週4で在宅勤務の会社員。デスク周りを少しずつ整えている\n- ターゲット：在宅ワーカー・デスク周りを快適にしたい20〜40代\n- 口調：友だちに話すような独り言\n- 扱いたい商品：デスク周りの小物、収納、時短につながる日用品・小型ガジェット\n- 避けたい商品・話題：性能や型番のスペック断定、他社製品との比較で優劣をつける内容、価格の断定\n- 取得元の制約：楽天市場APIを利用するため、実用品・日用品を中心に選定する',
    note: '設定: 商品の取得元=ichiba ／ 追加の広すぎる検索語=便利,ガジェット',
  },
  {
    genre: '育児系',
    text: '＼ワンオペ育児＆家事をちょっと楽に／\n0歳児と2歳児ママの「マジで買ってよかった」楽天神アイテム本音レポ💡\n子育ての悩み／時短家事ノウハウ／お得なセール情報\nワンオペ奮闘中ママのリアルな呟き投稿中👇',
    supplement: '- 家族構成：0歳児と2歳児の2児ママ。ワンオペが中心\n- API制約：現在は楽天ブックスAPIを利用するため、書籍・絵本・レシピ本・知育系を中心に選定する',
    note: '設定: 商品の取得元=books（初期サンプルと同じ）',
  },
  {
    genre: '空のテンプレート',
    text: '（Threadsのプロフィール欄そのまま。誰に・何を・どんな切り口で発信するか。2〜4行）',
    supplement: '- 立場・状況：（発信者の前提。例: 経験年数・生活スタイル・家族構成など）\n- ターゲット：（誰に向けて書くか。年代・悩み・目的）\n- 口調：（例: 友だちに話すような独り言 / 丁寧語）\n- 扱いたい商品：（取得元で売っている範囲での種類・方向性）\n- 避けたい商品・話題：（例: 効果・効能の断定、医療や安全に関する助言、他人の批判）\n- 取得元の制約：（例: 楽天ブックスAPIなので書籍・雑誌が中心 / 楽天市場なので用品・日用品が中心）',
    note: '',
  },
];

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
// 「例文」シートの枠（商品・共感・問いかけ × 各4枠）
//   種別ごとに、有効な例文の【上から4件まで】だけが使われる。それが見てわかるよう、あらかじめ4枠ずつ用意しておく
// ---------------------------------------------------------------------
var EXAMPLE_KIND_ORDER = ['product', 'empathy', 'question'];
var EXAMPLE_KIND_BG = { product: '#fff8e1', empathy: '#fce4ec', question: '#e8f0fe' };

// 例文のオブジェクト配列（本文のある行だけ）を、種別ごとの4枠に並べて書き込む。足りない枠は「種別だけ入った空き枠」
// 手入力で4件より多い種別は、その件数ぶん枠が広がる（5件目以降は使われない）
function writeExampleSlots_(objs) {
  var name = SHEET.examples;
  var sheet = getSheet_(name);
  if (!sheet) throw new Error('シート「' + name + '」がありません');
  var schema = getSheetSchemas_()[name];
  var lastCol = sheet.getLastColumn();
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(trimStr_);
  var perSlot = INTERNAL.MAX_EXAMPLES_IN_PROMPT;
  var groups = { product: [], empathy: [], question: [] };
  var others = [];
  objs.forEach(function (o) {
    if (!str_(o['本文（親投稿・つぶやき）']).trim()) return;
    var k = labelToKey_(EXAMPLE_KIND_LABELS, o['種別']);
    if (k) groups[k].push(o); else others.push(o);
  });
  var flat = [];
  var spans = [];
  EXAMPLE_KIND_ORDER.forEach(function (k) {
    var rows = groups[k].slice();
    var start = flat.length;
    while (rows.length < perSlot) rows.push({ '有効': true, '種別': EXAMPLE_KIND_LABELS[k] });
    rows.forEach(function (o) { flat.push(o); });
    spans.push({ kind: k, start: start, size: rows.length });
  });
  others.forEach(function (o) { flat.push(o); });
  var arr = flat.map(function (o) {
    return headers.map(function (h) { return h && o[h] !== undefined && o[h] !== null ? o[h] : ''; });
  });
  var oldLast = sheet.getLastRow();
  ensureRowCapacity_(sheet, 1 + arr.length);
  applyColumnFormats_(sheet, 2, arr.length, headers, schema);
  sheet.getRange(2, 1, arr.length, headers.length).setValues(arr);
  var rest = oldLast - (1 + arr.length);
  if (rest > 0) sheet.getRange(2 + arr.length, 1, rest, headers.length).clearContent();
  styleExampleSlots_(sheet, spans, headers.length);
  return arr.length;
}

// 種別ごとの色分けと区切り線、「5件目以降は使われない」ことを示すグレー表示
function styleExampleSlots_(sheet, spans, lastCol) {
  try {
    var maxRows = sheet.getMaxRows();
    if (maxRows > 1) sheet.getRange(2, 1, maxRows - 1, lastCol).setBackground(null).setBorder(false, false, false, false, false, false);
    spans.forEach(function (s) {
      var r = sheet.getRange(2 + s.start, 1, s.size, lastCol);
      r.setBackground(EXAMPLE_KIND_BG[s.kind]);
      r.setBorder(true, null, null, null, null, null, '#5f6368', SpreadsheetApp.BorderStyle.SOLID_MEDIUM);
    });
    var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(trimStr_);
    var col = headerIndex_(headers);
    var A = columnLetter_(col['有効'] + 1), B = columnLetter_(col['種別'] + 1), F = columnLetter_(col['本文（親投稿・つぶやき）'] + 1);
    var formula = '=AND($' + F + '2<>"",COUNTIFS($' + B + '$2:$' + B + '2,$' + B + '2,$' + A + '$2:$' + A + '2,TRUE,$' + F + '$2:$' + F + '2,"<>")>' + INTERNAL.MAX_EXAMPLES_IN_PROMPT + ')';
    var rule = SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied(formula).setBackground('#dadce0').setFontColor('#80868b').setStrikethrough(true).setRanges([sheet.getRange(2, 1, Math.max(maxRows - 1, 1), lastCol)]).build();
    sheet.setConditionalFormatRules([rule]);
  } catch (e) {
    try { Logger.log('例文シートの色分けに失敗: ' + e.message); } catch (e2) { /* ignore */ }
  }
}

function columnLetter_(n) {
  var s = '';
  while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

// 既存の「例文」シートを4枠のレイアウトに並べ直す（すでに同じ並びなら何もしない）。戻り値: true=並べ直した
function layoutExampleSlots_() {
  var t = readTable_(SHEET.examples);
  if (!t.sheet) return false;
  var withBody = t.rows.filter(function (r) { return str_(r['本文（親投稿・つぶやき）']).trim(); });
  var before = t.rows.map(function (r) { return [r['種別'], str_(r['本文（親投稿・つぶやき）']).trim() ? '1' : '0'].join(':'); }).join('|');
  var perSlot = INTERNAL.MAX_EXAMPLES_IN_PROMPT;
  var cnt = { product: 0, empathy: 0, question: 0 };
  withBody.forEach(function (r) { var k = labelToKey_(EXAMPLE_KIND_LABELS, r['種別']); if (k) cnt[k]++; });
  var want = [];
  EXAMPLE_KIND_ORDER.forEach(function (k) {
    var rows = withBody.filter(function (r) { return labelToKey_(EXAMPLE_KIND_LABELS, r['種別']) === k; });
    rows.forEach(function (r) { want.push([EXAMPLE_KIND_LABELS[k], '1'].join(':')); });
    for (var i = rows.length; i < perSlot; i++) want.push([EXAMPLE_KIND_LABELS[k], '0'].join(':'));
  });
  withBody.forEach(function (r) { if (!labelToKey_(EXAMPLE_KIND_LABELS, r['種別'])) want.push([r['種別'], '1'].join(':')); });
  if (before === want.join('|') && t.rows.every(function (r, i) { return r._row === i + 2; })) {
    // 並びは同じ。色分け・グレー表示の設定だけ最新にする
    var spans = []; var pos = 0;
    EXAMPLE_KIND_ORDER.forEach(function (k) { var n = Math.max(cnt[k], perSlot); spans.push({ kind: k, start: pos, size: n }); pos += n; });
    styleExampleSlots_(t.sheet, spans, t.sheet.getLastColumn());
    return false;
  }
  writeExampleSlots_(withBody);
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
  return out;
}

// 「生成設定」シートに値を書く（無ければ追加）。label・desc は新規追加時のみ使う
function writeGeneratedKv_(key, value, label, desc) {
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
var GENERATED_KEYS = [
  { key: 'PERSONA_SUMMARY', label: '発信者像（ペルソナ）', desc: 'AIが投稿文を書くときの土台。自由に編集できます。「設定を生成」を実行すると作り直されます（前回の内容は PREV_PERSONA_SUMMARY に退避）' },
  { key: 'PROFILE_HASH', label: '生成時のプロフィール指紋', desc: '自動入力。プロフィールを書き換えた後に「設定を生成」を忘れていると警告するために使います' },
  { key: 'PRODUCT_SOURCE_AT_GENERATION', label: '生成時の商品取得元', desc: '自動入力。取得元を変えたのに検索テーマが古いままのときに警告します' },
  { key: 'GENERATED_AT', label: '最終生成日時', desc: '自動入力' },
  { key: 'GENERATED_MODEL', label: '生成に使ったモデル', desc: '自動入力' },
  { key: 'LAST_APPEND_AT', label: '最終テーマ追加日時', desc: '自動入力' },
  { key: 'PREV_PERSONA_SUMMARY', label: '（退避）前回のペルソナ', desc: '自動入力。ひとつ前の世代だけ残します' },
  { key: 'SCHEMA_VERSION_APPLIED', label: '適用済みのシート構造バージョン', desc: '自動入力。触らないでください（アップデートの移行処理の基準です）' },
  { key: 'TOOL_VERSION_APPLIED', label: '最後にマイグレーションしたツールバージョン', desc: '自動入力。触らないでください' },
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
  var info = syncOneSheet_(name, getSheetSchemas_()[name]);
  var sheet = info.sheet;
  var t = readTable_(name);
  var col = headerIndex_(t.headers);
  var existing = {};
  t.rows.forEach(function (r) {
    var k = trimStr_(r['キー']);
    if (k) existing[k] = r;
  });

  var sectionLabel = { basic: '基本', advanced: '詳細' };
  var toAdd = [];
  var updatedDocs = 0;
  SETTING_DEFS.forEach(function (def) {
    var row = existing[def.key];
    if (!row) {
      toAdd.push({ '区分': sectionLabel[def.section], '項目名': def.label, '値': def.def, '説明': def.desc, 'キー': def.key });
      return;
    }
    // 説明用の列だけ最新に（値は触らない）
    var docs = { '区分': sectionLabel[def.section], '項目名': def.label, '説明': def.desc };
    Object.keys(docs).forEach(function (h) {
      if (trimStr_(row[h]) !== trimStr_(docs[h])) {
        sheet.getRange(row._row, col[h] + 1).setValue(docs[h]);
        updatedDocs++;
      }
    });
  });
  if (toAdd.length) {
    // 値の列はテキスト書式にしてから書く（「8:00」が時刻に化けるのを防ぐ）。bool は checkbox にするので後で上書き
    var start = lastDataRow_(sheet) + 1;
    ensureRowCapacity_(sheet, start + toAdd.length - 1);
    sheet.getRange(start, col['値'] + 1, toAdd.length, 1).setNumberFormat('@');
    appendObjects_(name, toAdd);
  }

  // 入力規則・書式を全行に適用（行ごとに型が違うため）
  var t2 = readTable_(name);
  var valCol = col['値'] + 1;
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
      cell.setNumberFormat('General');
    } else {
      cell.setNumberFormat('@');
    }
    cell.setBackground('#fff8e1').setVerticalAlignment('top').setWrap(true);
    if (def.type === 'text') sheet.setRowHeight(r._row, 110);
  });
  var descCol = col['説明'] + 1;
  sheet.getRange(2, descCol, Math.max(1, sheet.getLastRow() - 1), 1).setWrap(true).setVerticalAlignment('top').setFontColor('#555555');
  sheet.getRange(2, col['キー'] + 1, Math.max(1, sheet.getLastRow() - 1), 1).setFontColor('#999999').setVerticalAlignment('top');
  sheet.getRange(2, col['項目名'] + 1, Math.max(1, sheet.getLastRow() - 1), 1).setWrap(true).setVerticalAlignment('top');
  sheet.getRange(2, col['区分'] + 1, Math.max(1, sheet.getLastRow() - 1), 1).setVerticalAlignment('top');
  return { addedRows: toAdd.length, addedHeaders: info.added, updatedDocs: updatedDocs };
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
  var toAdd = [];
  GENERATED_KEYS.forEach(function (g) {
    if (!have[g.key]) toAdd.push({ '項目名': g.label, '値': '', '説明': g.desc, 'キー': g.key });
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
  setHeaderNotes_(info.sheet, info.headers, {
    '有効': 'チェックを外したテーマは使われません',
    '種別': '共感／問いかけ＝投稿の話題。商品検索＝商品あり投稿で楽天ブックスを探すキーワード',
    'テーマ／ラベル': '共感・問いかけ＝投稿の話題。商品検索＝検索のラベル（メモ）',
    'キーワード（商品検索のみ）': '種別が「商品検索」のとき、楽天ブックスを探すキーワード',
    'ジャンルID': '任意。楽天ブックスのジャンルID（検索結果が無関係なジャンルに流れにくくなります）',
    'ソート': '任意。楽天の並び順の指定（空欄でOK）',
    '使用回数': '自動で更新されます（触らなくてOK）',
    '最終使用': '自動で更新されます（触らなくてOK）',
    '直近で使用済み': '●のテーマは、同じ話題が続かないように今回は避けられます（自動）',
    '追加元': 'AIが作った行は、設定を作り直すと入れ替わります。手で足した行は残ります',
  });
  return { addedHeaders: info.added };
}

function syncExampleSheet_() {
  var name = SHEET.examples;
  var info = syncOneSheet_(name, getSheetSchemas_()[name]);
  var col = headerIndex_(info.headers);
  var rows = Math.max(info.sheet.getMaxRows() - 1, 1);
  info.sheet.getRange(2, col['有効'] + 1, rows, 1).setDataValidation(checkboxRule_());
  info.sheet.getRange(2, col['種別'] + 1, rows, 1).setDataValidation(listRule_(['商品', '共感', '問いかけ']));
  info.sheet.getRange(2, col['パターン'] + 1, rows, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['A', 'B'], true).setAllowInvalid(true).build()
  );
  info.sheet.getRange(2, col['スタンス'] + 1, rows, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['considering', 'experience'], true).setAllowInvalid(true).build()
  );
  ['本文（親投稿・つぶやき）', '子投稿（商品のみ）', 'シーン'].forEach(function (h) {
    info.sheet.getRange(2, col[h] + 1, rows, 1).setWrap(true).setVerticalAlignment('top');
  });
  setHeaderNotes_(info.sheet, info.headers, {
    '有効': 'チェックを外した例文はAIに渡されません。種別ごとに4枠あり、有効な例文の【上から4件まで】が渡されます（5件目以降はグレー表示＝使われません）',
    '種別': 'どの投稿づくりの「お手本」か。色分けされた4枠ずつ（商品・共感・問いかけ）。空き枠には、お気に入りの投稿などを自由に入れられます',
    'シーン': 'その例がどんな場面かのメモ（AIにも渡ります）',
    'パターン': '話の型の目印（2種類）。共感: A=悩み→救い／B=前向きな出来事。問いかけ: A=一言で答える質問／B=やり方を聞く質問。商品あり: A=悩み→前向き／B=前向きな出来事。初期生成は A・B を1件ずつ作ります。空き枠に自分の例を足すときは、空欄でもOKです',
    'スタンス': '商品ありのみ。considering=検討（これから探してる・候補にしてる）／experience=体験（使ってる・読んでる）。体験談をオフにしている間は considering の例だけが使われます',
    '本文（親投稿・つぶやき）': 'お手本の文章。AIはこの温度感・改行のリズム・長さを真似します（文面や題材はコピーしません）',
    '子投稿（商品のみ）': '商品あり投稿で、コメント欄に付くリンクへの一言。親投稿と同じスタンスで書く',
    '追加元': 'AIが作った行は、設定を作り直すと入れ替わります。手で足した行は残ります',
  });
  return { addedHeaders: info.added };
}

function syncHistorySheet_() {
  var name = SHEET.history;
  var info = syncOneSheet_(name, getSheetSchemas_()[name]);
  info.sheet.setFrozenColumns(3);
  return { addedHeaders: info.added };
}

// 「プロフィール例」: ドキュメント用のシート。毎回最新の内容に書き換える（ユーザーのデータではない）
function syncProfileSamplesSheet_() {
  var sheet = ensureSheet_(SHEET.profileSamples);
  sheet.clear();
  var rows = [['ジャンル', 'プロフィール文（「設定」シートにコピー）', '補足設定（「設定」シートにコピー）', '合わせて変える設定']];
  PROFILE_SAMPLES.forEach(function (s) {
    rows.push([s.genre, s.text, s.supplement, s.note]);
  });
  sheet.getRange(1, 1, rows.length, 4).setNumberFormat('@').setValues(rows);
  styleHeader_(sheet, 4);
  sheet.setColumnWidth(1, 120);
  sheet.setColumnWidth(2, 420);
  sheet.setColumnWidth(3, 560);
  sheet.setColumnWidth(4, 360);
  sheet.getRange(2, 1, rows.length - 1, 4).setWrap(true).setVerticalAlignment('top');
  return {};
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
  var g = syncGeneratedRows_();
  report.push('「' + SHEET.generated + '」: 行 +' + g.addedRows + '件');
  var th = syncThemeSheet_();
  var ex = syncExampleSheet_();
  var hi = syncHistorySheet_();
  var lg = syncOneSheet_(SHEET.logs, getSheetSchemas_()[SHEET.logs]);
  report.push(
    '見出しの追加: テーマ管理 ' + th.addedHeaders.length + ' / 例文 ' + ex.addedHeaders.length + ' / 投稿履歴 ' + hi.addedHeaders.length + ' / ログ ' + lg.added.length
  );
  syncProfileSamplesSheet_();
  // 空行（チェックボックスだけの行）で押し下げられたデータを詰める（詰まっていれば何もしない）
  var movedThemes = compactTable_(SHEET.themes);
  if (movedThemes) report.push('「' + SHEET.themes + '」: 空行を取り除き、' + movedThemes + '行を上に詰めました');
  // 「例文」は、種別ごとに4枠のレイアウトに並べる（入力済みの例文はそのまま。空き枠が足されるだけ）
  if (layoutExampleSlots_()) report.push('「' + SHEET.examples + '」: 種別ごと（商品・共感・問いかけ）に4枠のレイアウトに並べました');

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
