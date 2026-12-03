/**
 * Loader.gs  ―  購入者の Apps Script に貼る「唯一のファイル」（リモート読み込みローダー）
 *
 * 仕組み:
 *   本体コード（GitHub の Public リポジトリ gas_version/core/ にある .gs 群）を UrlFetchApp で取得し、
 *   検証（sha256）→ キャッシュ（Script Properties に gzip＋分割保存）→ 評価（new Function）して、本体の関数を呼びます。
 *   本体は関数の中に閉じ込めて評価するので、このファイルの関数名と衝突しません。
 *
 *   ・通常はキャッシュを使い、TTL（既定 6 時間）が過ぎたら GitHub から再取得します
 *   ・取得に失敗したときは、直近のキャッシュで実行します（フォールバック）
 *   ・メニューの「差分アップデート実行」は、最新を取得してからマイグレーションします
 *   ・シートを開いたとき（onOpen）は Google の制約で通信できないため、キャッシュだけで動きます
 *
 * 設定（すべて任意。Apps Script の「プロジェクトの設定 → スクリプト プロパティ」）:
 *   CORE_BASE_URL       本体の置き場所（末尾 / 付き。例 https://raw.githubusercontent.com/OWNER/REPO/main/core/）
 *                       タグやコミットで固定したいときは main の部分を v1.2.0 などに変える
 *   CORE_CACHE_MINUTES  キャッシュの有効時間（分）。既定 360
 *
 * ★ このファイルの貼り替えが必要になるのは「入口関数が増えたとき」だけです（README 参照）。
 * ★ 開発者へ: 配布前に LOADER_DEFAULT_BASE_URL を自分のリポジトリに書き換えること。
 */

var LOADER_VERSION = '1.0.0';
var LOADER_DEFAULT_BASE_URL = 'https://raw.githubusercontent.com/YOUR_GITHUB_USER/YOUR_REPO/main/core/';
var LOADER_CACHE_MINUTES_DEFAULT = 360;
var LOADER_CHUNK_SIZE = 8000; // Script Properties は 1 値 9KB まで
var LOADER_MAX_B64 = 220000; // 旧世代と新世代が同時に載る間も、合計 500KB に収める
var LOADER_FOOTER =
  '\n;var __entries__ = {};\n' +
  '(typeof CORE_ENTRIES !== "undefined" ? CORE_ENTRIES : []).forEach(function (n) { try { __entries__[n] = eval(n); } catch (e) {} });\n' +
  '(typeof CORE_SLOTS !== "undefined" ? Object.keys(CORE_SLOTS) : []).forEach(function (s) { try { __entries__[s] = eval(CORE_SLOTS[s]); } catch (e) {} });\n' +
  'return __entries__;';

var loader_core_ = null; // この実行の間だけ保持する（評価済みの本体）

// =====================================================================
// 入口関数（トリガー・メニューが名前で呼ぶ。中身は本体への受け渡しだけ）
// =====================================================================
function onOpen(e) {
  try {
    return loader_call_('onOpen', [e], { cacheOnly: true });
  } catch (err) {
    loader_fallbackMenu_(err);
  }
}

// --- トリガー（定期実行）
function runScheduledPost() { return loader_call_('runScheduledPost', arguments); }
function refreshThreadsToken() { return loader_call_('refreshThreadsToken', arguments); }

// --- Apps Script エディタから直接実行できる機能
function testPostOnce() { return loader_call_('testPostOnce', arguments); }
function testPostEmpathy() { return loader_call_('testPostEmpathy', arguments); }
function testPostQuestion() { return loader_call_('testPostQuestion', arguments); }
function previewPostOnce() { return loader_call_('previewPostOnce', arguments); }
function previewPostEmpathy() { return loader_call_('previewPostEmpathy', arguments); }
function previewPostQuestion() { return loader_call_('previewPostQuestion', arguments); }
function setupSheets() { return loader_call_('setupSheets', arguments); }
function refreshSettings() { return loader_call_('refreshSettings', arguments); }
function appendThemes() { return loader_call_('appendThemes', arguments); }
function updateThemeUsage() { return loader_call_('updateThemeUsage', arguments); }
function migrateAll() { return loader_call_('migrateAll', arguments, { fresh: true }); }
function runMigration() { return loader_call_('runMigration', arguments, { fresh: true }); }
function migrateSheets() { return loader_call_('migrateSheets', arguments, { fresh: true }); }
function fillEndingTypes() { return loader_call_('fillEndingTypes', arguments); }
function previewNextEnding() { return loader_call_('previewNextEnding', arguments); }
function setupTriggers() { return loader_call_('setupTriggers', arguments); }
function removeTriggers() { return loader_call_('removeTriggers', arguments); }
function showVersion() { return loader_call_('showVersion', arguments); }

// --- メニューの項目
function menuSetup() { return loader_call_('menuSetup', arguments); }
function menuSetSecrets() { return loader_call_('menuSetSecrets', arguments); }
function menuCheckProperties() { return loader_call_('menuCheckProperties', arguments); }
function menuCheckConnections() { return loader_call_('menuCheckConnections', arguments); }
function menuGenerate() { return loader_call_('menuGenerate', arguments); }
function menuGenerateFresh() { return loader_call_('menuGenerateFresh', arguments); }
function menuPreviewEmpathy() { return loader_call_('menuPreviewEmpathy', arguments); }
function menuPreviewQuestion() { return loader_call_('menuPreviewQuestion', arguments); }
function menuPreviewProduct() { return loader_call_('menuPreviewProduct', arguments); }
function menuPostEmpathy() { return loader_call_('menuPostEmpathy', arguments); }
function menuPostQuestion() { return loader_call_('menuPostQuestion', arguments); }
function menuPostProduct() { return loader_call_('menuPostProduct', arguments); }
function menuRunNow() { return loader_call_('menuRunNow', arguments); }
function menuSetupTriggers() { return loader_call_('menuSetupTriggers', arguments); }
function menuRemoveTriggers() { return loader_call_('menuRemoveTriggers', arguments); }
function menuAppendThemes() { return loader_call_('menuAppendThemes', arguments); }
function menuUpdateUsage() { return loader_call_('menuUpdateUsage', arguments); }
function menuPreviewEnding() { return loader_call_('menuPreviewEnding', arguments); }
function menuFillEndings() { return loader_call_('menuFillEndings', arguments); }
function menuMigrate() { return loader_call_('menuMigrate', arguments, { fresh: true }); }
function menuBackup() { return loader_call_('menuBackup', arguments); }
function menuRefreshToken() { return loader_call_('menuRefreshToken', arguments); }
function menuDiagnose() { return loader_call_('menuDiagnose', arguments); }
function menuVersion() { return loader_call_('menuVersion', arguments); }

// --- 予備枠（将来、新しいメニュー項目をこのファイルの貼り替え無しで足すための枠。割り当ては本体の Entry.gs の CORE_SLOTS）
function menuSlot1() { return loader_call_('menuSlot1', arguments); }
function menuSlot2() { return loader_call_('menuSlot2', arguments); }
function menuSlot3() { return loader_call_('menuSlot3', arguments); }
function menuSlot4() { return loader_call_('menuSlot4', arguments); }
function menuSlot5() { return loader_call_('menuSlot5', arguments); }
function menuSlot6() { return loader_call_('menuSlot6', arguments); }
function menuSlot7() { return loader_call_('menuSlot7', arguments); }
function menuSlot8() { return loader_call_('menuSlot8', arguments); }

// =====================================================================
// ローダー自身のメニュー項目
// =====================================================================
// 本体コードを GitHub から強制的に最新取得（TTL を無視。取得・検証できたときだけキャッシュを入れ替える）
function loaderForceRefresh() {
  try {
    loader_core_ = null;
    var before = loader_readMeta_();
    var core = loader_getCore_({ force: true });
    var after = loader_readMeta_();
    var changed = !before || !after || before.hash !== after.hash;
    try { if (core.onOpen) core.onOpen(); } catch (e) { /* メニューの再作成に失敗しても更新自体は成功 */ }
    loader_ui_('本体コードを取得しました', (changed ? '新しい版を取り込みました。' : 'すでに最新でした（変更なし）。') + '\n\n' + loader_statusLines_().join('\n') + '\n\nメニューが変わらないときは、シートを再読み込みしてください。\n※ 本体にシート構造の更新がある場合は「メンテナンス → 差分アップデート実行」を押してください。');
  } catch (e) {
    loader_ui_('取得に失敗しました', e.message);
  }
}

// キャッシュを消去（次回の実行で GitHub から取得し直す。通信できない間は動かなくなるので注意）
function loaderClearCache() {
  var ui = null;
  try { ui = SpreadsheetApp.getUi(); } catch (e) { ui = null; }
  if (ui && ui.alert('キャッシュの消去', '保存してある本体コードのキャッシュを消します。\n次回の実行時に GitHub から取得し直します（通信できないと動きません）。\nよろしいですか？', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var n = loader_clearCache_();
  loader_core_ = null;
  loader_ui_('キャッシュを消去しました', n + ' 件のキャッシュ用プロパティを削除しました。\n（APIキー等の設定は消えていません）\n続けて「ローダー：本体コードを強制的に最新取得」を実行してください。');
}

function loaderShowStatus() {
  var lines = loader_statusLines_();
  lines.push('', '【診断】');
  loaderSelfTest().forEach(function (l) { lines.push(l); });
  loader_ui_('ローダーの状態', lines.join('\n'));
}

// 診断: 評価機能・取得・版の互換性。戻り値は表示用の行
function loaderSelfTest() {
  var out = [];
  try {
    out.push((new Function('return 1 + 1')() === 2 ? '✔' : '✖') + ' コードの評価（new Function）が使えます');
  } catch (e) {
    out.push('✖ コードの評価ができません: ' + e.message);
  }
  try {
    var base = loader_baseUrl_();
    var m = JSON.parse(loader_fetch_(base + 'manifest.json'));
    out.push('✔ GitHub から取得できます（本体 v' + m.coreVersion + ' / 必要なローダー v' + m.loaderMin + '）');
    out.push((loader_cmpVersion_(LOADER_VERSION, m.loaderMin) >= 0 ? '✔' : '✖') + ' ローダーの版 v' + LOADER_VERSION + (loader_cmpVersion_(LOADER_VERSION, m.loaderMin) >= 0 ? '（最新の本体に対応）' : ' は古いため、最新の本体を取り込めません。Loader.gs を最新版に貼り替えてください'));
  } catch (e) {
    out.push('✖ GitHub から取得できません: ' + loader_short_(e.message));
  }
  var size = loader_cacheBytes_();
  out.push('・キャッシュの使用量: 約 ' + Math.round(size / 1024) + 'KB（上限の目安 ' + Math.round(LOADER_MAX_B64 / 1024) + 'KB）');
  return out;
}

// =====================================================================
// 本体の呼び出し
// =====================================================================
function loader_call_(name, args, opts) {
  var core = loader_getCore_(opts || {});
  var fn = core[name];
  if (typeof fn !== 'function') {
    if (/^menuSlot\d+$/.test(name)) throw new Error('この項目は、現在の本体では使われていません。');
    throw new Error('本体コードに関数「' + name + '」がありません。メニュー「メンテナンス → ローダー：本体コードを強制的に最新取得」を試してください（解決しない場合は開発者へ連絡してください）。');
  }
  return fn.apply(null, args ? Array.prototype.slice.call(args) : []);
}

// opts: cacheOnly=キャッシュだけ（onOpen用・通信しない） / fresh=TTLを無視して取得を試みる（失敗してもキャッシュで続行） / force=必ず取得（失敗したら例外）
function loader_getCore_(opts) {
  opts = opts || {};
  if (loader_core_ && !opts.force) return loader_core_;
  var meta = loader_readMeta_();
  var wantFetch = false;
  if (!opts.cacheOnly) wantFetch = !!(opts.force || opts.fresh || !meta || loader_ageMinutes_(meta) >= loader_ttlMinutes_());

  var bundle = null;
  if (wantFetch) {
    var remote = null;
    try {
      remote = loader_fetchRemote_(!opts.force && meta ? meta.hash : '');
    } catch (e) {
      loader_setStatus_(meta ? 'cache' : 'none', e.message);
      if (opts.force || !meta) throw new Error(loader_failMessage_(e, !!meta));
    }
    if (remote && remote.unchanged) {
      // manifest のハッシュがキャッシュと同じ: ファイルは取り直さず、取得時刻だけ更新する
      meta.fetchedAt = Date.now();
      loader_writeMeta_(meta);
      loader_setStatus_('github', '');
    } else if (remote) {
      bundle = remote;
      try {
        if (meta && meta.hash === remote.hash) {
          meta.fetchedAt = Date.now();
          loader_writeMeta_(meta);
        } else {
          loader_saveCache_(remote);
        }
        loader_setStatus_('github', '');
      } catch (e2) {
        // 取得はできたがキャッシュに保存できなかった: この実行は取得した本体で動かす（旧キャッシュはそのまま）
        loader_setStatus_('github', 'キャッシュの保存に失敗: ' + loader_short_(e2.message));
      }
    }
  }
  if (!bundle) {
    if (!meta) throw new Error('本体コードがまだ取得されていません。メニュー「メンテナンス → ローダー：本体コードを強制的に最新取得」を実行してください（初回のみ必要です）。');
    try {
      bundle = loader_loadCache_(meta);
    } catch (e3) {
      if (opts.cacheOnly || opts.retried_) throw new Error('キャッシュを読み込めません（' + loader_short_(e3.message) + '）。「ローダー：本体コードを強制的に最新取得」を実行してください。');
      loader_clearCache_();
      return loader_getCore_({ force: true, retried_: true });
    }
  }
  loader_core_ = loader_evaluate_(bundle);
  return loader_core_;
}

// 取得した本体コードを、1つの関数として評価して「入口の一覧（名前→関数）」を返す
function loader_evaluate_(bundle) {
  var code = bundle.files.map(function (f) { return '/* ==== ' + f.n + ' ==== */\n' + f.c; }).join('\n') + LOADER_FOOTER;
  try {
    return new Function(code)();
  } catch (e) {
    throw new Error('本体コードの評価に失敗しました: ' + loader_short_(e.message));
  }
}

// =====================================================================
// GitHub からの取得と検証
// =====================================================================
function loader_baseUrl_() {
  var u = String(loader_prop_('CORE_BASE_URL') || '').trim() || LOADER_DEFAULT_BASE_URL;
  if (u.indexOf('YOUR_GITHUB_USER') !== -1) {
    throw new Error('本体の取得先（URL）が未設定です。配布元の Loader.gs の LOADER_DEFAULT_BASE_URL、またはスクリプトプロパティ CORE_BASE_URL に、本体の置き場所（https://raw.githubusercontent.com/…/core/）を設定してください。');
  }
  if (!/^https:\/\//.test(u)) throw new Error('CORE_BASE_URL は https:// で始まるURLにしてください: ' + u);
  return u.charAt(u.length - 1) === '/' ? u : u + '/';
}

function loader_fetch_(url) {
  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, headers: { 'Cache-Control': 'no-cache' } });
  var code = res.getResponseCode();
  if (code !== 200) throw new Error('HTTP ' + code + '（' + url + '）');
  return res.getContentText('UTF-8');
}

function loader_sha256_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b < 0 ? b + 256 : b).toString(16)).slice(-2); })
    .join('');
}

function loader_manifestHash_(files) {
  return loader_sha256_(files.map(function (f) { return f.name + ':' + f.sha256; }).join('\n'));
}

// knownHash: すでにキャッシュしている本体のハッシュ。manifest が同じなら、ファイルは取得せず { unchanged: true } を返す
function loader_fetchRemote_(knownHash) {
  var base = loader_baseUrl_();
  var lastErr = null;
  for (var attempt = 0; attempt < 2; attempt++) {
    try {
      return loader_fetchRemoteOnce_(base, knownHash);
    } catch (e) {
      lastErr = e;
      if (e.noRetry) throw e;
      if (attempt === 0) Utilities.sleep(1500);
    }
  }
  throw lastErr;
}

function loader_fetchRemoteOnce_(base, knownHash) {
  var m;
  try {
    m = JSON.parse(loader_fetch_(base + 'manifest.json'));
  } catch (e) {
    throw new Error('manifest.json を取得・解析できません: ' + e.message);
  }
  if (!m || m.format !== 1 || !m.files || !m.files.length) throw loader_noRetry_(new Error('manifest.json の形式が不正です'));
  if (loader_cmpVersion_(LOADER_VERSION, m.loaderMin || '0.0.0') < 0) {
    var tooOld = new Error('新しい本体（v' + m.coreVersion + '）には Loader.gs の更新が必要です（現在 v' + LOADER_VERSION + '、必要 v' + m.loaderMin + '）。配布元の最新の Loader.gs に貼り替えてください。');
    tooOld.tooOld = true;
    throw loader_noRetry_(tooOld);
  }
  m.files.forEach(function (f) {
    if (!/^[A-Za-z0-9_]+\.gs$/.test(f.name) || !/^[0-9a-f]{64}$/.test(f.sha256)) throw loader_noRetry_(new Error('manifest.json に不正なファイル指定があります: ' + f.name));
  });
  if (loader_manifestHash_(m.files) !== m.hash) throw new Error('manifest.json の整合性が取れません（反映の途中かもしれません）');
  if (knownHash && knownHash === m.hash) return { unchanged: true, hash: m.hash };

  var reqs = m.files.map(function (f) { return { url: base + f.name, muteHttpExceptions: true, followRedirects: true, headers: { 'Cache-Control': 'no-cache' } }; });
  var resps = UrlFetchApp.fetchAll(reqs);
  var files = [];
  resps.forEach(function (r, i) {
    var f = m.files[i];
    if (r.getResponseCode() !== 200) throw new Error('HTTP ' + r.getResponseCode() + '（' + f.name + '）');
    var text = r.getContentText('UTF-8');
    if (loader_sha256_(text) !== f.sha256) throw new Error(f.name + ' の内容が manifest と一致しません（GitHub 側の反映の途中か、manifest の更新漏れの可能性があります）');
    files.push({ n: f.name, c: text, sha: f.sha256 });
  });
  return { hash: m.hash, version: m.coreVersion, schema: m.schemaVersion, loaderMin: m.loaderMin, files: files };
}

function loader_noRetry_(e) {
  e.noRetry = true;
  return e;
}

function loader_failMessage_(e, hasCache) {
  var head = hasCache ? '本体コードの最新版を取得できませんでした: ' : '本体コードを GitHub から取得できませんでした: ';
  var tail = hasCache ? '' : '\n\n通信状況や CORE_BASE_URL を確認し、メニュー「メンテナンス → ローダー：状態・診断」で原因を確認してください。';
  return head + e.message + tail;
}

// =====================================================================
// キャッシュ（Script Properties。gzip＋base64 を 8KB ずつ。世代つきで、新しい世代を書き切ってから切り替える）
//   CORE_META        = JSON { gen, n, hash, version, schema, loaderMin, files:[{n,sha}], fetchedAt, b64len }
//   CORE_G<gen>_<i>  = 圧縮データの断片
// =====================================================================
function loader_prop_(k) {
  return PropertiesService.getScriptProperties().getProperty(k);
}

function loader_readMeta_() {
  var raw = loader_prop_('CORE_META');
  if (!raw) return null;
  try {
    var m = JSON.parse(raw);
    return m && m.gen && m.n ? m : null;
  } catch (e) {
    return null;
  }
}

function loader_writeMeta_(meta) {
  PropertiesService.getScriptProperties().setProperty('CORE_META', JSON.stringify(meta));
}

function loader_saveCache_(bundle) {
  var props = PropertiesService.getScriptProperties();
  var json = JSON.stringify({ v: 1, files: bundle.files.map(function (f) { return { n: f.n, c: f.c }; }) });
  var gz = Utilities.gzip(Utilities.newBlob(json, 'application/octet-stream', 'core.json'), 'core.gz');
  var b64 = Utilities.base64Encode(gz.getBytes());
  if (b64.length > LOADER_MAX_B64) throw new Error('本体コードが大きすぎてキャッシュできません（' + b64.length + ' > ' + LOADER_MAX_B64 + '）。開発者へ連絡してください');
  var gen = Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
  var chunks = {};
  var n = Math.ceil(b64.length / LOADER_CHUNK_SIZE);
  for (var i = 0; i < n; i++) chunks['CORE_G' + gen + '_' + i] = b64.substr(i * LOADER_CHUNK_SIZE, LOADER_CHUNK_SIZE);
  try {
    props.setProperties(chunks, false);
  } catch (e) {
    Object.keys(chunks).forEach(function (k) { try { props.deleteProperty(k); } catch (e2) { /* 後始末の失敗は無視 */ } });
    throw e;
  }
  var meta = {
    gen: gen, n: n, hash: bundle.hash, version: bundle.version, schema: bundle.schema, loaderMin: bundle.loaderMin,
    files: bundle.files.map(function (f) { return { n: f.n, sha: f.sha }; }), fetchedAt: Date.now(), b64len: b64.length,
  };
  loader_writeMeta_(meta); // ここで新しい世代に切り替わる
  props.getKeys().forEach(function (k) { // 旧世代を掃除
    if (/^CORE_G/.test(k) && k.indexOf('CORE_G' + gen + '_') !== 0) props.deleteProperty(k);
  });
  return meta;
}

function loader_loadCache_(meta) {
  var props = PropertiesService.getScriptProperties();
  var parts = [];
  for (var i = 0; i < meta.n; i++) {
    var p = props.getProperty('CORE_G' + meta.gen + '_' + i);
    if (p === null || p === undefined) throw new Error('断片 ' + i + ' がありません');
    parts.push(p);
  }
  var json = Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(parts.join('')), 'application/x-gzip', 'core.gz')).getDataAsString('UTF-8');
  var data = JSON.parse(json);
  var shaOf = {};
  (meta.files || []).forEach(function (f) { shaOf[f.n] = f.sha; });
  var files = data.files.map(function (f) {
    if (shaOf[f.n] && loader_sha256_(f.c) !== shaOf[f.n]) throw new Error(f.n + ' のキャッシュが壊れています');
    return { n: f.n, c: f.c, sha: shaOf[f.n] };
  });
  return { hash: meta.hash, version: meta.version, schema: meta.schema, loaderMin: meta.loaderMin, files: files };
}

function loader_clearCache_() {
  var props = PropertiesService.getScriptProperties();
  var n = 0;
  props.getKeys().forEach(function (k) {
    if (k === 'CORE_META' || /^CORE_G/.test(k) || /^CORE_LAST_/.test(k)) {
      props.deleteProperty(k);
      n++;
    }
  });
  return n;
}

function loader_cacheBytes_() {
  var props = PropertiesService.getScriptProperties();
  var t = 0;
  props.getKeys().forEach(function (k) { if (/^CORE_G/.test(k)) t += String(props.getProperty(k)).length; });
  return t;
}

function loader_ttlMinutes_() {
  var n = Number(String(loader_prop_('CORE_CACHE_MINUTES') || '').trim());
  return isFinite(n) && n > 0 ? n : LOADER_CACHE_MINUTES_DEFAULT;
}

function loader_ageMinutes_(meta) {
  return (Date.now() - Number(meta.fetchedAt || 0)) / 60000;
}

// 最後の取得結果（source: github=取得できた / cache=取得に失敗してキャッシュで動作 / none）
function loader_setStatus_(source, errorMessage) {
  var props = PropertiesService.getScriptProperties();
  props.setProperty('CORE_LAST_CHECK_AT', String(Date.now()));
  props.setProperty('CORE_LAST_SOURCE', source);
  props.setProperty('CORE_LAST_ERROR', loader_short_(errorMessage || '', 300));
}

function loader_lastError_() {
  return loader_prop_('CORE_LAST_ERROR') || '';
}

function loader_statusLines_() {
  var meta = loader_readMeta_();
  var tz = 'Asia/Tokyo';
  try { tz = Session.getScriptTimeZone() || tz; } catch (e) { /* 既定のまま */ }
  var fmt = function (ms) { return ms ? Utilities.formatDate(new Date(Number(ms)), tz, 'yyyy-MM-dd HH:mm') : '（なし）'; };
  var base = '（未設定）';
  try { base = loader_baseUrl_(); } catch (e) { base = '✖ ' + loader_short_(e.message, 120); }
  var lines = [
    '・ローダー v' + LOADER_VERSION,
    '・取得先: ' + base + (loader_prop_('CORE_BASE_URL') ? '（CORE_BASE_URL）' : '（既定）'),
    meta ? '・キャッシュ中の本体: v' + meta.version + '（' + String(meta.hash).slice(0, 8) + '）/ 取得 ' + fmt(meta.fetchedAt) : '・キャッシュ中の本体: なし',
    '・再取得の間隔: ' + loader_ttlMinutes_() + '分',
    '・最後の確認: ' + fmt(loader_prop_('CORE_LAST_CHECK_AT')) + ' / 結果: ' + ({ github: 'GitHub から取得', cache: 'キャッシュで動作', none: '失敗' }[loader_prop_('CORE_LAST_SOURCE')] || '（未確認）'),
  ];
  var le = loader_lastError_();
  if (le) lines.push('⚠ 最後のエラー: ' + le);
  return lines;
}

// =====================================================================
// 補助
// =====================================================================
function loader_cmpVersion_(a, b) {
  var x = String(a).split('.').map(Number);
  var y = String(b).split('.').map(Number);
  for (var i = 0; i < 3; i++) {
    var d = (x[i] || 0) - (y[i] || 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

function loader_short_(s, n) {
  s = String(s === null || s === undefined ? '' : s);
  n = n || 200;
  return s.length > n ? s.slice(0, n) + '…' : s;
}

function loader_ui_(title, message) {
  try {
    SpreadsheetApp.getUi().alert(title, message, SpreadsheetApp.getUi().ButtonSet.OK);
  } catch (e) {
    Logger.log(title + '\n' + message);
  }
}

// 本体が取得できないとき（初回・キャッシュ破損など）の最小メニュー
function loader_fallbackMenu_(err) {
  try {
    SpreadsheetApp.getUi()
      .createMenu('自動投稿ツール')
      .addItem('初回：本体コードを取得する', 'loaderForceRefresh')
      .addItem('ローダーの状態・診断', 'loaderShowStatus')
      .addToUi();
  } catch (e) {
    Logger.log('メニューを作成できません: ' + e.message);
  }
  Logger.log('onOpen: 本体を読み込めません（' + (err && err.message) + '）');
}

// 実行はされない関数。Apps Script は、評価されるコード内のサービス利用を権限の自動判定に反映できないため、
// 本体が使うサービスをここに並べて、必要な権限（承認の画面）が付くようにしている。本体が新しいサービスを使うときはここにも足す。
function loader_declareScopes_() {
  SpreadsheetApp.getActiveSpreadsheet();
  SpreadsheetApp.openById('');
  SpreadsheetApp.getUi();
  UrlFetchApp.fetch('');
  ScriptApp.getProjectTriggers();
  MailApp.sendEmail('', '', '');
  LockService.getScriptLock();
  PropertiesService.getScriptProperties();
  Session.getScriptTimeZone();
  Utilities.sleep(0);
}
