/**
 * Utils.gs
 * 汎用ヘルパー（文字列・日時・ハッシュ・ログ・排他ロック・実行時間の管理）。
 * Node.js版では各 .mjs に重複して書かれていた共通関数（charLen / sanitizeJsonControlChars / unescapeNewlines など）をここに集約。
 */

// =====================================================================
// 文字列
// =====================================================================
function sleep_(ms) {
  Utilities.sleep(ms);
}

// サロゲートペア・絵文字を1文字として数える
function charLen_(s) {
  return Array.from(String(s === null || s === undefined ? '' : s)).length;
}

function countEmoji_(text) {
  var m = String(text || '').match(/\p{Extended_Pictographic}/gu);
  return m ? m.length : 0;
}

function pickRandom_(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

// 文字列リテラル内の生の制御文字（改行など）をエスケープして、JSONとして読めるようにする
function sanitizeJsonControlChars_(text) {
  var out = '';
  var inString = false;
  var escaped = false;
  for (var i = 0; i < text.length; i++) {
    var ch = text[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out;
}

// 文字列として残った「\n」（バックスラッシュ+n）を本物の改行にする
function unescapeNewlines_(text) {
  return String(text === null || text === undefined ? '' : text).replace(/\\r\\n|\\n/g, '\n');
}

// テキスト中の最初の { から最後の } までをJSONとして読む（ツール呼び出しが無かったときの保険）
function parseJsonFromText_(text) {
  var s = text.indexOf('{');
  var e = text.lastIndexOf('}');
  if (s === -1 || e < s) throw new Error('JSONが見つかりません');
  return JSON.parse(sanitizeJsonControlChars_(text.slice(s, e + 1)));
}

function truncate_(text, n) {
  var t = String(text === null || text === undefined ? '' : text);
  return t.length > n ? t.slice(0, n) + '…' : t;
}

// SHA-256 の先頭12桁（プロフィールの変更検知用）
function hashText_(text) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8);
  var hex = bytes
    .map(function (b) {
      var v = (b < 0 ? b + 256 : b).toString(16);
      return v.length === 1 ? '0' + v : v;
    })
    .join('');
  return hex.slice(0, 12);
}

// =====================================================================
// 日時（スクリプトのタイムゾーン = appsscript.json の timeZone）
// =====================================================================
function toMs_(v) {
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim()) {
    var t = Date.parse(v.trim().replace(' ', 'T'));
    return isNaN(t) ? NaN : t;
  }
  return NaN;
}

function formatDate_(v, fmt) {
  var ms = toMs_(v);
  if (isNaN(ms)) return '';
  return Utilities.formatDate(new Date(ms), Session.getScriptTimeZone(), fmt || 'yyyy-MM-dd HH:mm:ss');
}

// 今日（スクリプトのタイムゾーン）の日付文字列
function todayKey_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

// =====================================================================
// ログ（ログシートに書き出す。コンソールにも出す）
// =====================================================================
var _logBuffer = [];
var _runLabel = '';

function redact_(text) {
  var out = String(text);
  try {
    var props = PropertiesService.getScriptProperties();
    var keys = ['ANTHROPIC_API_KEY', 'ACCESS_TOKEN', 'RAKUTEN_APP_ID', 'RAKUTEN_ACCESS_KEY', 'RAKUTEN_AFFILIATE_ID'];
    keys.forEach(function (k) {
      var v = String(props.getProperty(k) || '');
      if (v.length >= 8) out = out.split(v).join('***');
    });
  } catch (e) {
    // プロパティが読めなければそのまま
  }
  return out;
}

function log_(level, message) {
  var line = redact_(message);
  Logger.log('[' + level + '] ' + line);
  _logBuffer.push([new Date(), level, _runLabel, line]);
}

function logInfo_(message) {
  log_('INFO', message);
}

function logWarn_(message) {
  log_('WARN', message);
}

function logError_(message) {
  log_('ERROR', message);
}

// ログシートへ書き出す（実行の最後に必ず呼ぶ。失敗しても処理は止めない）
function flushLogs_() {
  if (!_logBuffer.length) return;
  var rows = _logBuffer;
  _logBuffer = [];
  try {
    appendLogRows_(rows); // Sheets.gs
  } catch (e) {
    Logger.log('ログシートへの書き込みに失敗: ' + e.message);
  }
}

// =====================================================================
// 排他ロック（トリガーの重複起動・手動実行との競合を防ぐ）
// =====================================================================
var _lockHeld = false;

function withScriptLock_(waitMs, fn) {
  if (_lockHeld) return fn(); // 入れ子のときは二重に取らない
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(waitMs)) {
    throw new Error('別の処理が実行中のため、今回は実行しませんでした（しばらくしてからもう一度お試しください）');
  }
  _lockHeld = true;
  try {
    return fn();
  } finally {
    _lockHeld = false;
    try {
      lock.releaseLock();
    } catch (e) {
      // 解放に失敗しても、実行終了時に自動で解放される
    }
  }
}

// =====================================================================
// 実行時間の管理（GASは1回6分まで）
// =====================================================================
var _runStartMs = 0;

function beginRun_(label) {
  _runStartMs = Date.now();
  _runLabel = label || '';
  resetSettingsCache_();
}

function timeLeftMs_() {
  if (!_runStartMs) return INTERNAL.RUN_TIME_BUDGET_MS;
  return INTERNAL.RUN_TIME_BUDGET_MS - (Date.now() - _runStartMs);
}

// 次のAPI呼び出しに進む前に呼ぶ。上限を超えていたら中断（6分の強制終了で中途半端な状態になるのを避ける）
function assertTimeLeft_() {
  if (_runStartMs && timeLeftMs_() <= 0) {
    throw new Error('実行時間の上限（約5分30秒）に近づいたため中断しました。もう一度実行してください');
  }
}

// =====================================================================
// UI（メニューから実行したときだけダイアログを出す。トリガー実行では出さない）
// =====================================================================
function getUi_() {
  try {
    return SpreadsheetApp.getUi();
  } catch (e) {
    return null;
  }
}

// ダイアログがあれば表示、なければログに残す
function notify_(title, message) {
  var ui = getUi_();
  if (ui) {
    try {
      ui.alert(title, message, ui.ButtonSet.OK);
      return;
    } catch (e) {
      // UIが使えない実行（トリガー等）ではログだけ
    }
  }
  logInfo_(title + ': ' + message);
}

// はい／いいえ。UIが無い実行では defaultYes を返す
function confirm_(title, message, defaultYes) {
  var ui = getUi_();
  if (!ui) return !!defaultYes;
  try {
    return ui.alert(title, message, ui.ButtonSet.YES_NO) === ui.Button.YES;
  } catch (e) {
    return !!defaultYes;
  }
}

function toast_(message, title) {
  try {
    SpreadsheetApp.getActiveSpreadsheet().toast(message, title || TOOL_NAME, 5);
  } catch (e) {
    // 無視
  }
}
