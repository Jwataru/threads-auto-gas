// =====================================================================
// 投稿する時間帯に合った内容にする（朝に寝かしつけ・夜に朝の支度、のズレを防ぐ）
//   1) 投稿の指示に「いまの時間帯」を入れる
//   2) 時間帯が決まっているテーマ（寝かしつけ・朝の支度 など）を、合わない時間には選ばない
//   3) 生成された文面に合わない場面があれば、書き直しさせる
//   設定「投稿の時間帯に合わせる」（TIME_AWARE_POSTING）で、まとめてオフにできる
// =====================================================================

var TIME_SLOT_NAMES = ['朝', '昼', '夕方', '夜', '深夜'];
// 「テーマ管理」の「時間帯」列の初期表示。テーマの文章から自動で判定する（空欄も同じ扱い）
var SLOT_AUTO_LABEL = '自動判定';

// 時間帯: 朝 5〜10時 / 昼 11〜15時 / 夕方 16〜18時 / 夜 19〜23時 / 深夜 0〜4時（スクリプトのタイムゾーン）
function currentTimeSlot_(ms) {
  var h = Number(formatDate_(ms || Date.now(), 'H'));
  if (h >= 5 && h <= 10) return '朝';
  if (h >= 11 && h <= 15) return '昼';
  if (h >= 16 && h <= 18) return '夕方';
  if (h >= 19 && h <= 23) return '夜';
  return '深夜';
}

function timeAwareEnabled_() {
  return !!getSetting_('TIME_AWARE_POSTING');
}

// 場面ごとの言葉（文中・テーマ文に出てきたら、その時間帯の話とみなす）
var TIME_WORDS = {
  morning: /朝の支度|朝支度|朝のバタバタ|朝バタバタ|朝ごはんの準備|朝ご飯の準備|朝食の準備|朝食作り|登園準備|登園前|出勤前|朝イチ|寝起き|起きたばかり/,
  night: /寝かしつけ|寝かせ|ねんね|夜泣き|おやすみ|就寝|夜中|寝落ち|夜更かし/,
  evening: /寝る前|お風呂上が|お風呂タイム|入浴/,
};

// 文（テーマ・投稿文）が合う時間帯。戻り値: null（時間帯の指定なし）または { slots: [合う時間帯], word: 見つかった言葉, label: '朝'|'夜' など }
function timeSlotsOfText_(text) {
  var s = String(text || '');
  var m = TIME_WORDS.morning.exec(s);
  var n = TIME_WORDS.night.exec(s);
  var e = TIME_WORDS.evening.exec(s);
  if (n && /昼寝|お昼寝/.test(s)) n = null; // 昼寝の話は昼にも合う
  var hits = [m, n, e].filter(function (x) { return !!x; });
  if (!hits.length) return null;
  if (m && (n || e)) return null; // 1日の流れを書いた文は、時間帯を決めない
  if (m) return { slots: ['朝'], word: m[0], label: '朝' };
  if (n) return { slots: ['夜', '深夜'], word: n[0], label: '夜' };
  return { slots: ['夕方', '夜', '深夜'], word: e[0], label: '夕方〜夜' };
}

// 「テーマ管理」の「時間帯」列の指定が、いまの時間帯に合うか。空欄＝指定なし
function slotOverrideAllows_(override, slot) {
  var o = trimStr_(override);
  if (!o || o === SLOT_AUTO_LABEL || o === '指定なし') return true;
  if (o.indexOf(slot) !== -1) return true;
  if (slot === '深夜' && o.indexOf('夜') !== -1) return true;
  return false;
}

// 「テーマ管理」の「時間帯」列 { テーマ文: 指定 }（指定のある行だけ）
function loadThemeSlotOverrides_() {
  var out = {};
  var t = readTable_(SHEET.themes);
  if (!t.sheet || t.headers.indexOf('時間帯') === -1) return out;
  t.rows.forEach(function (r) {
    var o = trimStr_(r['時間帯']);
    if (!o || o === SLOT_AUTO_LABEL) return;
    var text = trimStr_(r['テーマ／ラベル']) || trimStr_(r['キーワード（商品検索のみ）']);
    if (text) out[text] = o;
  });
  return out;
}

// テーマ1件が、いまの時間帯に合うか
function themeFitsNow_(text, overrides, slot) {
  var o = overrides[trimStr_(text)];
  if (o) return slotOverrideAllows_(o, slot);
  var ts = timeSlotsOfText_(text);
  return !ts || ts.slots.indexOf(slot) !== -1;
}

// テーマ（文字列）の一覧から、いまの時間帯に合うものだけを返す。合うものが1つも無いときは、そのまま全部を返す
function filterThemesForNow_(themes) {
  if (!timeAwareEnabled_() || !themes || !themes.length) return themes;
  var slot = currentTimeSlot_();
  var ov = loadThemeSlotOverrides_();
  var ok = themes.filter(function (t) { return themeFitsNow_(t, ov, slot); });
  if (ok.length === themes.length) return themes;
  if (!ok.length) {
    logWarn_('時間帯（' + slot + '）に合うテーマが無いため、時間帯を問わず選びます');
    return themes;
  }
  logInfo_('時間帯（' + slot + '）に合わないテーマ ' + (themes.length - ok.length) + '件を、今回は除外します');
  return ok;
}

// 検索テーマ（{label, keyword}）の一覧から、いまの時間帯に合うものだけを返す
function filterQueriesForNow_(queries) {
  if (!timeAwareEnabled_() || !queries || !queries.length) return queries;
  var slot = currentTimeSlot_();
  var ov = loadThemeSlotOverrides_();
  var ok = queries.filter(function (q) {
    var o = ov[trimStr_(q.label)] || ov[trimStr_(q.keyword)];
    if (o) return slotOverrideAllows_(o, slot);
    var ts = timeSlotsOfText_(q.label + ' ' + (q.keyword || ''));
    return !ts || ts.slots.indexOf(slot) !== -1;
  });
  if (ok.length === queries.length) return queries;
  if (!ok.length) return queries;
  logInfo_('時間帯（' + slot + '）に合わない検索テーマ ' + (queries.length - ok.length) + '件を、今回は除外します');
  return ok;
}

// 投稿の指示に入れる文章（オフのときは空）
function buildTimeBlock_() {
  if (!timeAwareEnabled_()) return '';
  var slot = currentTimeSlot_();
  var hhmm = formatDate_(Date.now(), 'H:mm');
  var avoid = {
    '朝': '寝かしつけ・夜泣き・お風呂上がり・就寝前・夜ふかし など夜の場面',
    '昼': '寝かしつけ・夜泣き・就寝前 など夜の場面、朝の支度・出勤前・登園準備 など朝の場面',
    '夕方': '朝の支度・出勤前・登園準備 など朝の場面、寝かしつけ・夜泣き など夜中の場面',
    '夜': '朝の支度・出勤前・登園準備 など朝の場面',
    '深夜': '朝の支度・出勤前・登園準備 など朝の場面',
  }[slot];
  return '【いまの時間帯】' + slot + '（' + hhmm + 'ごろ。読む人がこの時間帯に見る投稿です）\n' +
    '- 時間帯に合わない場面は書かない（避ける: ' + avoid + '）\n' +
    '- 「いま〜している」「今朝」「今夜」など時刻に触れる言い方は、いまの時間帯と矛盾させない\n' +
    '- テーマが時間帯を限定していない場合も、いまの時間帯に自然な場面を選ぶ';
}

// 文面に、いまの時間帯に合わない場面の言葉があれば、直してほしい点の配列を返す
function timeMismatchIssues_(text) {
  if (!timeAwareEnabled_()) return [];
  var slot = currentTimeSlot_();
  var s = String(text || '');
  var out = [];
  var m = TIME_WORDS.morning.exec(s);
  if (m && slot !== '朝') out.push('「' + m[0] + '」は朝の場面ですが、いまは' + slot + 'です。いまの時間帯に合う場面に書き直してください');
  var n = TIME_WORDS.night.exec(s);
  if (n && !/昼寝|お昼寝/.test(s) && ['朝', '昼', '夕方'].indexOf(slot) !== -1) out.push('「' + n[0] + '」は夜の場面ですが、いまは' + slot + 'です。いまの時間帯に合う場面に書き直してください');
  var e = TIME_WORDS.evening.exec(s);
  if (e && ['朝', '昼'].indexOf(slot) !== -1) out.push('「' + e[0] + '」は夕方〜夜の場面ですが、いまは' + slot + 'です。いまの時間帯に合う場面に書き直してください');
  return out;
}

// 検証結果に、時間帯のチェックを足す。soft=true なら「直してほしい（軽微）」扱い（商品あり投稿用。商品が夜向けの本でも投稿できるように）
function withTimeCheck_(v, text, soft) {
  var extra = timeMismatchIssues_(text);
  if (!extra.length) return v;
  return soft ? { hard: v.hard, soft: v.soft.concat(extra) } : { hard: v.hard.concat(extra), soft: v.soft };
}
