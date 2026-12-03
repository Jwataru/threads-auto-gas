/**
 * Entry.gs
 * 本体が外から呼ばれる「入口」の一覧。ローダー（Loader.gs）はここに書かれた名前で本体の関数を呼ぶ。
 *
 * ★ 入口を増やすとき（トリガーやメニューから直接呼ばれる関数を足すとき）:
 *   1. ここ（CORE_ENTRIES）に名前を足す
 *   2. Loader.gs に同名の入口関数（1行）を足す ← 購入者側のコードの貼り替えが必要になる
 *      （貼り替えを避けたいときは、予備枠 menuSlot1〜menuSlot8 を使う。下の CORE_SLOTS を参照）
 *   3. Version.gs の REQUIRED_LOADER_VERSION を、その入口を含む Loader の版に上げる
 *   `node dev/test_with_mocks.js` は、メニューが呼ぶ名前・CORE_ENTRIES・Loader.gs の入口がそろっているかも検査する。
 *
 * ★ このファイルはトップレベルがリテラルだけ（他ファイルの関数は参照しない）。
 */
var CORE_ENTRIES = [
  // シートを開いたとき（キャッシュのみで動く）
  'onOpen',
  // トリガー（定期実行）
  'runScheduledPost', 'refreshThreadsToken',
  // Apps Script エディタ／ローダーから直接呼べる機能
  'testPostOnce', 'testPostEmpathy', 'testPostQuestion',
  'previewPostOnce', 'previewPostEmpathy', 'previewPostQuestion',
  'setupSheets', 'refreshSettings', 'appendThemes', 'updateThemeUsage',
  'migrateAll', 'runMigration', 'migrateSheets', 'fillEndingTypes', 'previewNextEnding',
  'setupTriggers', 'removeTriggers', 'showVersion',
  // メニューの項目
  'menuSetup', 'menuSetSecrets', 'menuCheckProperties', 'menuCheckConnections',
  'menuGenerate', 'menuGenerateFresh',
  'menuPreviewEmpathy', 'menuPreviewQuestion', 'menuPreviewProduct',
  'menuPostEmpathy', 'menuPostQuestion', 'menuPostProduct', 'menuRunNow',
  'menuSetupTriggers', 'menuRemoveTriggers',
  'menuAppendThemes', 'menuUpdateUsage', 'menuPreviewEnding', 'menuFillEndings',
  'menuMigrate', 'menuBackup', 'menuRefreshToken', 'menuDiagnose', 'menuVersion',
  // 予備枠（Loader.gs に menuSlot1〜8 が用意してある。新しいメニュー項目をローダーの貼り替え無しで足したいとき、
  // CORE_SLOTS に「枠名: 実際の関数名」を書き、この一覧にも枠名を足す）
];

// 予備枠の割り当て（現在は未使用）。例: { menuSlot1: 'menuNewFeature' }
var CORE_SLOTS = {};
