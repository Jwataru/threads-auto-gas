/**
 * Endings.gs
 * 投稿の「オチ・展開の型」を散らして、毎回同じ締め方（特に「割り切り・気楽オチ」）に偏らないようにする。
 *
 *  - 対象: 共感つぶやき・商品あり（問いかけは最後が質問で終わるため対象外）
 *  - 次回の型を、直近の履歴（オチの型・本文の末尾）を読んで重みつき抽選し、生成プロンプトに指定する
 *  - 履歴の「オチの型」が空欄（過去の投稿・手入力）でも、本文の末尾から推定して使う（推定できなければ「不明」として無視。エラーにしない）
 *  - 推定結果をシートに書き込むのは、Apps Script で関数 fillEndingTypes を実行したときだけ（空欄のセルだけ。既存の値は上書きしない）
 *
 * ※ トップレベルは定数（リテラル）だけ。他ファイルの関数・定数は関数の中でだけ参照する。
 */

// id は履歴・設定で使う固定の識別子（変更しない）。label は「投稿履歴」シートに入る表示名
var ENDING_TYPES = [
  {
    id: 'relax',
    label: '割り切り・気楽オチ',
    relax: true,
    weight: 1,
    how: '力を抜く・肩の荷を下ろす締め。「完璧じゃなくていい」「まあいっか」系は、この型のときだけ。使うときも定型句にせず、その日の場面に合う別の言い回しにする',
  },
  {
    id: 'rule',
    label: 'ちょっとした工夫・ルール化オチ',
    weight: 1,
    how: '曜日を固定する・時間を区切る・回数を決める・先に仕組みにしておく、など「再現性のある小さな工夫やルール」を具体的に1つ書いて締める（「まあいっか」では締めない）',
  },
  {
    id: 'growth',
    label: '意外な気づき・成長実感オチ',
    weight: 1,
    how: '前より少し慣れた・前よりできるようになった・意外な変化に気づいた、など小さな成長や発見に触れて締める（大げさにしない・断定しすぎない）',
  },
  {
    id: 'warm',
    label: 'ほっこり・救われるオチ',
    weight: 1,
    how: '静かな時間・ちょっとした救い・温かさで余韻を残して締める。解決しなくてよい。言い切らず、じんわり終える',
  },
  {
    id: 'next',
    label: '次の行動への切り替えオチ',
    weight: 1,
    how: '次の一歩や気持ちを切り替える一言で前向きに締める（例: 「よし、次はこれやってみよう」「さて、切り替えて〜しよう」）。力を抜く系の言葉ではなく、動き出す方向で終える',
  },
  {
    id: 'cute',
    label: 'クスッと笑い・愛おしさオチ',
    weight: 1,
    how: '理不尽さや困りごとの中にある「思わず笑っちゃう・なんか可愛い」を軽快なテンポで着地させる（例: 必死に抵抗してくる姿が意味わからなくて可愛いw）。笑い方は文体に合う範囲で（wや😂は多用しない）',
  },
];

// オチ対象の投稿種別
var ENDING_KINDS = ['empathy', 'product'];

// 本文の末尾から型を推定するための表現（上から順に判定。どれにも当たらなければ「不明」）
var ENDING_INFER_RULES = [
  ['cute', /[wｗ]+[\s。！!？?☺️😂🤣]*$|笑(?!顔)|クスッ|くすっ|かわいい|可愛い|愛おしい|愛しい|意味わからん|なんなん|ツッコ/],
  ['rule', /曜日|固定|ルール|決めて|決めた|決める|タイマー|時間を区切|時間制限|[0-9０-９]+分(だけ|まで|で|間)|[0-9０-９]+回(まで|だけ)|毎週|仕組み(に|化)|セットに|セットして/],
  ['relax', /まあいっか|まぁいっか|まあいい|ま、?いっか|完璧(じゃ|で)な(くて|い)|完璧(を|は)目指|神経質|頑張りすぎ|がんばりすぎ|無理しなくて|ゆるくて(いい|OK)|力(を)?抜|肩の力|それでいい|これでいい|十分(かな|だよね)/],
  ['growth', /慣れ(てきた|た|て)|前より|少しずつ.{0,12}(できる|増え|早く|楽に)|成長|できるようになっ|変わってき|気づけば|いつの間にか|上達|レベルアップ/],
  ['warm', /ほっこり|ほっと|静か|癒|あったか|温か|救われ|ありがたい|幸せ|しみる|沁みる|余韻|やさしい|優しい|おだやか|穏やか/],
  ['next', /次は|次の|よし[、。！!]|さて|切り替|やってみよう|試してみよう|やってみる(か|ね)|明日は|そろそろ|一歩|進めよう/],
];

// 指定外の型のときに出てほしくない「割り切り」表現（出たらやり直し）
var ENDING_RELAX_STRONG = /まあいっか|まぁいっか|ま、?いっか|完璧(じゃ|で)な(くて|い)|完璧(を|は)目指さ|神経質に(なら|なり)|頑張りすぎなくて|がんばりすぎなくて|無理しなくて(いい|も)|ゆるくて(いい|OK)/;

function endingTypeById_(id) {
  for (var i = 0; i < ENDING_TYPES.length; i++) if (ENDING_TYPES[i].id === id) return ENDING_TYPES[i];
  return null;
}

function endingIdFromLabel_(label) {
  var s = trimStr_(label);
  if (!s) return '';
  for (var i = 0; i < ENDING_TYPES.length; i++) {
    if (ENDING_TYPES[i].label === s || ENDING_TYPES[i].id === s) return ENDING_TYPES[i].id;
  }
  return '';
}

function endingLabel_(id) {
  var t = endingTypeById_(id);
  return t ? t.label : '不明';
}

// 使ってよい型の id 一覧（設定 ENDING_TYPES_ENABLED。空・不正ならすべて）
function enabledEndingIds_() {
  var raw = getSetting_('ENDING_TYPES_ENABLED') || [];
  var ids = [];
  raw.forEach(function (x) {
    var id = endingIdFromLabel_(x);
    if (id && ids.indexOf(id) === -1) ids.push(id);
  });
  if (!ids.length) ids = ENDING_TYPES.map(function (t) { return t.id; });
  return ids;
}

// 本文の末尾（最後の数行・約90文字）
function endingTail_(text) {
  var s = String(text === null || text === undefined ? '' : text).normalize('NFKC').replace(/\r/g, '');
  var lines = s.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
  var tail = lines.slice(-3).join('\n');
  return tail.length > 90 ? tail.slice(tail.length - 90) : tail;
}

// 本文からオチの型を推定する。判断できなければ ''
function inferEndingType_(text) {
  var tail = endingTail_(text);
  if (!tail) return '';
  for (var i = 0; i < ENDING_INFER_RULES.length; i++) {
    if (ENDING_INFER_RULES[i][1].test(tail)) return ENDING_INFER_RULES[i][0];
  }
  return '';
}

// レコードのオチの型。シートに記録があればそれ、無ければ本文から推定（問いかけ・本文なしは ''）
function endingOfRecord_(rec) {
  if (!rec || ENDING_KINDS.indexOf(rec.kind) === -1) return '';
  if (rec.endingType) return rec.endingType;
  return inferEndingType_(rec.parentText);
}

// 直近 count 件（共感＋商品、古い順）: [{ id, rec }]（id は不明なら ''）
function recentEndingEntries_(history, count) {
  var list = (history || [])
    .filter(function (r) { return ENDING_KINDS.indexOf(r.kind) !== -1 && isFinite(r.postedAtMs); })
    .map(function (r, i) { return { r: r, i: i }; })
    .sort(function (a, b) { return a.r.postedAtMs - b.r.postedAtMs || a.i - b.i; })
    .map(function (x) { return x.r; });
  return list.slice(-Math.max(0, count)).map(function (r) { return { id: endingOfRecord_(r), rec: r }; });
}

// 各型の選ばれやすさ。戻り値: { weights: {id: 数値(0=今回は選ばない)}, recent: [id...] }
//   ・直前と同じ型は選ばない（不明なら制限なし）
//   ・割り切り型は、直近2件に出ていたら選ばない。基本の重みも ENDING_RELAX_WEIGHT で低め
//   ・直近 ENDING_RECENT_WINDOW 件で使われた回数が多い型ほど重みを下げる
function computeEndingWeights_(history) {
  var win = getSetting_('ENDING_RECENT_WINDOW');
  var relaxW = getSetting_('ENDING_RELAX_WEIGHT');
  var entries = recentEndingEntries_(history, win);
  var recent = entries.map(function (e) { return e.id; });
  var enabled = enabledEndingIds_();
  var counts = {};
  recent.forEach(function (id) { if (id) counts[id] = (counts[id] || 0) + 1; });
  var last = recent.length ? recent[recent.length - 1] : '';
  var lastTwo = recent.slice(-2);

  var weights = {};
  var total = 0;
  ENDING_TYPES.forEach(function (t) {
    var w = 0;
    if (enabled.indexOf(t.id) !== -1) {
      w = t.relax ? relaxW : t.weight;
      w = w / (1 + (counts[t.id] || 0));
      if (last && t.id === last) w = 0;
      if (t.relax && lastTwo.indexOf('relax') !== -1) w = 0;
    }
    weights[t.id] = w;
    total += w;
  });
  if (total <= 0) {
    // 全部が除外されたとき（有効な型が1つだけ等）は、直前の制限を外す
    enabled.forEach(function (id) { weights[id] = 1; total += 1; });
  }
  return { weights: weights, recent: recent, total: total };
}

// 次回のオチの型を抽選する。rng は 0〜1 の乱数を返す関数（テスト用。省略時 Math.random）
//   戻り値: { id, label, how, weights, recent } / ENDING_ENABLED が FALSE のときは null
function chooseEnding_(history, rng) {
  if (!getSetting_('ENDING_ENABLED')) return null;
  var info = computeEndingWeights_(history);
  var r = (rng ? rng() : Math.random()) * info.total;
  var acc = 0;
  var pick = null;
  for (var i = 0; i < ENDING_TYPES.length; i++) {
    var w = info.weights[ENDING_TYPES[i].id] || 0;
    if (w <= 0) continue;
    acc += w;
    pick = ENDING_TYPES[i];
    if (r < acc) break;
  }
  if (!pick) pick = ENDING_TYPES[1];
  return { id: pick.id, label: pick.label, how: pick.how, weights: info.weights, recent: info.recent };
}

// 生成プロンプト（ユーザーメッセージ）に足すブロック（指定する型＋直近の締め方）
function buildEndingPromptBlock_(choice, history) {
  if (!choice) return '';
  var lines = [
    '【今回のオチ・展開の型（この型で締める。最重要）】',
    '■ ' + choice.label,
    choice.how,
    '- 指定の型以外の締め方（特に「まあいっか」「完璧じゃなくていい」「神経質にならなくていい」系の割り切り）で終わらせない',
  ];
  var entries = recentEndingEntries_(history, getSetting_('RECENT_OPENERS_COUNT')).slice(-3);
  if (entries.length) {
    lines.push('', '【直近のオチ（これらと同じ型・同じ言い回しで終わらせない）】');
    entries.forEach(function (e) {
      var tail = endingTail_(e.rec.parentText).replace(/\n/g, ' ／ ');
      lines.push('- [' + endingLabel_(e.id) + '] …' + truncate_(tail.slice(-40), 40));
    });
  }
  return lines.join('\n');
}

// 指定の型に沿っているかの確認。戻り値: 直してほしい点（soft。最終的に直らなくても投稿は止めない）
function checkEndingCompliance_(text, choice) {
  var soft = [];
  if (!choice || !text) return soft;
  if (choice.id !== 'relax') {
    var m = endingTail_(text).match(ENDING_RELAX_STRONG);
    if (m) soft.push('今回のオチは「' + choice.label + '」です。「' + m[0] + '」のような割り切り・気楽な締めは使わず、指定の型で締めてください');
  }
  return soft;
}

// validate の戻り値（{hard, soft}）に、オチの確認を足す
function withEndingCheck_(v, text, choice) {
  var extra = checkEndingCompliance_(text, choice);
  return { hard: v.hard, soft: v.soft.concat(extra) };
}

// =====================================================================
// プレビュー・推定の書き込み
// =====================================================================
// 「次回オチ案プレビュー」用の文章。抽選は確率なので、実際の選ばれやすさ（％）を示す
function previewNextEndingLines_() {
  var history = loadHistoryRecords_();
  var lines = [];
  if (!getSetting_('ENDING_ENABLED')) return ['オチの多様化は「設定」の ENDING_ENABLED で無効になっています。'];
  var info = computeEndingWeights_(history);
  lines.push('【直近のオチ（古い → 新しい）】');
  var entries = recentEndingEntries_(history, getSetting_('ENDING_RECENT_WINDOW'));
  if (!entries.length) lines.push('（共感・商品の投稿履歴がありません）');
  entries.forEach(function (e) {
    var tail = endingTail_(e.rec.parentText).replace(/\n/g, ' ／ ');
    var origin = e.rec.endingType ? '' : (e.id ? '（本文から推定）' : '');
    lines.push('・' + endingLabel_(e.id) + origin + ' …' + truncate_(tail.slice(-30), 30));
  });
  lines.push('', '【次回の選ばれやすさ】');
  ENDING_TYPES.forEach(function (t) {
    var w = info.weights[t.id] || 0;
    var pct = info.total > 0 ? Math.round((w / info.total) * 100) : 0;
    lines.push('・' + t.label + '：' + (w > 0 ? pct + '%' : '今回は選ばれません'));
  });
  lines.push('', '※ 実際の投稿では、この確率で抽選して生成に指定します（プレビューで型は確定しません）。');
  return lines;
}

// 履歴の「オチの型」が空欄の行を、本文の末尾から推定して埋める。既存の値は上書きしない。
//   opts.dryRun: true なら書き込まず件数だけ返す
//   戻り値: { filled, unknown, skipped }
function fillInferredEndings_(opts) {
  opts = opts || {};
  var t = readTable_(SHEET.history);
  if (!t.sheet) throw new Error('シート「' + SHEET.history + '」がありません');
  var typeCol = t.headers.indexOf('オチの型');
  var originCol = t.headers.indexOf('オチ型の由来');
  if (typeCol === -1 || originCol === -1) throw new Error('「投稿履歴」に「オチの型」「オチ型の由来」の列がありません。先にマイグレーションを実行してください');
  var res = { filled: 0, unknown: 0, skipped: 0 };
  var items = [];
  t.rows.forEach(function (r) {
    var kind = labelToKey_(HISTORY_KIND_LABELS, r['種別']);
    if (ENDING_KINDS.indexOf(kind) === -1) {
      res.skipped++;
      return;
    }
    if (trimStr_(r['オチの型'])) {
      res.skipped++;
      return;
    }
    var id = inferEndingType_(r['本文（親投稿）']);
    if (!id) {
      res.unknown++;
      return;
    }
    res.filled++;
    items.push({ row: r._row, id: id });
  });
  if (!opts.dryRun && items.length) {
    var sheet = t.sheet;
    items.forEach(function (it) {
      sheet.getRange(it.row, typeCol + 1).setNumberFormat('@').setValue(endingLabel_(it.id));
      sheet.getRange(it.row, originCol + 1).setNumberFormat('@').setValue('推定');
    });
  }
  return res;
}
