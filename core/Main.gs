/**
 * Main.gs
 * エントリーポイント（トリガー・メニュー・Apps Scriptエディタの「実行」から呼ばれる関数）。
 * Node.js版 run_scheduled.mjs（投稿タイプの抽選）と、各 .mjs の main() に相当。
 *
 *  ■ 定期実行（トリガーに登録するのはこれだけ）
 *     runScheduledPost()    投稿タイプを重み付き抽選して1回投稿する
 *     refreshThreadsToken() Threadsのアクセストークンを更新する（毎週）
 *
 *  ■ 手動テスト（エディタから実行）
 *     testPostOnce() / testPostEmpathy() / testPostQuestion()   実際に1回投稿する
 *     previewPostOnce() / previewPostEmpathy() / previewPostQuestion()   文面を作るだけ（投稿しない）
 *
 *  ■ 設定・保守
 *     setupSheets()  refreshSettings()  appendThemes()  runMigration()  setupTriggers()  removeTriggers()
 *
 * すべて LockService で排他制御され、実行ログは「ログ」シートに残る。
 */

// =====================================================================
// 1. 共通：排他制御・ログ・エラー処理
// =====================================================================
// 例外は呼び出し元（トリガー／メニュー）にも投げ直す。opts: { waitMs, notifyEmail }
function runEntry_(label, opts, fn) {
  opts = opts || {};
  beginRun_(label);
  try {
    return withScriptLock_(opts.waitMs || 30000, fn);
  } catch (e) {
    logError_(label + ' が失敗しました: ' + e.message);
    if (opts.notifyEmail) sendErrorEmail_(label, e);
    throw e;
  } finally {
    flushLogs_();
    if (!opts.noGuide) refreshGuideQuietly_();
  }
}

function sendErrorEmail_(label, e) {
  try {
    if (/別の処理が実行中/.test(e.message)) return; // 重複起動の見送りは通知しない
    var to = trimStr_(getSetting_('ERROR_NOTIFY_EMAIL'));
    if (!to) return;
    MailApp.sendEmail(
      to,
      '【' + TOOL_NAME + '】' + label + ' に失敗しました',
      label + ' が失敗しました。\n\n' + e.message + '\n\n詳細はスプレッドシートの「' + SHEET.logs + '」シートを確認してください。\n' + getSpreadsheet_().getUrl()
    );
  } catch (e2) {
    logWarn_('エラー通知メールの送信に失敗しました: ' + e2.message);
  }
}

// 投稿後の共通処理（失敗しても投稿結果は変えない）
function afterPost_(runBy) {
  try {
    updateThemeUsageColumns_();
  } catch (e) {
    logWarn_('テーマ使用状況の更新に失敗しました: ' + e.message);
  }
  if (runBy === '自動') runAppend_({ mode: 'auto' });
}

// =====================================================================
// 2. 定期実行
// =====================================================================
// 重みに従って投稿タイプを1つ選ぶ
function chooseMode_() {
  var table = [
    { mode: 'empathy', weight: getSetting_('WEIGHT_EMPATHY') },
    { mode: 'question', weight: getSetting_('WEIGHT_QUESTION') },
    { mode: 'product', weight: productAvailable_() ? getSetting_('WEIGHT_PRODUCT') : 0 },
    { mode: 'insight', weight: getSetting_('WEIGHT_INSIGHT') > 0 && insightAvailable_() ? getSetting_('WEIGHT_INSIGHT') : 0 },
  ];
  if (!productAvailable_() && getSetting_('WEIGHT_PRODUCT') > 0) logInfo_('楽天APIが未設定のため、今回は商品あり投稿を抽選から外します（共感・問いかけのみ）');
  var total = table.reduce(function (s, t) { return s + t.weight; }, 0);
  if (!(total > 0)) throw new Error(productAvailable_() ? '「設定」シートの投稿比率（共感・問いかけ・商品あり）がすべて0です。どれか1つは1以上にしてください' : '投稿できる種類がありません。楽天APIが未設定のため商品あり投稿は使えません。「設定」シートで共感か問いかけの投稿比率を1以上にするか、楽天のキーを設定してください')
  var r = Math.random() * total;
  for (var i = 0; i < table.length; i++) {
    r -= table[i].weight;
    if (r < 0 && table[i].weight > 0) return table[i].mode;
  }
  return table.filter(function (t) { return t.weight > 0; })[0].mode;
}

var MODE_LABELS = { empathy: '共感つぶやき', question: '問いかけ投稿', product: '商品あり投稿', insight: 'インサイト祭り投稿' };

function runMode_(mode, opts) {
  if (mode === 'empathy') return postEmpathy_(opts);
  if (mode === 'question') return postQuestion_(opts);
  if (mode === 'product') return postProduct_(opts);
  if (mode === 'insight') return postInsight_(opts);
  throw new Error('未知の投稿タイプです: ' + mode);
}

// 構造が古ければ、不足分だけを安全に追加する（既存データは消えない）
function autoMigrateIfNeeded_() {
  if (isSchemaCurrent_()) return;
  logInfo_('シートの構造が最新版でないため、マイグレーションを実行します（追加のみ。入力済みのデータは変更しません）');
  migrateSheetsCore_({});
}

// トリガーに登録する関数。引数にはトリガーのイベントが渡されるので、文字列のときだけ「投稿タイプの固定」として扱う
function runScheduledPost(forceMode) {
  var forced = typeof forceMode === 'string' ? forceMode : '';
  return runEntry_('定期実行', { notifyEmail: true }, function () {
    autoMigrateIfNeeded_();
    resetSettingsCache_();
    if (!getSetting_('POST_ENABLED')) {
      logInfo_('「自動投稿をオンにする」がオフのため、投稿しませんでした');
      return { skipped: true };
    }
    var limit = getSetting_('DAILY_POST_LIMIT');
    var done = countAutoPostsToday_();
    if (done >= limit) {
      logInfo_('今日の自動投稿は上限（' + limit + '回）に達しているため、投稿しませんでした（実施済み ' + done + '回）');
      return { skipped: true };
    }
    var mode = forced || chooseMode_();
    logInfo_('今回の投稿タイプ: ' + MODE_LABELS[mode] + (forced ? '（固定指定）' : '（抽選）') + ' / ツール v' + TOOL_VERSION);
    var res = runMode_(mode, { runBy: '自動' });
    logInfo_('完了: ' + MODE_LABELS[mode] + ' — ' + res.status);
    afterPost_('自動');
    return res;
  });
}

// =====================================================================
// 3. 手動テスト
// =====================================================================
function manualPost_(label, mode, dryRun, overrides) {
  return runEntry_(label, {}, function () {
    autoMigrateIfNeeded_();
    var res = runMode_(mode, { runBy: '手動', dryRun: dryRun, overrides: overrides });
    logInfo_('完了: ' + MODE_LABELS[mode] + ' — ' + res.status);
    if (!dryRun) afterPost_('手動');
    return res;
  });
}

function testPostOnce(overrides) { return manualPost_('テスト投稿（商品あり）', 'product', false, overrides && typeof overrides === 'object' && !overrides.triggerUid ? overrides : undefined); }
function testPostEmpathy() { return manualPost_('テスト投稿（共感）', 'empathy', false); }
function testPostQuestion() { return manualPost_('テスト投稿（問いかけ）', 'question', false); }

function previewPostOnce() { return manualPost_('プレビュー（商品あり）', 'product', true); }
function previewPostEmpathy() { return manualPost_('プレビュー（共感）', 'empathy', true); }
function previewPostQuestion() { return manualPost_('プレビュー（問いかけ）', 'question', true); }

// =====================================================================
// 4. 設定・保守
// =====================================================================
// 初期セットアップ（シート作成）。何度実行してもよい（足りないものだけ作る）
function setupSheets() {
  return runEntry_('初期セットアップ', {}, function () {
    var report = migrateSheetsCore_({ seed: true });
    refreshGuideSheet_();
    report.forEach(function (l) { logInfo_(l); });
    return report;
  });
}

// アップデート後の差分反映。不足しているシート・見出し・設定行だけを追加し、入力済みのデータは変更しない
//   opts.backup: true=先にスプレッドシートのコピーを作る / false=作らない / 未指定=「設定」の BACKUP_ON_UPDATE に従う
//   opts.fillEndings: true なら、履歴の「オチの型」が空欄の行に、本文から推定した型を書き込む（空欄のセルだけ。既存の値は上書きしない）
function runMigration(opts) {
  opts = opts && typeof opts === 'object' && !opts.triggerUid ? opts : {};
  var fill = opts.fillEndings === true;
  return runEntry_('マイグレーション', {}, function () {
    // バックアップを作るか: 呼び出しで指定があればそれ、なければ「設定」の BACKUP_ON_UPDATE に従う
    var backup = opts.backup === true;
    if (opts.backup === undefined) {
      try { backup = !!getSetting_('BACKUP_ON_UPDATE'); } catch (e) { backup = false; }
    }
    var url = '';
    if (backup) {
      try {
        url = backupSpreadsheet_();
        logInfo_('バックアップを作成しました: ' + url);
      } catch (e) {
        logWarn_('⚠ バックアップの作成に失敗しました（アップデートは続けます）: ' + e.message);
      }
    }
    var report = migrateSheetsCore_({});
    try {
      if (ensureEditTrigger_()) report.push('「現在の状況」が、設定などを書き換えたときに自動で更新されるようにしました');
    } catch (e) {
      report.push('⚠ 設定変更時の「現在の状況」自動更新を有効にできませんでした（権限の確認が必要かもしれません）: ' + e.message);
    }
    if (fill) {
      var f = fillInferredEndings_({});
      report.push('過去投稿のオチ型を推定して記入: ' + f.filled + '件 / 推定できず空欄のまま ' + f.unknown + '件 / 対象外・記入済み ' + f.skipped + '件');
    }
    refreshGuideSheet_();
    report.forEach(function (l) { logInfo_(l); });
    return { report: report, backupUrl: url };
  });
}

// 差分アップデートの入口（エディタから実行する場合はこれ）。runMigration / migrateSheets と同じ動き
//   opts: { backup: true でバックアップを作成, fillEndings: true で過去行のオチ型を推定して記入 }
function migrateAll(opts) {
  return runMigration(opts);
}

function migrateSheets() {
  return runMigration({});
}

// 履歴の「オチの型」が空欄の行を、本文の末尾から推定して埋める（空欄のセルだけ。既存の値・本文は変更しない）
//   opts.dryRun: true なら書き込まず件数だけ返す
function fillEndingTypes(opts) {
  opts = opts && typeof opts === 'object' && !opts.triggerUid ? opts : {};
  return runEntry_('オチ型の推定記入', {}, function () {
    autoMigrateIfNeeded_();
    var r = fillInferredEndings_({ dryRun: opts.dryRun === true });
    logInfo_('オチ型の推定' + (opts.dryRun ? '（確認のみ）' : '') + ': 記入' + (opts.dryRun ? '予定 ' : ' ') + r.filled + '件 / 推定できず空欄 ' + r.unknown + '件 / 対象外・記入済み ' + r.skipped + '件');
    return r;
  });
}

// 次回のオチの型の選ばれやすさを表示用の文章（行の配列）で返す
function previewNextEnding() {
  return runEntry_('次回オチ案プレビュー', {}, function () {
    autoMigrateIfNeeded_();
    return previewNextEndingLines_();
  });
}

// プロフィールから、ペルソナ・テーマ・例文を生成して保存する。opts.fresh=true でペルソナ・例文も作り直す
//   opts.confirm: false なら確認ダイアログを出さずに保存（UIが無い実行では常に保存）
function refreshSettings(opts) {
  opts = opts && typeof opts === 'object' && !opts.triggerUid ? opts : {};
  return runEntry_('設定の生成', { waitMs: 60000 }, function () {
    autoMigrateIfNeeded_();
    toast_('設定を生成しています（1〜2分かかります）…');
    var data = generateSettingsData_({ fresh: !!opts.fresh });
    var preview = buildGeneratePreview_(data);
    var ok = opts.confirm === false ? true : confirm_(
      '設定の生成が完了しました',
      preview + '\n\n【保存の影響】AIが作った既存のテーマ・例文は入れ替わります（手入力した行は残ります）。\nこの内容で保存しますか？',
      true
    );
    if (!ok) {
      logInfo_('保存をキャンセルしました（何も変更していません）');
      return { saved: false, preview: preview };
    }
    saveGeneratedSettings_(data);
    logInfo_('設定を保存しました\n' + preview);
    refreshGuideSheet_();
    return { saved: true, preview: preview };
  });
}

// テーマを追加生成する（手動。保持上限の範囲で、閾値に関係なく追加）
function appendThemes() {
  return runEntry_('テーマの追加生成', { waitMs: 60000 }, function () {
    var r = runAppend_({ mode: 'manual' });
    if (r.appended) updateThemeUsageColumns_();
    return r;
  });
}

function updateThemeUsage() {
  return runEntry_('テーマ使用状況の更新', {}, function () {
    updateThemeUsageColumns_();
    logInfo_('「' + SHEET.themes + '」の使用状況を更新しました');
  });
}

// Threadsのアクセストークンを更新する（トリガーからも呼ばれる）
function refreshThreadsToken() {
  return runEntry_('Threadsトークン更新', { notifyEmail: true }, function () {
    return refreshThreadsToken_();
  });
}

// =====================================================================
// 5. トリガー（定期実行の登録・解除）
// =====================================================================
// 「8:00,12:30,18:30」→ [{h:8,m:0},{h:12,m:30},{h:18,m:30}]
function parsePostHours_(list) {
  var seen = {};
  var out = [];
  list.forEach(function (raw) {
    var s = String(raw).normalize('NFKC').trim();
    var m = s.match(/^(\d{1,2})(?::(\d{1,2}))?$/);
    if (!m) throw new Error('「投稿する時刻」の形式が不正です: "' + raw + '"（例: 8:00,12:30,18:30）');
    var h = Number(m[1]);
    var mi = m[2] === undefined ? 0 : Number(m[2]);
    if (h > 23 || mi > 59) throw new Error('「投稿する時刻」に範囲外の値があります: "' + raw + '"');
    var key = h + ':' + mi;
    if (!seen[key]) {
      seen[key] = true;
      out.push({ h: h, m: mi });
    }
  });
  if (!out.length) throw new Error('「投稿する時刻」が空です（例: 8:00,12:30,18:30）');
  return out;
}

function ownTriggers_() {
  return ScriptApp.getProjectTriggers().filter(function (t) {
    var fn = t.getHandlerFunction();
    return fn === 'runScheduledPost' || fn === 'refreshThreadsToken';
  });
}

// 「設定」「テーマ管理」「例文」「生成設定」を書き換えたとき、「現在の状況」シートを自動で更新する（編集トリガー）
//   ハンドラは Loader.gs の予備枠 menuSlot1（Entry.gs の CORE_SLOTS で statusOnEdit に割り当て）なので、Loader.gs の貼り替えは不要
var STATUS_EDIT_HANDLER = 'menuSlot1';

function hasEditTrigger_() {
  return ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === STATUS_EDIT_HANDLER; });
}

// 編集トリガーが無ければ作る。戻り値: true=作った / false=すでにあった
function ensureEditTrigger_() {
  if (hasEditTrigger_()) return false;
  ScriptApp.newTrigger(STATUS_EDIT_HANDLER).forSpreadsheet(getSpreadsheet_()).onEdit().create();
  return true;
}

function statusOnEdit(e) {
  try {
    var name = e && e.range && e.range.getSheet().getName();
    if ([SHEET.settings, SHEET.themes, SHEET.examples, SHEET.generated].indexOf(name) === -1) return;
    try {
      withScriptLock_(8000, function () {
        resetSettingsCache_();
        refreshGuideQuietly_();
      });
    } catch (e2) { /* 別の処理が実行中のときは、その処理の終わりに更新される */ }
  } catch (e3) { /* 編集の邪魔はしない */ }
}

// 「設定」シートの時刻に合わせて、トリガーを作り直す（既存の本ツールのトリガーは置き換える）
function setupTriggers() {
  return runEntry_('トリガー設定', {}, function () {
    var times = parsePostHours_(getSetting_('POST_HOURS'));
    ownTriggers_().forEach(function (t) { ScriptApp.deleteTrigger(t); });
    var lines = [];
    times.forEach(function (t) {
      var b = ScriptApp.newTrigger('runScheduledPost').timeBased().everyDays(1).atHour(t.h);
      if (t.m) b.nearMinute(t.m);
      b.create();
      lines.push(t.h + ':' + (t.m < 10 ? '0' + t.m : t.m));
    });
    // 作成結果を読み直して確認する（作ったつもりで0件、を防ぐ）
    var made = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'runScheduledPost'; }).length;
    if (made !== times.length) {
      throw new Error('トリガーを ' + times.length + ' 件作成しましたが、確認すると ' + made + ' 件でした。Apps Scriptの左メニュー「トリガー」画面（時計アイコン）で状態を確認してください。');
    }
    try {
      if (ensureEditTrigger_()) logInfo_('「現在の状況」の自動更新（設定を書き換えたとき）を有効にしました');
    } catch (e) {
      logWarn_('設定変更時の「現在の状況」自動更新を有効にできませんでした（自動投稿には影響しません）: ' + e.message);
    }
    logInfo_('定期投稿のトリガーを設定しました: 毎日 ' + lines.join(' / ') + '（Googleの仕様で、実際の実行は指定時刻の前後15分ほどずれます）');
    if (getSetting_('REFRESH_TOKEN_WEEKLY')) {
      ScriptApp.newTrigger('refreshThreadsToken').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(4).create();
      logInfo_('Threadsトークンの自動更新（毎週月曜 4時台）を設定しました');
    }
    return lines;
  });
}

function removeTriggers() {
  return runEntry_('トリガー解除', {}, function () {
    var list = ownTriggers_();
    list.forEach(function (t) { ScriptApp.deleteTrigger(t); });
    logInfo_('トリガーを ' + list.length + ' 件解除しました（自動投稿は止まります）');
    return list.length;
  });
}
