/**
 * Version.gs
 * ツールのバージョン情報。アップデート時の「現在どのバージョンか」「シート構造の変更があるか」の基準になる。
 *
 * - TOOL_VERSION   : ツール全体のバージョン（バグ修正・機能追加のたびに上げる。例 1.0.0 → 1.0.1）
 * - SCHEMA_VERSION : シート構造のバージョン（シート・列・設定キーを「構造として」変えたときだけ上げる）
 *                    上げたら Sheets.gs の MIGRATIONS に移行処理を足す（README「開発者向け」参照）
 *
 * ★ このファイルだけでなく、全 .gs ファイルは「トップレベルで他ファイルの定数を参照しない」ルールで書いてある。
 *   （Apps Script はファイルの読み込み順が保証されないため。参照は必ず関数の中で行う）
 */

var TOOL_NAME = 'Threads×楽天アフィリエイト 自動投稿ツール';
var TOOL_VERSION = '1.1.0';
var SCHEMA_VERSION = 2;

// 更新履歴（新しいものを先頭に追加）。メニュー「バージョン表示」に最新数件が出る
var CHANGELOG = [
  { version: '1.1.0', schema: 2, date: '2026-12-03', note: 'オチ・展開の型の多様化（Endings.gs 新規）。履歴に「オチの型」「オチ型の由来」「ツールver」列を追加（要マイグレーション）。変更: Endings.gs(新規) Prompts.gs Poster.gs History.gs Sheets.gs Config.gs Main.gs Menu.gs Version.gs' },
  { version: '1.0.0', schema: 1, date: '2026-12-02', note: '初版（Node.js版 post_once / empathy / question / generate_settings の GAS 移植）' },
];
