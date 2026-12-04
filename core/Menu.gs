/**
 * Menu.gs
 * スプレッドシートのカスタムメニュー「自動投稿ツール」と、非エンジニア向けの補助機能
 * （APIキー入力・接続チェック・診断・「はじめに」シートの更新・バージョン表示）。
 * 実際の処理は Main.gs / Generator.gs / Poster.gs などにあり、ここは「ボタンの裏側」だけ。
 */

function onOpen() {
  var ui = SpreadsheetApp.getUi();
  ui.createMenu('自動投稿ツール')
    .addItem('① 初期セットアップ（シート作成）', 'menuSetup')
    .addItem('② APIキー・トークンを設定', 'menuSetSecrets')
    .addItem('③ 接続チェック', 'menuCheckConnections')
    .addItem('④ 設定を生成（プロフィールから）', 'menuGenerate')
    .addItem('⑤ 自動投稿を開始（トリガー設定）', 'menuSetupTriggers')
    .addSeparator()
    .addSubMenu(
      ui.createMenu('テスト（実際に投稿します）')
        .addItem('共感を1回投稿', 'menuPostEmpathy')
        .addItem('問いかけを1回投稿', 'menuPostQuestion')
        .addItem('商品ありを1回投稿', 'menuPostProduct')
        .addItem('抽選で1回投稿（定期実行と同じ）', 'menuRunNow')
    )
    .addSubMenu(
      ui.createMenu('テーマ')
        .addItem('テーマを追加生成', 'menuAppendThemes')
        .addItem('テーマの使用状況を更新', 'menuUpdateUsage')
        .addSeparator()
        .addItem('次回オチ案プレビュー', 'menuPreviewEnding')
        .addItem('過去投稿のオチ型を推定して埋める', 'menuFillEndings')
        .addItem('設定を作り直す（ペルソナ・例文も再生成）', 'menuGenerateFresh')
    )
    .addSubMenu(
      ui.createMenu('メンテナンス')
        .addItem('最新版にアップデート（ツールの更新＋シートの更新）', 'menuMigrate')
        .addItem('診断を手動で更新（「はじめに」シート）', 'menuDiagnose')
        .addSeparator()
        .addItem('スプレッドシートのバックアップを作成', 'menuBackup')
        .addItem('Threadsトークンを今すぐ更新', 'menuRefreshToken')
        .addItem('自動投稿を停止（トリガー解除）', 'menuRemoveTriggers')
    )
    .addSeparator()
    .addItem('バージョン情報表示', 'menuVersion')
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
    notify_('初期セットアップ完了', report.join('\n') + '\n\n次は「② APIキー・トークンを設定」に進んでください。\n※「設定」シートの「プロフィール文」「補足設定」を、ご自身のアカウントの内容に書き換えてください。');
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
        d.label + '\n（' + d.hint + '）\n\n' + (current ? '✔ 設定済みです。変更しない場合は空欄のまま「OK」を押してください。' : '✖ 未設定です。') + '\n※「キャンセル」で中断します。',
        ui.ButtonSet.OK_CANCEL
      );
      if (res.getSelectedButton() !== ui.Button.OK) break;
      var v = res.getResponseText().trim();
      if (!v) continue;
      props.setProperty(d.key, v);
      changed++;
    }
    notify_('APIキー・トークンの設定', changed + ' 件を保存しました（スクリプトプロパティに保存され、シートには残りません）。\n次は「③ 接続チェック」で確認してください。');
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
  if (!missingSecrets_(['RAKUTEN_APP_ID', 'RAKUTEN_ACCESS_KEY', 'RAKUTEN_AFFILIATE_ID', 'RAKUTEN_REFERER']).length) {
    check('楽天API（' + getSetting_('PRODUCT_SOURCE') + '）', function () {
      var provider = getProductProvider_(getSetting_('PRODUCT_SOURCE'));
      var r = provider.search({ label: '接続確認', keyword: provider.id === 'books' ? '絵本' : '収納' }, { page: 1, sort: provider.settings.sorts[0] });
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
    var r = refreshSettings({});
    if (r && r.saved) notify_('設定の生成', '保存しました。「テーマ管理」「例文」「生成設定」シートで内容を確認・編集できます。\n次は「⑤ 自動投稿を開始」に進んでください（先に「テスト」で1回投稿して確認することもできます）。');
  });
}

function menuGenerateFresh() {
  menuRun_('設定の作り直し', function () {
    if (!confirm_('設定を作り直す', 'ペルソナ・例文・テーマをすべて作り直します（Claude APIの料金がかかります）。\nAIが作った既存の行は入れ替わり、手入力の行は残ります。\n続けますか？', false)) return;
    var r = refreshSettings({ fresh: true });
    if (r && r.saved) notify_('設定の作り直し', '保存しました。');
  });
}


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
    if (!confirm_('抽選で1回投稿', '定期実行と同じ動き（投稿タイプを抽選して実際に投稿・1日の上限に数える）をします。\n実行しますか？', false)) return;
    toast_('投稿しています…');
    var res = runScheduledPost();
    notify_('抽選で1回投稿', res && res.skipped ? '投稿しませんでした（「ログ」シートに理由があります）' : formatResultMessage_(res));
  });
}

function menuSetupTriggers() {
  menuRun_('自動投稿の開始', function () {
    var lines = setupTriggers();
    notify_('自動投稿を開始しました', '毎日 ' + lines.join(' / ') + ' ごろに自動投稿します（Googleの仕様で前後15分ほどずれます）。\n時刻を変えたいときは「設定」シートの「投稿する時刻」を直してから、もう一度このメニューを押してください。\n止めるときは「メンテナンス → 自動投稿を停止」です。');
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

function menuUpdateUsage() {
  menuRun_('テーマ使用状況の更新', function () {
    updateThemeUsage();
    notify_('テーマ使用状況の更新', '「テーマ管理」シートの使用回数・最終使用・直近で使用済みを更新しました。');
  });
}

// ---------------------------------------------------------------------
// メンテナンス
// ---------------------------------------------------------------------
// 「最新版にアップデート」: ローダー経由のときは、Loader.gs の入口で最新の本体コードを取得してからここに来る。
// ここでは、シートに不足している列・設定行を足す（入力済みのデータは変更しない）。
function menuMigrate() {
  menuRun_('アップデート', function () {
    var backup = confirm_('最新版にアップデート', 'ツールを最新版にして、シートに足りない列・設定行を追加します（入力済みのデータは変更しません）。\n\n念のため、先にスプレッドシートのバックアップ（コピー）を作成しますか？', true);
    var r = runMigration({ backup: backup });
    var lines = ['ツールのバージョン: v' + TOOL_VERSION + ' / シート構造 v' + getAppliedSchemaVersion_()].concat(r.report);
    if (typeof loader_lastError_ === 'function' && loader_lastError_()) lines.push('', '⚠ 最新版の取得に失敗したため、保存済みのコードで更新しました: ' + loader_lastError_());
    notify_('アップデート完了', lines.join('\n') + (r.backupUrl ? '\n\nバックアップ: ' + r.backupUrl : '') + '\n\nメニューが変わらないときは、シートを再読み込みしてください。');
  });
}

function menuPreviewEnding() {
  menuRun_('次回オチ案プレビュー', function () {
    notify_('次回オチ案プレビュー', previewNextEnding().join('\n'));
  });
}

function menuFillEndings() {
  menuRun_('過去投稿のオチ型を推定', function () {
    var dry = fillEndingTypes({ dryRun: true });
    if (!dry.filled) {
      notify_('過去投稿のオチ型を推定', '記入できる行はありません（推定できず空欄のまま ' + dry.unknown + '件 / 対象外・記入済み ' + dry.skipped + '件）。');
      return;
    }
    if (!confirm_('過去投稿のオチ型を推定', '「オチの型」が空欄の過去の共感・商品あり ' + dry.filled + '件に、本文の末尾から推定した型を書き込みます。\n（本文などの既存の内容は変更しません。「オチ型の由来」は「推定」になります。推定できない ' + dry.unknown + '件は空欄のままです）\n\n実行しますか？', true)) return;
    var r = fillEndingTypes({});
    notify_('過去投稿のオチ型を推定', r.filled + '件に記入しました。');
  });
}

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

// 診断は、各操作（投稿・設定・トリガー設定など）のあとに「はじめに」シートへ自動で反映される。
// これは「今すぐ確認したい」ときの手動更新。未設定のキーがあれば、設定方法も案内する。
function menuDiagnose() {
  menuRun_('診断', function () {
    beginRun_('診断');
    var lines = diagnoseLines_();
    var r = propertyCheckLines_();
    if (r.missing.length) lines.push('', '▼ 未設定のキーがあります', r.lines.join('\n'), '設定方法: メニュー「② APIキー・トークンを設定」（順番に聞かれます）、または Apps Script の「プロジェクトの設定 → スクリプト プロパティ」に追加。値はここには表示されません。');
    refreshGuideSheet_();
    notify_('診断結果（「' + SHEET.guide + '」シートにも反映しました）', lines.join('\n'));
  });
}

// 「はじめに」シートの自動更新（失敗しても本来の処理には影響させない）。シートが無い＝初期セットアップ前は何もしない
function refreshGuideQuietly_() {
  try {
    if (!getSheet_(SHEET.guide)) return;
    refreshGuideSheet_();
  } catch (e) {
    try { Logger.log('「はじめに」シートの自動更新に失敗: ' + e.message); } catch (e2) { /* ignore */ }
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
// 診断・「はじめに」シート
// =====================================================================
function diagnoseLines_() {
  var lines = [];
  var ok = function (b, text) { lines.push((b ? '✔ ' : '✖ ') + text); };

  var sheetsOk = [SHEET.settings, SHEET.generated, SHEET.themes, SHEET.examples, SHEET.history, SHEET.logs].every(function (n) { return !!getSheet_(n); });
  ok(sheetsOk, 'シートの作成（初期セットアップ）');
  var missing = missingSecrets_();
  ok(!missing.length, 'APIキー・トークン' + (missing.length ? '（未設定: ' + missing.join(', ') + '）' : ''));
  var kv = sheetsOk ? readGeneratedKv_() : {};
  var hasPersona = !!trimStr_(kv['PERSONA_SUMMARY']);
  ok(hasPersona, '設定の生成（ペルソナ）' + (hasPersona ? '：' + (trimStr_(kv['GENERATED_AT']) || '') : ''));
  if (sheetsOk) {
    var th = loadActiveThemes_();
    var ex = loadExamples_();
    ok(th.search.length > 0 && th.empathy.length > 0 && th.question.length > 0, 'テーマ（検索 ' + th.search.length + ' / 共感 ' + th.empathy.length + ' / 問いかけ ' + th.question.length + '）');
    ok(ex.product.length > 0 && ex.empathy.length > 0 && ex.question.length > 0, '例文（商品 ' + ex.product.length + ' / 共感 ' + ex.empathy.length + ' / 問いかけ ' + ex.question.length + '）');
    if (trimStr_(kv['PROFILE_HASH']) && trimStr_(kv['PROFILE_HASH']) !== hashText_(getProfileText_())) {
      lines.push('⚠ プロフィールが生成後に変更されています → 「④ 設定を生成」をやり直してください');
    }
  }
  var triggers = ownTriggers_().filter(function (t) { return t.getHandlerFunction() === 'runScheduledPost'; }).length;
  ok(triggers > 0, '自動投稿のトリガー（' + triggers + '件）' + (triggers ? '' : ' → 「⑤ 自動投稿を開始」'));
  if (!triggers) {
    var all = ScriptApp.getProjectTriggers();
    lines.push('・このスクリプトのトリガー総数: ' + all.length + '件' + (all.length ? '（' + all.map(function (t) { return t.getHandlerFunction(); }).join(', ') + '）' : ''));
    lines.push('  ※「⑤」を押したのと同じGoogleアカウント・同じスプレッドシート（拡張機能→Apps Script）で診断していますか？ トリガーはアカウントごと・スクリプトごとに別管理です。');
  }
  if (sheetsOk) {
    lines.push('・自動投稿: ' + (getSetting_('POST_ENABLED') ? 'オン' : 'オフ') + ' / 今日の実施 ' + countAutoPostsToday_() + '回（上限 ' + getSetting_('DAILY_POST_LIMIT') + '回）');
    lines.push('・比率 共感:問いかけ:商品 = ' + getSetting_('WEIGHT_EMPATHY') + ':' + getSetting_('WEIGHT_QUESTION') + ':' + getSetting_('WEIGHT_PRODUCT') + ' / 商品の取得元: ' + getSetting_('PRODUCT_SOURCE'));
  }
  // ローダー（Loader.gs）経由のときの確認: 本体の入口に対応する関数がローダーにあるか／最後の取得エラー
  if (typeof loader_statusLines_ === 'function') {
    var missingStubs = CORE_ENTRIES.filter(function (n) { return typeof globalThis[n] !== 'function'; });
    ok(!missingStubs.length, 'ローダーの入口関数' + (missingStubs.length ? '（Loader.gs に不足: ' + missingStubs.join(', ') + ' → Loader.gs を最新版に貼り替えてください）' : ''));
    var le = loader_lastError_();
    if (le) lines.push('⚠ 本体コードの最新取得に失敗しています（キャッシュで動作中）: ' + le);
  }
  lines.push('・バージョン: ツール v' + TOOL_VERSION + ' / シート構造 v' + getAppliedSchemaVersion_() + '（コード側 v' + SCHEMA_VERSION + '）');
  if (!isSchemaCurrent_() && sheetsOk) lines.push('⚠ シートがコードより古い可能性があります → 「メンテナンス → 最新版にアップデート」');
  flushLogs_();
  return lines;
}

// 「はじめに」シート: 手順＋現在の状態。ドキュメント用なので毎回上書きする
function refreshGuideSheet_() {
  var sheet = ensureSheet_(SHEET.guide);
  sheet.clear();
  var rows = [
    [TOOL_NAME],
    ['バージョン v' + TOOL_VERSION + '（シート構造 v' + SCHEMA_VERSION + '）／ このシートは、投稿や設定などの操作のあとに自動で更新されます（手で書き換えても消えます。今すぐ更新するなら メンテナンス → 診断を手動で更新）'],
    [''],
    ['■ セットアップ手順（上のメニュー「自動投稿ツール」から順番に）'],
    ['① 初期セットアップ（シート作成）'],
    ['　→「設定」シートの「プロフィール文」「補足設定」を、ご自身のアカウントの内容に書き換える（例は「プロフィール例」シート）'],
    ['② APIキー・トークンを設定（Claude / Threads / 楽天）'],
    ['③ 接続チェック（すべて ✔ になればOK）'],
    ['④ 設定を生成（プロフィールから、ペルソナ・テーマ・例文をAIが作ります）'],
    ['　→「テーマ管理」「例文」シートで、内容を確認・編集できます'],
    ['⑤ 自動投稿を開始（トリガー設定）'],
    ['　→ 先に動作を確かめたいときは「テスト」で1回投稿できます（実際に投稿されます）'],
    [''],
    ['■ 日常の使い方'],
    ['・投稿の頻度・時刻・比率・口調などは「設定」シートで変更（時刻を変えたら「⑤ 自動投稿を開始」を押し直す）'],
    ['・投稿の記録は「投稿履歴」、動作の記録・エラーは「ログ」シート'],
    ['・投稿を一時停止したいときは「設定」シートの「自動投稿をオンにする」を外す'],
    ['・履歴の行を無かったことにしたいときは、「ステータス」を「取消」に書き換える（重複防止の対象から外れます）'],
    [''],
    ['■ 現在の状態'],
  ];
  var status = [];
  try {
    status = diagnoseLines_();
  } catch (e) {
    status = ['（診断に失敗しました: ' + e.message + '）'];
  }
  status.forEach(function (l) { rows.push([l]); });
  sheet.getRange(1, 1, rows.length, 1).setNumberFormat('@').setValues(rows);
  sheet.setColumnWidth(1, 900);
  sheet.getRange(1, 1).setFontSize(16).setFontWeight('bold');
  sheet.getRange(2, 1).setFontColor('#666666');
  rows.forEach(function (row, i) { if (/^■/.test(row[0])) sheet.getRange(i + 1, 1).setFontWeight('bold').setBackground('#e8f0fe'); });
  sheet.getRange(1, 1, rows.length, 1).setWrap(true).setVerticalAlignment('top');
  sheet.setHiddenGridlines(true);
}
