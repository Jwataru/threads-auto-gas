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
      ui.createMenu('テスト')
        .addItem('プレビュー：共感（投稿しない）', 'menuPreviewEmpathy')
        .addItem('プレビュー：問いかけ（投稿しない）', 'menuPreviewQuestion')
        .addItem('プレビュー：商品あり（投稿しない）', 'menuPreviewProduct')
        .addSeparator()
        .addItem('実際に投稿：共感', 'menuPostEmpathy')
        .addItem('実際に投稿：問いかけ', 'menuPostQuestion')
        .addItem('実際に投稿：商品あり', 'menuPostProduct')
        .addItem('実際に投稿：抽選で1回（定期実行と同じ）', 'menuRunNow')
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
        .addItem('差分アップデート実行（マイグレーション）', 'menuMigrate')
        .addItem('スプレッドシートのバックアップを作成', 'menuBackup')
        .addItem('Threadsトークンを今すぐ更新', 'menuRefreshToken')
        .addItem('自動投稿を停止（トリガー解除）', 'menuRemoveTriggers')
        .addItem('診断（「はじめに」シートを更新）', 'menuDiagnose')
        .addItem('必須プロパティの確認（APIキー等の未設定チェック）', 'menuCheckProperties')
        .addSeparator()
        .addItem('ローダー：本体コードを強制的に最新取得', 'loaderForceRefresh')
        .addItem('ローダー：キャッシュを消去', 'loaderClearCache')
        .addItem('ローダー：状態・診断', 'loaderShowStatus')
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

function menuCheckProperties() {
  menuRun_('必須プロパティの確認', function () {
    var r = propertyCheckLines_();
    var lines = r.lines.slice();
    if (r.missing.length) {
      lines.push('', '▼ 未設定のものがあります。次のどちらかで設定してください。',
        '① メニュー「自動投稿ツール → ② APIキー・トークンを設定」（順番に聞かれます）',
        '② Apps Script の左メニュー「プロジェクトの設定（歯車）」→ 一番下「スクリプト プロパティ」→「スクリプト プロパティを追加」（名前=上の英字、値=キー）');
    } else {
      lines.push('', '必須のキーはすべて設定済みです。次は「③ 接続チェック」で実際に通信できるか確認してください。');
    }
    if (typeof loader_statusLines_ === 'function') {
      lines.push('', '【ローダー】');
      loader_statusLines_().forEach(function (l) { lines.push(l); });
    }
    notify_('必須プロパティの確認', lines.join('\n'));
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
    notify_('接続チェックの結果', lines.join('\n'));
  });
}

// ---------------------------------------------------------------------
// 設定生成・テスト・トリガー
// ---------------------------------------------------------------------
function menuGenerate() {
  menuRun_('設定の生成', function () {
    var r = refreshSettings({});
    if (r && r.saved) notify_('設定の生成', '保存しました。「テーマ管理」「例文」「生成設定」シートで内容を確認・編集できます。\n次は「テスト → プレビュー」で文面を確認してください。');
  });
}

function menuGenerateFresh() {
  menuRun_('設定の作り直し', function () {
    if (!confirm_('設定を作り直す', 'ペルソナ・例文・テーマをすべて作り直します（Claude APIの料金がかかります）。\nAIが作った既存の行は入れ替わり、手入力の行は残ります。\n続けますか？', false)) return;
    var r = refreshSettings({ fresh: true });
    if (r && r.saved) notify_('設定の作り直し', '保存しました。');
  });
}

function menuPreview_(title, fn) {
  menuRun_(title, function () {
    toast_('文面を生成しています…（投稿はしません）');
    notify_(title, formatResultMessage_(fn()));
  });
}

function menuPreviewEmpathy() { menuPreview_('プレビュー：共感', previewPostEmpathy); }
function menuPreviewQuestion() { menuPreview_('プレビュー：問いかけ', previewPostQuestion); }
function menuPreviewProduct() { menuPreview_('プレビュー：商品あり', previewPostOnce); }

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
function menuMigrate() {
  menuRun_('マイグレーション', function () {
    var backup = confirm_('マイグレーション', 'アップデート後の差分反映を行います（不足しているシート・列・設定行を足すだけで、入力済みのデータは変更しません）。\n\n念のため、先にスプレッドシートのバックアップ（コピー）を作成しますか？', true);
    var r = runMigration({ backup: backup });
    notify_('マイグレーション完了', r.report.join('\n') + (r.backupUrl ? '\n\nバックアップ: ' + r.backupUrl : ''));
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

function menuDiagnose() {
  menuRun_('診断', function () {
    var lines = diagnoseLines_();
    refreshGuideSheet_();
    notify_('診断結果（「' + SHEET.guide + '」シートにも反映しました）', lines.join('\n'));
  });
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
    lines.push('', '⚠ コードとシートのバージョンが異なります。「メンテナンス → 差分アップデート実行（マイグレーション）」を実行してください。');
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
  beginRun_('診断');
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
  if (!isSchemaCurrent_() && sheetsOk) lines.push('⚠ シートがコードより古い可能性があります → 「メンテナンス → 差分アップデート実行（マイグレーション）」');
  flushLogs_();
  return lines;
}

// 「はじめに」シート: 手順＋現在の状態。ドキュメント用なので毎回上書きする
function refreshGuideSheet_() {
  var sheet = ensureSheet_(SHEET.guide);
  sheet.clear();
  var rows = [
    [TOOL_NAME],
    ['バージョン v' + TOOL_VERSION + '（シート構造 v' + SCHEMA_VERSION + '）／ このシートはメニュー「診断」で自動更新されます（手で書き換えても消えます）'],
    [''],
    ['■ セットアップ手順（上のメニュー「自動投稿ツール」から順番に）'],
    ['① 初期セットアップ（シート作成）'],
    ['　→「設定」シートの「プロフィール文」「補足設定」を、ご自身のアカウントの内容に書き換える（例は「プロフィール例」シート）'],
    ['② APIキー・トークンを設定（Claude / Threads / 楽天）'],
    ['③ 接続チェック（すべて ✔ になればOK）'],
    ['④ 設定を生成（プロフィールから、ペルソナ・テーマ・例文をAIが作ります）'],
    ['　→「テーマ管理」「例文」シートで、内容を確認・編集できます'],
    ['⑤ テスト → 「プレビュー」で文面を確認 →「実際に投稿」で動作確認'],
    ['⑥ 自動投稿を開始（トリガー設定）'],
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
  [4, 14, 20].forEach(function (r) { sheet.getRange(r, 1).setFontWeight('bold').setBackground('#e8f0fe'); });
  sheet.getRange(1, 1, rows.length, 1).setWrap(true).setVerticalAlignment('top');
  sheet.setHiddenGridlines(true);
}
