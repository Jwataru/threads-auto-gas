/**
 * Version.gs
 * ツールのバージョン情報。アップデート時の「現在どのバージョンか」「シート構造の変更があるか」の基準になる。
 *
 * - TOOL_VERSION   : ツール全体のバージョン（バグ修正・機能追加のたびに上げる。例 1.0.0 → 1.0.1）
 * - SCHEMA_VERSION : シート構造のバージョン（シート・列・設定キーを「構造として」変えたときだけ上げる）
 *                    上げたら Sheets.gs の MIGRATIONS に移行処理を足す（README「開発者向け」参照）
 *
 * ★ このファイルだけでなく、core/ の全 .gs ファイルは「トップレベルで他ファイルの定数を参照しない」ルールで書いてある。
 *   （ローダーは core/manifest.json の順に連結して評価するが、順序に依存しないようにしておく。参照は必ず関数の中で行う）
 */

var TOOL_NAME = 'Threads×楽天アフィリエイト 自動投稿ツール';
var TOOL_VERSION = '1.10.0';
var SCHEMA_VERSION = 2;

// この本体が必要とする Loader.gs の最小バージョン（Loader.gs の LOADER_VERSION と比べる。
// 入口関数を足した／ローダーの仕組みを変えたときだけ上げる。上げると、古いローダーの購入者は新しい本体を取り込まず、案内が出る）
var REQUIRED_LOADER_VERSION = '1.0.0';

// 更新履歴（新しいものを先頭に追加）。メニュー「バージョン表示」に最新数件が出る
var CHANGELOG = [
  { version: '1.10.0', schema: 2, date: '2026-12-05', note: '投稿の時間帯に合わせる機能を追加（朝に寝かしつけ・夜に朝の支度のズレ防止）。①投稿の指示に「いまの時間帯」を追加 ②寝かしつけ・朝の支度など時間帯が決まっているテーマは、合わない時間には選ばない（「テーマ管理」に任意の「時間帯」列を追加。空欄でも言葉から自動判定） ③生成された文面に合わない場面があれば書き直させる。設定「投稿の時間帯に合わせる」（初期値ON）。テーマ生成にも時間帯の注意を追加。変更: TimeSlot.gs（新規）/ Poster.gs / Prompts.gs / Config.gs / Sheets.gs / Menu.gs / Version.gs' },
  { version: '1.9.0', schema: 2, date: '2026-12-05', note: '楽天APIのキーを必須から任意に変更。未設定でも、共感・問いかけ投稿は動く（自動投稿の抽選からは商品あり投稿を外す／商品あり投稿だけが案内つきで止まる）。接続チェック・現在の状況・APIキー設定の案内も対応。シート構造の変更なし。変更: Config.gs / Main.gs / Poster.gs / Generator.gs / Menu.gs / Version.gs' },
  { version: '1.8.2', schema: 2, date: '2026-12-04', note: '不具合修正: 「設定」「テーマ管理」「例文」「生成設定」を書き換えても「現在の状況」が更新されなかった。編集トリガーを追加（「最新版にアップデート」または「自動投稿開始」で自動設定。Loader.gs の貼り替えは不要）。診断に有効／未設定を表示。シート構造の変更なし。変更: Main.gs / Entry.gs / Menu.gs / Version.gs' },
  { version: '1.8.1', schema: 2, date: '2026-12-04', note: '「現在の状況」のテーマ追加生成の判定を、自動追加（設定「テーマを自動で追加する」）と同じ基準（直近の投稿で使っていないテーマが閾値以下）に統一。自動追加のON/OFFも「現在の状況」に表示。投稿比率0の種類は追加の対象外に。設定の説明文を更新（初期値はOFFのまま）。シート構造の変更なし。変更: Menu.gs / Generator.gs / Config.gs / Version.gs' },
  { version: '1.8.0', schema: 2, date: '2026-12-04', note: '「現在の状況」シートの先頭に「おすすめの操作」を追加: 最新版かどうか（GitHubの最新版と比較して、最新版です／新しい版があります を表示）、テーマ追加生成が必要か（未使用テーマの残りと、あと何日ぶんかの目安）。テーマの残り詳細も表示。シート構造の変更なし。変更: Menu.gs / Version.gs' },
  { version: '1.7.0', schema: 2, date: '2026-12-04', note: '「例文」シート: 「有効」列を廃止（全部有効）。例文枠の下に「パターンの設定」を追加し、種別ごとに A〜D の意味を自由に決められるように（初期値は A・B）。AIはその設定に沿って書き分ける。5件目以降のグレー表示を廃止。既存シートは「最新版にアップデート」で自動変換（無効だった例文は有効になる）。変更: Sheets.gs / History.gs / Generator.gs / Prompts.gs / Poster.gs / Menu.gs / Config.gs / Version.gs' },
  { version: '1.6.0', schema: 2, date: '2026-12-04', note: '「例文」シートを、種別（商品・共感・問いかけ）ごとの4枠のレイアウトに変更（色分け・5件目以降はグレー表示）。初期生成の例文を、各種別 A・B の2件ずつに。既存の例文はそのまま、空き枠が足されるだけ。シート構造（列）の変更なし。変更: Sheets.gs / Generator.gs / Prompts.gs / Config.gs / Menu.gs / Version.gs' },
  { version: '1.5.1', schema: 2, date: '2026-12-04', note: '「最新版にアップデート」のときに、配布元の Loader.gs に新しい版があれば貼り替え手順を表示（「現在の状況」にも注意を表示）。シート構造の変更なし。変更: Menu.gs / Version.gs' },
  { version: '1.5.0', schema: 2, date: '2026-12-04', note: 'メニューを5つの親メニュー（初期セットアップ／単体投稿実行／自動投稿設定／テーマ・例文／メンテナンス）に再構成。診断の手動更新・バージョン情報表示をメニューから削除（「現在の状況」シートで確認）。「はじめに」を先頭、「現在の状況」を2番目のシートに配置。シート構造の変更なし。変更: Menu.gs / Config.gs / Generator.gs / Products.gs / Prompts.gs / Sheets.gs / Endings.gs / Version.gs / Loader.gs（文言のみ）' },
  { version: '1.4.0', schema: 2, date: '2026-12-04', note: 'テーマメニューを整理（「テーマ・例文」: テーマを追加生成／設定を作り直す のみ）。「はじめに」にテーマ・例文・パターン・スタンスの説明を追加し、今の状況は新シート「現在の状況」へ分離（次のオチの出やすさも常時表示）。テーマ管理・例文の見出しに説明メモを追加。シート構造の変更なし。変更: Menu.gs / Sheets.gs / Config.gs / Entry.gs / Version.gs' },
  { version: '1.3.1', schema: 2, date: '2026-12-04', note: '不具合修正: 「テーマ管理」「例文」が空欄に見える（実データが1000行目より下に押し出される）問題。チェックボックスだけの空行をデータとして数えていたのを修正し、すでに押し下げられたデータは自動で上に詰める。シート構造の変更なし。変更: Sheets.gs / Version.gs' },
  { version: '1.3.0', schema: 2, date: '2026-12-04', note: 'メニューを整理（「最新版にアップデート」に統合、プレビュー・ローダー項目・必須プロパティ確認を廃止して診断に統合）。「はじめに」シートの診断を各操作のあとに自動更新。シート構造の変更なし。変更: Menu.gs / Main.gs / Entry.gs / Config.gs / Version.gs / Loader.gs（文言のみ）' },
  { version: '1.2.1', schema: 2, date: '2026-12-03', note: '自動投稿の開始時にトリガーの作成結果を読み直して確認。診断でトリガー0件のとき、トリガー総数と確認ポイントを表示。シート構造の変更なし。変更: Main.gs / Menu.gs / Version.gs' },
  { version: '1.2.0', schema: 2, date: '2026-12-03', note: 'リモート読み込み（Loader.gs）方式に対応。本体を core/ に移動、入口一覧 Entry.gs を追加、必須プロパティの確認とローダー状態の表示を追加。シート構造の変更なし（マイグレーション不要）。変更: core/* 全体の配置 / Entry.gs(新規) / Menu.gs / Config.gs / Version.gs' },
  { version: '1.1.0', schema: 2, date: '2026-12-03', note: 'オチ・展開の型の多様化（Endings.gs 新規）。履歴に「オチの型」「オチ型の由来」「ツールver」列を追加（要マイグレーション）。変更: Endings.gs(新規) Prompts.gs Poster.gs History.gs Sheets.gs Config.gs Main.gs Menu.gs Version.gs' },
  { version: '1.0.0', schema: 1, date: '2026-12-02', note: '初版（Node.js版 post_once / empathy / question / generate_settings の GAS 移植）' },
];
