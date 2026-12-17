/**
 * Menu.gs
 * スプレッドシートのカスタムメニュー「自動投稿ツール」と、非エンジニア向けの補助機能
 * （APIキー入力・接続チェック・診断・「はじめに」「現在の状況」シートの更新・バージョン表示）。
 * 実際の処理は Main.gs / Generator.gs / Poster.gs などにあり、ここは「ボタンの裏側」だけ。
 */

function onOpen() {
  var ui = SpreadsheetApp.getUi();
  ui.createMenu('自動投稿ツール')
    .addSubMenu(
      ui.createMenu('初期セットアップ')
        .addItem('① シート生成', 'menuSetup')
        .addItem('② APIキー・トークン設定', 'menuSetSecrets')
        .addItem('③ 接続チェック', 'menuCheckConnections')
        .addItem('④ 設定生成（プロフィールから）', 'menuGenerate')
    )
    .addSubMenu(
      ui.createMenu('単体投稿実行（実際に投稿します）')
        .addItem('a 共感投稿', 'menuPostEmpathy')
        .addItem('b 問いかけ投稿', 'menuPostQuestion')
        .addItem('c 商品投稿', 'menuPostProduct')
        .addItem('抽選投稿（a・b・c から設定比率に応じて投稿）', 'menuRunNow')
    )
    .addSubMenu(
      ui.createMenu('自動投稿設定')
        .addItem('自動投稿開始', 'menuSetupTriggers')
        .addItem('自動投稿停止', 'menuRemoveTriggers')
    )
    .addSubMenu(
      ui.createMenu('メンテナンス')
        .addItem('テーマ追加生成', 'menuAppendThemes')
        .addItem('最新版にアップデート（ツールの更新＋シートの更新）', 'menuMigrate')
        .addItem('Threadsトークンを今すぐ更新', 'menuRefreshToken')
    )
    .addToUi();
}

// メニュー操作の共通ラッパー: エラーはダイアログで見せる（詳細は「ログ」シート）
function menuRun_(title, fn) {
  try {
    return fn();
  } catch (e) {
    notify_(title + ' — エラー', e.message + '\n\n（詳細は「' + SHEET.logs + '」シートにも記録されています）');
    return null;
  }
}

function formatResultMessage_(res) {
  if (!res) return '';
  if (res.status === 'プレビュー') {
    return '【投稿しません（プレビュー）】\n\n' + (res.title ? '商品: ' + res.title + '\n\n' : '') + res.text + (res.childText ? '\n\n--- 子投稿 ---\n' + res.childText : '');
  }
  return '投稿しました（' + res.status + '）\n\n' + (res.title ? '商品: ' + res.title + '\n\n' : '') + res.text + (res.childText ? '\n\n--- 子投稿 ---\n' + res.childText : '');
}

function menuSetup() {
  menuRun_('初期セットアップ', function () {
    var report = setupSheets();
    notify_('初期セットアップ完了', report.join('\n') + '\n\n次は「初期セットアップ → ② APIキー・トークン設定」に進んでください。\n※「設定」シートの「プロフィール文」「補足設定」を、ご自身のアカウントの内容に書き換えてください。');
  });
}

function menuSetSecrets() {
  menuRun_('APIキー・トークンの設定', function () {
    var ui = getUi_();
    if (!ui) throw new Error('メニューから実行してください');
    var props = PropertiesService.getScriptProperties();
    var changed = 0;
    for (var i = 0; i < SECRET_DEFS.length; i++) {
      var d = SECRET_DEFS[i];
      var current = getSecret_(d.key);
      var res = ui.prompt(
        'APIキー・トークンの設定（' + (i + 1) + '/' + SECRET_DEFS.length + '）',
        d.label + '\n（' + d.hint + '）\n\n' + (current ? '✔ 設定済みです。変更しない場合は空欄のまま「OK」を押してください。' : (d.required ? '✖ 未設定です。' : '－ 未設定です。商品あり投稿を使わない場合は、空欄のまま「OK」を押してください（共感・問いかけ投稿は楽天なしで使えます）。')) + '\n※「キャンセル」で中断します（ここまでの入力は保存されます）。',
        ui.ButtonSet.OK_CANCEL
      );
      if (res.getSelectedButton() !== ui.Button.OK) break;
      var v = res.getResponseText().trim();
      if (!v) continue;
      props.setProperty(d.key, v);
      changed++;
    }
    notify_('APIキー・トークンの設定', changed + ' 件を保存しました（スクリプトプロパティに保存され、シートには残りません）。\n次は「初期セットアップ → ③ 接続チェック」で確認してください。');
    refreshGuideQuietly_();
  });
}

// ---------------------------------------------------------------------
// 接続チェック
// ---------------------------------------------------------------------
function checkConnections_() {
  var lines = [];
  var missing = missingSecrets_();
  if (missing.length) lines.push('✖ 未設定のキー: ' + missing.join(', '));

  var check = function (name, fn) {
    try {
      lines.push('✔ ' + name + ': ' + fn());
    } catch (e) {
      lines.push('✖ ' + name + ': ' + truncate_(e.message, 160));
    }
  };
  if (getSecret_('ANTHROPIC_API_KEY')) {
    check('Claude API', function () {
      fetchJson_('Claude API', INTERNAL.ANTHROPIC_ENDPOINT, {
        method: 'post',
        contentType: 'application/json',
        headers: { 'x-api-key': getSecret_('ANTHROPIC_API_KEY'), 'anthropic-version': INTERNAL.ANTHROPIC_VERSION },
        payload: JSON.stringify({ model: getSetting_('CLAUDE_MODEL'), max_tokens: 8, messages: [{ role: 'user', content: 'ok' }] }),
        retry: true,
      });
      return '接続OK（モデル ' + getSetting_('CLAUDE_MODEL') + '）';
    });
  }
  if (getSecret_('ACCESS_TOKEN')) {
    check('Threads API', function () {
      var me = getThreadsMe_();
      return '接続OK（@' + me.username + '）';
    });
  }
  var rkMissing = missingSecrets_(RAKUTEN_KEYS);
  if (rkMissing.length === RAKUTEN_KEYS.length) {
    lines.push('－ 楽天API: 未設定（商品あり投稿だけで使います。共感・問いかけ投稿はこのままで使えます）');
  } else if (rkMissing.length) {
    lines.push('✖ 楽天API: 一部が未設定です（' + rkMissing.join(', ') + '）。商品あり投稿を使うなら、すべて入力してください');
  } else {
    check('楽天API（' + getSetting_('PRODUCT_SOURCE') + '）', function () {
      var provider = getProductProvider_(getSetting_('PRODUCT_SOURCE'));
      var r = provider.search({ label: '接続確認', keyword: provider.id === 'books' ? '絵本' : provider.id === 'travel' ? '温泉' : '収納' }, { page: 1, sort: provider.settings.sorts[0] });
      if (r.error && !r.products.length) throw new Error(r.error);
      return '接続OK（' + r.products.length + '件取得）';
    });
  }
  return lines;
}

function menuCheckConnections() {
  menuRun_('接続チェック', function () {
    beginRun_('接続チェック');
    var lines;
    try {
      lines = checkConnections_();
    } finally {
      flushLogs_();
    }
    refreshGuideQuietly_();
    notify_('接続チェックの結果', lines.join('\n'));
  });
}

// ---------------------------------------------------------------------
// 設定生成・テスト・トリガー
// ---------------------------------------------------------------------
function menuGenerate() {
  menuRun_('設定の生成', function () {
    // すでに生成済みのときは、ペルソナ・例文・テーマをすべて作り直す（AIが作った行は入れ替わり、手で足した行は残る）
    var already = !!trimStr_(readGeneratedKv_()['PROFILE_HASH']);
    if (already && !confirm_('設定の生成', 'すでに生成済みです。ペルソナ・例文・テーマをすべて作り直します（Claude APIの料金がかかります）。\nAIが作った既存の行は入れ替わり、手入力の行は残ります。\n続けますか？', false)) return;
    var r = refreshSettings({ fresh: true });
    if (r && r.saved) notify_('設定の生成', '保存しました。「テーマ管理」「例文」「生成設定」シートで内容を確認・編集できます。\n次は「自動投稿設定 → 自動投稿開始」に進んでください（先に「単体投稿実行」で1回投稿して確認することもできます）。');
  });
}

// 旧メニュー「設定を作り直す」の名前（Loader.gs の窓口を残すため）。いまは「④ 設定生成」と同じ
function menuGenerateFresh() { menuGenerate(); }


function menuPost_(title, fn) {
  menuRun_(title, function () {
    if (!confirm_(title, '実際にThreadsへ投稿されます（履歴にも記録されます）。\n実行しますか？', false)) return;
    toast_('投稿しています…');
    notify_(title, formatResultMessage_(fn()));
  });
}

function menuPostEmpathy() { menuPost_('実際に投稿：共感', testPostEmpathy); }
function menuPostQuestion() { menuPost_('実際に投稿：問いかけ', testPostQuestion); }
function menuPostProduct() { menuPost_('実際に投稿：商品あり', testPostOnce); }

function menuRunNow() {
  menuRun_('抽選で1回投稿', function () {
    if (!confirm_('抽選で1回投稿', '定期実行と同じ動き（投稿タイプを抽選して実際に投稿・今日の実施回数に数える）をします。\n実行しますか？', false)) return;
    toast_('投稿しています…');
    var res = runScheduledPost();
    notify_('抽選で1回投稿', res && res.skipped ? '投稿しませんでした（「ログ」シートに理由があります）' : formatResultMessage_(res));
  });
}

function menuSetupTriggers() {
  menuRun_('自動投稿の開始', function () {
    var lines = setupTriggers();
    notify_('自動投稿を開始しました', '毎日 ' + lines.join(' / ') + ' ごろに自動投稿します（Googleの仕様で前後15分ほどずれます）。\n時刻を変えたいときは「設定」シートの「投稿する時刻」を直してから、もう一度このメニューを押してください。\n止めるときは「自動投稿設定 → 自動投稿停止」です。');
  });
}

function menuRemoveTriggers() {
  menuRun_('自動投稿の停止', function () {
    var n = removeTriggers();
    notify_('自動投稿を停止しました', 'トリガーを ' + n + ' 件解除しました。');
  });
}

function menuAppendThemes() {
  menuRun_('テーマの追加生成', function () {
    toast_('テーマを追加生成しています…');
    var r = appendThemes();
    var a = r.added;
    notify_(
      'テーマの追加生成',
      r.appended
        ? '追加しました（共感 ' + a.empathyThemes + '件 / 問いかけ ' + a.questionThemes + '件 / 検索 ' + a.searchQueries + '件）。「テーマ管理」シートで確認できます。'
        : '追加はありませんでした。\n' + r.skipped.join('\n')
    );
  });
}

// ---------------------------------------------------------------------
// Loader.gs の更新確認（Loader.gs は Apps Script のコードそのものなので、ツール自身では書き換えられない）
// ---------------------------------------------------------------------
var LOADER_LATEST_PROP = 'LOADER_LATEST_SEEN';

function versionLess_(a, b) {
  var x = String(a).split('.').map(Number);
  var y = String(b).split('.').map(Number);
  for (var i = 0; i < 3; i++) {
    var d = (x[i] || 0) - (y[i] || 0);
    if (d !== 0) return d < 0;
  }
  return false;
}

// 配布元（GitHub）の Loader.gs の版を確認する。ローダー経由でないとき・取得できないときは null（アップデートは止めない）
function checkLoaderUpdate_() {
  if (typeof loader_baseUrl_ !== 'function' || typeof LOADER_VERSION === 'undefined') return null;
  try {
    var url = loader_baseUrl_().replace(/core\/$/, '') + 'Loader.gs';
    var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return null;
    var m = /var LOADER_VERSION = '([0-9.]+)'/.exec(res.getContentText());
    if (!m) return null;
    PropertiesService.getScriptProperties().setProperty(LOADER_LATEST_PROP, m[1]);
    return { installed: LOADER_VERSION, latest: m[1], url: url, newer: versionLess_(LOADER_VERSION, m[1]) };
  } catch (e) {
    return null;
  }
}

function loaderUpdateSteps_(info) {
  return [
    '▼ Loader.gs に新しい版があります（いま v' + info.installed + ' → 最新 v' + info.latest + '）',
    '　今までの機能はそのまま動きます。新しい機能を使うときに必要になるので、お手すきのときに貼り替えてください（1分です）。',
    '　1) 次のURLを開く（最新の Loader.gs の中身が表示されます）: ' + info.url,
    '　2) 全部を選んでコピー（Ctrl+A → Ctrl+C）',
    '　3) スプレッドシートの「拡張機能 → Apps Script」で Loader.gs を開き、全部を選んで貼り付け → 保存',
    '　※ 貼り替えても、APIキー・シートのデータ・トリガーは消えません。',
  ];
}

// ---------------------------------------------------------------------
// メンテナンス
// ---------------------------------------------------------------------
// 「最新版にアップデート」: ローダー経由のときは、Loader.gs の入口で最新の本体コードを取得してからここに来る。
// ここでは、シートに不足している列・設定行を足す（入力済みのデータは変更しない）。
function menuMigrate() {
  menuRun_('アップデート', function () {
    // バックアップを作るかどうかは「設定」の「アップデートの前に…コピーを作る」に従う（聞かない）
    var r = runMigration({});
    var lines = ['ツールのバージョン: v' + TOOL_VERSION + ' / シート構造 v' + getAppliedSchemaVersion_()].concat(r.report);
    if (typeof loader_lastError_ === 'function' && loader_lastError_()) lines.push('', '⚠ 最新版の取得に失敗したため、保存済みのコードで更新しました: ' + loader_lastError_());
    var lu = checkLoaderUpdate_();
    try { fetchLatestVersions_(true); } catch (e) { /* 表示用の確認なので失敗しても続行 */ }
    if (lu && lu.newer) lines = lines.concat([''], loaderUpdateSteps_(lu));
    else if (lu) lines.push('', '✔ Loader.gs は最新です（v' + lu.installed + '）');
    notify_('アップデート完了', lines.join('\n') + (r.backupUrl ? '\n\nバックアップ: ' + r.backupUrl : '') + '\n\nメニューが変わらないときは、シートを再読み込みしてください。');
  });
}

// メニューからは外した（シートを複製すれば足りるため）。Loader.gs の窓口を残すため、関数だけ残してある
function menuBackup() {
  menuRun_('バックアップ', function () {
    var url = backupSpreadsheet_();
    notify_('バックアップを作成しました', url);
  });
}

function menuRefreshToken() {
  menuRun_('Threadsトークン更新', function () {
    var days = refreshThreadsToken();
    notify_('Threadsトークン更新', '更新しました（有効期間 約' + days + '日）。');
  });
}

// 診断は、各操作（投稿・設定・トリガー設定など）のあとに「現在の状況」シートへ自動で反映される。
// これは「今すぐ確認したい」ときの手動更新。未設定のキーがあれば、設定方法も案内する。
function menuDiagnose() {
  menuRun_('診断', function () {
    beginRun_('診断');
    var lines = diagnoseLines_();
    var r = propertyCheckLines_();
    if (r.missing.length) lines.push('', '▼ 未設定のキーがあります', r.lines.join('\n'), '設定方法: メニュー「初期セットアップ → ② APIキー・トークン設定」（順番に聞かれます）、または Apps Script の「プロジェクトの設定 → スクリプト プロパティ」に追加。値はここには表示されません。');
    refreshStatusSheet_();
    notify_('診断結果（「' + SHEET.status + '」シートにも反映しました）', lines.join('\n'));
  });
}

// 「現在の状況」シートの自動更新（失敗しても本来の処理には影響させない）。「はじめに」が無い＝初期セットアップ前は何もしない
function refreshGuideQuietly_() {
  try {
    if (!getSheet_(SHEET.guide)) return;
    refreshStatusSheet_();
  } catch (e) {
    try { Logger.log('「現在の状況」シートの自動更新に失敗: ' + e.message); } catch (e2) { /* ignore */ }
  }
}

function showVersion() {
  var applied = getAppliedSchemaVersion_();
  var tool = getAppliedToolVersion_();
  var lines = [
    TOOL_NAME,
    'ツールのバージョン（本体コード）: v' + TOOL_VERSION,
    'シート構造のバージョン（コード）: v' + SCHEMA_VERSION,
    'シートに適用済みの構造: v' + applied + ' / 最後にマイグレーションしたツール: ' + (tool ? 'v' + tool : '（未実施）'),
    '',
    '更新履歴:',
  ].concat(CHANGELOG.slice(0, 5).map(function (c) { return '・v' + c.version + '（' + c.date + '）' + c.note; }));
  if (typeof loader_statusLines_ === 'function') {
    lines.push('', '【ローダー】');
    loader_statusLines_().forEach(function (l) { lines.push(l); });
  }
  if (applied < SCHEMA_VERSION || (tool && tool !== TOOL_VERSION)) {
    lines.push('', '⚠ コードとシートのバージョンが異なります。「メンテナンス → 最新版にアップデート」を実行してください。');
  }
  return lines;
}

function menuVersion() {
  menuRun_('バージョン', function () {
    notify_('バージョン', showVersion().join('\n'));
  });
}

// =====================================================================
// 診断・「はじめに」「現在の状況」シート
// =====================================================================
function diagnoseLines_() {
  var lines = [];
  var ok = function (b, text) { lines.push((b ? '✔ ' : '✖ ') + text); };

  var sheetsOk = [SHEET.settings, SHEET.generated, SHEET.themes, SHEET.examples, SHEET.history, SHEET.logs].every(function (n) { return !!getSheet_(n); });
  ok(sheetsOk, 'シートの作成（初期セットアップ）');
  var missing = missingSecrets_();
  ok(!missing.length, 'APIキー・トークン（Claude / Threads）' + (missing.length ? '（未設定: ' + missing.join(', ') + '）' : ''));
  var rkMissing = missingSecrets_(RAKUTEN_KEYS);
  if (!rkMissing.length) lines.push('✔ 楽天API（商品あり投稿）: 設定済み');
  else if (rkMissing.length === RAKUTEN_KEYS.length) lines.push('－ 楽天API（商品あり投稿）: 未設定 → 共感・問いかけ投稿のみ使えます（商品あり投稿は、楽天のキーを設定すると使えます）');
  else lines.push('✖ 楽天API（商品あり投稿）: 一部が未設定です（' + rkMissing.join(', ') + '）→ 商品あり投稿は使えません');
  var kv = sheetsOk ? readGeneratedKv_() : {};
  var hasPersona = !!trimStr_(kv['PERSONA_SUMMARY']);
  ok(hasPersona, '設定の生成（ペルソナ）' + (hasPersona ? '：' + (trimStr_(kv['GENERATED_AT']) || '') : ''));
  if (sheetsOk) {
    var th = loadActiveThemes_();
    var ex = loadExamples_();
    ok(th.search.length > 0 && th.empathy.length > 0 && th.question.length > 0, 'テーマ（検索 ' + th.search.length + ' / 共感 ' + th.empathy.length + ' / 問いかけ ' + th.question.length + '）');
    ok(ex.product.length > 0 && ex.empathy.length > 0 && ex.question.length > 0, '例文（商品 ' + ex.product.length + ' / 共感 ' + ex.empathy.length + ' / 問いかけ ' + ex.question.length + '）');
    if (trimStr_(kv['PROFILE_HASH']) && trimStr_(kv['PROFILE_HASH']) !== hashText_(getProfileText_())) {
      lines.push('⚠ プロフィールが生成後に変更されています → 「初期セットアップ → ④ 設定生成」をやり直してください');
    }
  }
  var triggers = ownTriggers_().filter(function (t) { return t.getHandlerFunction() === 'runScheduledPost'; }).length;
  ok(triggers > 0, '自動投稿のトリガー（' + triggers + '件）' + (triggers ? '' : ' → 「自動投稿設定 → 自動投稿開始」'));
  if (sheetsOk) ok(hasEditTrigger_(), '設定を書き換えたときの「現在の状況」自動更新' + (hasEditTrigger_() ? '' : ' → 「メンテナンス → 最新版にアップデート」を押すと有効になります'));
  if (!triggers) {
    var all = ScriptApp.getProjectTriggers();
    lines.push('・このスクリプトのトリガー総数: ' + all.length + '件' + (all.length ? '（' + all.map(function (t) { return t.getHandlerFunction(); }).join(', ') + '）' : ''));
    lines.push('  ※「自動投稿開始」を押したのと同じGoogleアカウント・同じスプレッドシート（拡張機能→Apps Script）で診断していますか？ トリガーはアカウントごと・スクリプトごとに別管理です。');
  }
  if (sheetsOk) {
    lines.push('・Claudeのモデル: ' + getSetting_('CLAUDE_MODEL') + '（「設定」シートで変更すると、次の投稿から反映されます）');
    lines.push('・今日の自動投稿: ' + countAutoPostsToday_() + '回実施（投稿する時刻: ' + getSetting_('POST_HOURS') + '）');
    lines.push('・投稿の時間帯への合わせ: ' + (timeAwareEnabled_() ? 'ON（いまは「' + currentTimeSlot_() + '」。朝の寝かしつけ・夜の朝支度のような、合わない内容を避けます）' : 'OFF'));
    lines.push('・比率 共感:問いかけ:商品 = ' + getSetting_('WEIGHT_EMPATHY') + ':' + getSetting_('WEIGHT_QUESTION') + ':' + getSetting_('WEIGHT_PRODUCT') + ' / 商品の取得元: ' + getSetting_('PRODUCT_SOURCE') + (productAvailable_() ? '' : '（楽天APIが未設定のため、商品あり投稿は抽選から外れています）'));
  }
  // ローダー（Loader.gs）経由のときの確認: 本体の入口に対応する関数がローダーにあるか／最後の取得エラー
  if (typeof loader_statusLines_ === 'function') {
    var missingStubs = CORE_ENTRIES.filter(function (n) { return typeof globalThis[n] !== 'function'; });
    ok(!missingStubs.length, 'ローダーの入口関数' + (missingStubs.length ? '（Loader.gs に不足: ' + missingStubs.join(', ') + ' → Loader.gs を最新版に貼り替えてください）' : ''));
    var le = loader_lastError_();
    if (le) lines.push('⚠ 本体コードの最新取得に失敗しています（キャッシュで動作中）: ' + le);
  }
  lines.push('・バージョン: ツール v' + TOOL_VERSION + ' / シート構造 v' + getAppliedSchemaVersion_() + '（コード側 v' + SCHEMA_VERSION + '）');
  flushLogs_();
  return lines;
}

// 文章だけのシート（「はじめに」「現在の状況」共通）を書く。「■」で始まる行は見出しとして強調する
function writeTextSheet_(name, rows, opts) {
  opts = opts || {};
  var sheet = ensureSheet_(name);
  sheet.clear();
  sheet.getRange(1, 1, rows.length, 1).setNumberFormat('@').setValues(rows);
  sheet.setColumnWidth(1, opts.width || 900);
  sheet.getRange(1, 1).setFontSize(16).setFontWeight('bold');
  sheet.getRange(2, 1).setFontColor('#666666');
  rows.forEach(function (row, i) {
    var cell = sheet.getRange(i + 1, 1);
    if (/^■/.test(row[0])) cell.setFontWeight('bold').setBackground('#e8f0fe');
    else if (opts.colorize && /^✖/.test(row[0])) cell.setFontColor('#c5221f');
    else if (opts.colorize && /^⚠/.test(row[0])) cell.setFontColor('#e37400');
    else if (opts.colorize && /^✔/.test(row[0])) cell.setFontColor('#188038');
  });
  sheet.getRange(1, 1, rows.length, 1).setWrap(true).setVerticalAlignment('top');
  sheet.setHiddenGridlines(true);
  return sheet;
}

// シートの並びを整える: 「はじめに」を先頭、「現在の状況」を2番目。いまの表示中シートは変えない
function arrangeSheets_() {
  try {
    var ss = getSpreadsheet_();
    var active = ss.getActiveSheet();
    [[SHEET.guide, 1], [SHEET.status, 2]].forEach(function (pair) {
      var sh = ss.getSheetByName(pair[0]);
      if (!sh || sh.getIndex() === pair[1]) return;
      ss.setActiveSheet(sh);
      ss.moveActiveSheet(pair[1]);
    });
    // 「更新履歴」は「ログ」の直後
    var logs = ss.getSheetByName(SHEET.logs);
    var ch = ss.getSheetByName(SHEET.changes);
    if (logs && ch && ch.getIndex() !== logs.getIndex() + 1) {
      ss.setActiveSheet(ch);
      ss.moveActiveSheet(ch.getIndex() < logs.getIndex() ? logs.getIndex() : logs.getIndex() + 1);
    }
    if (active) ss.setActiveSheet(active);
  } catch (e) {
    try { Logger.log('シートの並べ替えに失敗: ' + e.message); } catch (e2) { /* ignore */ }
  }
}

// 「はじめに」「現在の状況」の両方を作り直す（初期セットアップ・アップデート・設定生成のあと）
function refreshGuideSheet_() {
  writeGuideSheet_();
  refreshStatusSheet_();
  arrangeSheets_();
}

// 「はじめに」シート: 手順と使い方の説明（変わらない文章）。ドキュメント用なので毎回上書きする
function writeGuideSheet_() {
  var rows = [
    [TOOL_NAME],
    ['バージョン v' + TOOL_VERSION + ' ／ 今の状態（✔／✖）は「' + SHEET.status + '」シートで確認できます'],
    [''],
    ['■ セットアップ手順（上のメニュー「自動投稿ツール」から、上から順番に）'],
    ['初期セットアップ → ① シート生成'],
    ['　→「設定」シートの「プロフィール文」「補足設定」を、ご自身のアカウントの内容に書き換える（ジャンル別の例は、配布の「プロフィール例」ファイルにあります）'],
    ['初期セットアップ → ② APIキー・トークン設定（Claude / Threads は必須。楽天は商品あり投稿を使うときだけ。使わないなら空欄でOK）'],
    ['初期セットアップ → ③ 接続チェック（すべて ✔ になればOK）'],
    ['初期セットアップ → ④ 設定生成（プロフィールから、ペルソナ・テーマ・例文をAIが作ります）'],
    ['　→「テーマ管理」「例文」シートに入ります。内容は下の説明を読んで、必要なら編集してください'],
    ['自動投稿設定 → 自動投稿開始'],
    ['　→ 先に動作を確かめたいときは「単体投稿実行」で1回投稿できます（実際に投稿されます）'],
    [''],
    ['■ 日常の使い方'],
    ['・投稿の頻度・時刻・比率・口調などは「設定」シートで変更（時刻を変えたら「自動投稿設定 → 自動投稿開始」を押し直す）'],
    ['・投稿の記録は「投稿履歴」、動作の記録・エラーは「ログ」シート、アップデートで何が変わったかは「更新履歴」シート'],
    ['・投稿を止めたいときはメニュー「自動投稿設定 → 自動投稿停止」、再開は「自動投稿開始」'],
    ['・履歴の行を無かったことにしたいときは、「ステータス」を「取消」に書き換える（重複防止の対象から外れます）'],
    ['・今の状態（トリガー・今日の投稿回数・次のオチの出やすさ）は「' + SHEET.status + '」シート。投稿や設定の操作のあとに自動で更新されます'],
    [''],
    ['■「テーマ管理」シートの使い方（何を投稿するかの「話題のストック」）'],
    ['・種別「共感」「問いかけ」: 共感つぶやき・問いかけ投稿の話題。投稿のたびに1つ選ばれ、AIがその話題で文章を作ります'],
    ['・種別「商品検索」: 商品あり投稿で、商品（楽天ブックス・楽天市場・楽天トラベルのいずれか）を探すときの検索キーワードです（「キーワード」「ジャンルID」列）'],
    ['・「有効」のチェックを外したテーマは使われません。自分で行を足してもOK（種別とテーマを書く）。手で足した行は、④ 設定生成をやり直しても残ります'],
    ['・「使用回数」「最終使用」「直近で使用済み」は自動で更新されます（触らなくてOK）。直近で使ったテーマは、同じ話題が続かないように避けられます'],
    ['・テーマが足りなくなったら、メニュー「メンテナンス → テーマ追加生成」（Claude APIの料金がかかります）'],
    ['・「時間帯」列（任意）: そのテーマを使う時間帯（朝・昼・夕方・夜・深夜。「朝・昼」のように複数も可）。初期値の「自動判定」は、「寝かしつけ」「朝の支度」など時間帯が決まった言葉を含むテーマだけをその時間帯に使い、言葉が無いテーマはいつでも使います。「指定なし」にすると、いつでも使います'],
    ['・投稿するときは、いまの時間帯（朝5〜10時／昼11〜15時／夕方16〜18時／夜19〜23時／深夜0〜4時）に合う内容になるよう、AIにも伝えます。朝に寝かしつけ、夜に朝の支度のような場面は書き直させます。不要なら「設定」シートの「投稿の時間帯に合わせる」を外してください'],
    [''],
    ['■「例文」シートの使い方（AIに見せる「お手本」）'],
    ['・投稿を作るとき、AIに「この例の温度感・改行のリズム・長さを真似して書いて」と見せるのが例文です。文面そのものや題材はコピーされません'],
    ['・効果: 例文を変えると、口調・長さ・雰囲気が変わります。自分の過去のお気に入り投稿を入れると、自分らしい文章に近づきます'],
    ['・「商品」「共感」「問いかけ」の3種類を、色分けしてまとめて並べています。種別ごとに、上から5件までがAIに渡されます'],
    ['　→ 各種別に5行ずつ用意してあります。初期生成では、そのうち上の2行にAIが例文を入れ、残りの3行は空き枠です。空き枠にお気に入りの投稿などを入れると使われます（本文を書けば使われます）'],
    ['　→ 使いたくない例は、本文を消すか行ごと削除してください'],
    ['・種別ごとに最低1件の例文が必要です（無いと投稿できません）。AIが作った例文は、「④ 設定生成」をやり直すと入れ替わります（自分で書いた行は残ります）'],
    ['・列の意味: 「シーン」＝その例がどんな場面かのメモ ／「本文」＝親投稿（つぶやき）の文章 ／「パターン（特徴）」＝その例の意図・型 ／「子投稿」＝商品あり投稿でコメント欄に付く、リンクへの一言'],
    ['・「パターン（特徴）」は、AIに「この例はどんな型か」を伝える一言です（例：「悩み → 前向きな着地」「A派？B派？の2択の質問」）'],
    ['　→ AIは、投稿のテーマに合う型の例文を選んで、その流れに似せて書きます。例ごとに違う型にしておくと、投稿の書き分けができます'],
    ['　→ ④ 設定生成のとき、AIが各例文のパターン（特徴）も作ります。自分で足した例文は、空欄でも使われます（書くと型として選ばれやすくなります）'],
    ['・例文は「お手本」です。AIは、お手本の温度感・改行・長さ・書き方を真似して投稿を作ります（内容の正しさまでは保証されないので、投稿は確認してください）'],
    ['・商品あり投稿では、お手本の書き方がそのまま反映されます'],
    ['　　検討の書き方：「これから探してる」「候補にしてる」「よさそう」と、まだ使っていない言い方（初期設定はこちらだけ）'],
    ['　　体験の書き方：「買ってよかった」「使ってる」「読んでる」と、使った体験としての言い方'],
    ['　　→ 例文に体験の書き方が1つも無い間は、AIは体験談を書かず、「使った・試した」という断定は自動チェックで書き直しになります'],
    ['　　→ 実際に使っている商品だけを紹介する運用のときは、商品あり投稿の例文に体験の書き方のものを足してください。足すと、体験談も書くようになります（切り替えの設定はありません）'],
    [''],
    ['■ 締め方（オチ）の多様化について'],
    ['・共感・商品あり投稿が、毎回「まあいっか」で終わらないように、オチの型（6種類）を直近の投稿と重ならないよう自動で選んで、AIに指定します'],
    ['・次の投稿でどの型が選ばれやすいかは「' + SHEET.status + '」シートで見られます'],
    [''],
    ['■ 困ったときは'],
    ['・足りない設定や警告は「' + SHEET.status + '」シートに出ます（投稿や設定の操作のあとに自動で更新されます）'],
    ['・エラーの詳しい内容は「ログ」シートに残ります'],
  ];
  var links = supportLinks_();
  var linkRows = {};
  if (links.length) {
    rows.push(['']);
    rows.push(['■ 質問・ご要望']);
    links.forEach(function (l) { rows.push([l.text]); linkRows[rows.length - 1] = l; });
    rows.push(['・フォームには、APIキー・トークン・パスワードは書かないでください']);
    rows.push(['・いただいたご要望は、対応したときに「' + SHEET.changes + '」シートでお知らせします']);
  }
  var sheet = writeTextSheet_(SHEET.guide, rows);
  Object.keys(linkRows).forEach(function (i) {
    var cell = sheet.getRange(Number(i) + 1, 1);
    var l = linkRows[i];
    try {
      cell.setNumberFormat('General');
      cell.setFormula('=HYPERLINK("' + l.url.replace(/"/g, '""') + '","' + l.text.replace(/"/g, '""') + '")');
      cell.setFontColor('#1155cc');
    } catch (e) { cell.setValue(l.text + '：' + l.url); }
  });
}

// 「はじめに」に出す、質問・ご要望の窓口リンク（URLが未設定なら空）
function supportLinks_() {
  var out = [];
  var form = String(INTERNAL.SUPPORT_FORM_URL || '');
  if (/^https:\/\//.test(form)) {
    var entry = String(INTERNAL.SUPPORT_FORM_VERSION_ENTRY || '');
    var url = form;
    if (/^entry\.[0-9]+$/.test(entry)) url += (form.indexOf('?') >= 0 ? '&' : '?') + 'usp=pp_url&' + entry + '=' + encodeURIComponent('v' + TOOL_VERSION);
    out.push({ text: '▶ 質問・不具合・ご要望のフォームを開く', url: url });
  }
  var faq = String(INTERNAL.SUPPORT_FAQ_URL || '');
  if (/^https:\/\//.test(faq)) out.push({ text: '▶ よくある質問（FAQ）を見る', url: faq });
  return out;
}

// 「現在の状況」シート: 今の状態（診断）と、次の投稿のオチの出やすさ。操作のあとに自動で書き換わる
// ---------------------------------------------------------------------
// 「現在の状況」の「おすすめの操作」: 最新版かどうか／テーマ追加生成が必要か
// ---------------------------------------------------------------------
var LATEST_CACHE_PROP = 'LATEST_VERSION_SEEN';
var LATEST_TTL_MS = 60 * 60 * 1000;

// 配布元（GitHub）の最新バージョンを調べる（1時間キャッシュ。force=true で必ず取得）。戻り値: { core, loader, stale } または null
function fetchLatestVersions_(force) {
  if (typeof loader_baseUrl_ !== 'function') return null;
  var props = PropertiesService.getScriptProperties();
  var cached = null;
  try { cached = JSON.parse(props.getProperty(LATEST_CACHE_PROP) || 'null'); } catch (e) { cached = null; }
  if (!force && cached && cached.at && Date.now() - cached.at < LATEST_TTL_MS) return { core: cached.core, loader: cached.loader, stale: false };
  try {
    var base = loader_baseUrl_();
    var res = UrlFetchApp.fetch(base + 'manifest.json', { muteHttpExceptions: true, followRedirects: true, headers: { 'Cache-Control': 'no-cache' } });
    if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode());
    var core = String(JSON.parse(res.getContentText()).coreVersion || '');
    if (!/^[0-9.]+$/.test(core)) throw new Error('manifest の版が読めません');
    var loader = '';
    try {
      var lr = UrlFetchApp.fetch(base.replace(/core\/$/, '') + 'Loader.gs', { muteHttpExceptions: true, followRedirects: true });
      var m = lr.getResponseCode() === 200 ? /var LOADER_VERSION = '([0-9.]+)'/.exec(lr.getContentText()) : null;
      if (m) { loader = m[1]; props.setProperty(LOADER_LATEST_PROP, m[1]); }
    } catch (e2) { /* Loader の版が取れなくても、本体の判定は続ける */ }
    props.setProperty(LATEST_CACHE_PROP, JSON.stringify({ core: core, loader: loader, at: Date.now() }));
    return { core: core, loader: loader, stale: false };
  } catch (e) {
    return cached ? { core: cached.core, loader: cached.loader, stale: true } : null;
  }
}

// 最新版かどうかの表示（✔ 最新版です／⚠ 新しい版があります）
function updateAdviceLines_() {
  var lines = [];
  var latest = null;
  try { latest = fetchLatestVersions_(false); } catch (e) { latest = null; }
  var viaLoader = typeof loader_baseUrl_ === 'function';
  var sheetsOk = !!getSheet_(SHEET.settings);
  var sheetOld = sheetsOk && !isSchemaCurrent_();
  var how = '「メンテナンス → 最新版にアップデート」を押してください';
  var needUpdate = false;
  if (latest && versionLess_(TOOL_VERSION, latest.core)) {
    lines.push('⚠ 新しい版があります（いま v' + TOOL_VERSION + ' → 最新 v' + latest.core + '）→ ' + how);
    needUpdate = true;
  } else if (sheetOld) {
    lines.push('⚠ シートの更新がまだ適用されていません → ' + how);
    needUpdate = true;
  }
  if (!needUpdate) {
    if (latest) lines.push('✔ 最新版です（ツール v' + TOOL_VERSION + '）' + (latest.stale ? '　※最新情報の取得に失敗したため、前回確認時の情報で判定しています' : ''));
    else if (viaLoader) lines.push('・最新版かどうかを確認できませんでした（通信できないか、取得先の設定を確認してください）。いまのツールは v' + TOOL_VERSION);
    else lines.push('✔ ツール v' + TOOL_VERSION + '（シートも最新です）');
  }
  if (latest && latest.loader && typeof LOADER_VERSION !== 'undefined' && versionLess_(LOADER_VERSION, latest.loader)) {
    lines.push('⚠ Loader.gs に新しい版（v' + latest.loader + '）があります（いま v' + LOADER_VERSION + '）。' + how + 'と、貼り替えの手順が表示されます。今までの機能はそのまま動きます');
  }
  return lines;
}

// テーマ追加生成が必要かの判定。「自動で追加する」がオンのときに実際に追加される条件（evaluateAppend_ の auto）と同じ基準で判定する
//   直近 RECENT_THEME_WINDOW 回の投稿で使っていない有効テーマが、閾値（UNUSED_THEMES_THRESHOLD）以下になった種類が対象
//   戻り値: { headline, details:[行], autoLines:[行], needed:bool }
function themeAdvice_() {
  var out = { headline: '', details: [], autoLines: [], needed: false };
  if (!getSheet_(SHEET.themes)) return out;
  var auto = !!getSetting_('AUTO_APPEND_ENABLED');
  var allRows = loadThemeRows_();
  var active = loadActiveThemes_();
  var lists = { empathyThemes: active.empathy, questionThemes: active.question, searchQueries: active.search };
  var totals = {
    empathyThemes: allRows.filter(function (r) { return r.kind === 'empathy'; }).length,
    questionThemes: allRows.filter(function (r) { return r.kind === 'question'; }).length,
    searchQueries: allRows.filter(function (r) { return r.kind === 'search'; }).length,
  };
  var kv = readGeneratedKv_();
  var genSource = trimStr_(kv['PRODUCT_SOURCE_AT_GENERATION']) || 'ichiba';
  var history = loadHistoryRecords_({ lastN: 1000 });
  var ev = evaluateAppend_({ mode: 'auto', lists: lists, totals: totals, history: history, productSourceMismatch: genSource !== getSetting_('PRODUCT_SOURCE') });
  var window = getSetting_('RECENT_THEME_WINDOW');
  var threshold = INTERNAL.UNUSED_THEMES_THRESHOLD;
  var targetKeys = {};
  ev.targets.forEach(function (t) { targetKeys[t.key] = true; });
  var skipOf = {};
  ev.skips.forEach(function (sk) { skipOf[sk.key] = sk.reason; });
  appendKinds_().forEach(function (k) {
    var cu = countUnused_(lists[k.key], history, k.historyKind, window);
    var base = k.label + '：直近' + window + '回で未使用 ' + cu.unused + '件 / 有効 ' + cu.total + '件';
    if (targetKeys[k.key]) out.details.push('⚠ ' + base + '（' + threshold + '件以下 → 追加をおすすめ）');
    else if (/閾値/.test(skipOf[k.key] || '')) out.details.push('✔ ' + base);
    else out.details.push('・' + k.label + '：' + (skipOf[k.key] || '追加は不要です'));
  });
  out.details.push('・目安: 直近' + window + '回の投稿で使っていないテーマが' + threshold + '件以下になった種類を、追加の対象にします（「設定」シートの「自動追加のトリガー」で変えられます）');
  var names = ev.targets.map(function (t) { return t.label; });
  out.needed = names.length > 0;
  var profileChanged = !!trimStr_(kv['PROFILE_HASH']) && trimStr_(kv['PROFILE_HASH']) !== hashText_(getProfileText_());
  var noPersona = !trimStr_(kv['PERSONA_SUMMARY']);
  if (out.needed) {
    out.headline = auto && !profileChanged && !noPersona
      ? '⚠ テーマの追加が必要です（' + names.join('・') + 'が残り少なめ）→ 自動追加がオンなので、次の自動投稿のあとにAIが追加します'
      : auto && profileChanged
        ? '⚠ テーマの追加が必要です（' + names.join('・') + 'が残り少なめ）→ プロフィールが変更されているため自動追加は止まっています。「初期セットアップ → ④ 設定生成」をやり直してください'
        : '⚠ テーマ追加生成をおすすめします（' + names.join('・') + 'が残り少なめ）→「メンテナンス → テーマ追加生成」を押してください';
  } else {
    out.headline = '✔ テーマ追加生成は、今は不要です（直近で使っていないテーマが十分あります）';
  }
  out.autoLines.push(auto
    ? '・テーマの自動追加: ON（上の条件になると、自動投稿のあとにAIが自動で追加します。Claude APIの料金がかかります）'
    : '・テーマの自動追加: OFF（⚠が出たら、メニューから手動で追加します。自動にしたいときは「設定」シートの「テーマを自動で追加する」を TRUE に）');
  return out;
}

function refreshStatusSheet_() {
  var rows = [
    ['現在の状況'],
    ['最終更新: ' + formatDate_(new Date(), 'yyyy-MM-dd HH:mm') + ' ／ 投稿・設定・トリガー設定などの操作のあとに自動で更新されます（手で書き換えても消えます）'],
    [''],
    ['■ 現在の状態'],
  ];
  var advice = [];
  var themeInfo = { headline: '', details: [], autoLines: [] };
  try { advice = updateAdviceLines_(); } catch (e) { advice = ['（バージョン確認に失敗しました: ' + e.message + '）']; }
  try { themeInfo = themeAdvice_(); } catch (e) { themeInfo = { headline: '（テーマ残数の確認に失敗しました: ' + e.message + '）', details: [], autoLines: [] }; }
  var status = [];
  try {
    status = diagnoseLines_();
  } catch (e) {
    status = ['（診断に失敗しました: ' + e.message + '）'];
  }
  // 「おすすめの操作」は、いま押すべきものがあるかを先頭で一目でわかるように
  rows.splice(3, 1, ['■ おすすめの操作（最新版か・テーマ追加が必要か）']);
  advice.forEach(function (l) { rows.push([l]); });
  if (themeInfo.headline) rows.push([themeInfo.headline]);
  (themeInfo.autoLines || []).forEach(function (l) { rows.push([l]); });
  rows.push(['']);
  rows.push(['■ 現在の状態']);
  status.forEach(function (l) { rows.push([l]); });
  if (themeInfo.details.length) {
    rows.push(['']);
    rows.push(['■ テーマの残り（未使用＝直近の投稿で使っていないテーマ）']);
    themeInfo.details.forEach(function (l) { rows.push([l]); });
  }
  rows.push(['']);
  rows.push(['■ 次の投稿のオチの出やすさ（共感・商品あり投稿で、この確率で締め方を選びます）']);
  var ending = [];
  try {
    ending = previewNextEndingLines_();
  } catch (e) {
    ending = ['（取得できませんでした: ' + e.message + '）'];
  }
  ending.forEach(function (l) { rows.push([l]); });
  return writeTextSheet_(SHEET.status, rows, { colorize: true });
}
