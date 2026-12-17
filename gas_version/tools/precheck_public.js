#!/usr/bin/env node
'use strict';
/**
 * Public リポジトリへ公開する前のチェック（秘密情報・個人情報・manifest・ローダーの設定）。
 *   node tools/precheck_public.js            … gas_version/ の中をチェック
 *   node tools/precheck_public.js --release  … さらに「配布用」の確認（LOADER_DEFAULT_BASE_URL が書き換え済みか）
 * 追加で自分のアカウント名などを検査したいときは、環境変数 PRECHECK_WORDS にカンマ区切りで渡す
 *   例: PRECHECK_WORDS="myhandle,my-shop-name" node tools/precheck_public.js
 * ※ 完全な保証ではありません。最終的には、公開するファイル一覧を目で確認してください。
 */
const fs = require('fs');
const path = require('path');
const { build, serialize } = require('./gen_manifest');

const ROOT = path.join(__dirname, '..');
const release = process.argv.includes('--release');
const errors = [];
const warns = [];

const SKIP_DIRS = new Set(['node_modules', '.git']);
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
// リポジトリの中に gas_version/ フォルダごと置かれていても（入れ子になっていても）、同じ判定になるように先頭の gas_version/ は無視する
const rel = (p) => path.relative(ROOT, p).replace(/^gas_version[\\/]/, '');
const files = walk(ROOT);

// 1. 置いてはいけないファイル名
const FORBIDDEN_NAME = [/^\.clasp\.json$/, /^account_profile\.txt$/, /^posted_history.*\.json$/, /^generated_settings.*\.json$/, /^\.env/, /\.(pem|key|p12)$/i, /^\.DS_Store$/, /credentials/i, /^token/i];
for (const f of files) {
  const b = path.basename(f);
  if (FORBIDDEN_NAME.some((re) => re.test(b))) errors.push(`公開してはいけないファイルがあります: ${rel(f)}`);
}

// 2. 中身のパターン（鍵・トークン・メール・長いランダム文字列）
const PATTERNS = [
  [/sk-ant-[A-Za-z0-9_-]{10,}/, 'Anthropic APIキーらしき文字列'],
  [/AIza[0-9A-Za-z_-]{20,}/, 'Google APIキーらしき文字列'],
  [/gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/, 'GitHubトークンらしき文字列'],
  [/THAA[A-Za-z0-9]{20,}|IGAA[A-Za-z0-9]{20,}|EAA[A-Za-z0-9]{40,}/, 'Threads/Metaのトークンらしき文字列'],
  [/[A-Za-z0-9._%+-]+@(?!example\.(com|org))[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, 'メールアドレスらしき文字列'],
  [/['"][A-Za-z0-9_\-]{40,}['"]/, '長いランダム文字列（鍵の可能性）'],
  [/\b1[A-Za-z0-9_-]{43}\b/, 'Google の ID（スクリプトID／ファイルID）らしき文字列'],
  [/hb\.afl\.rakuten\.co\.jp\/[A-Za-z0-9\/_?=.&-]{10,}/, '楽天のアフィリエイトリンクらしき文字列'],
];
const words = (process.env.PRECHECK_WORDS || '').split(',').map((s) => s.trim()).filter(Boolean);
const TEXT_EXT = /\.(gs|js|json|md|txt|html|example|yml|yaml)$|^\.claspignore$|^\.gitignore$/;
for (const f of files) {
  if (!TEXT_EXT.test(path.basename(f))) continue;
  if (rel(f) === path.join('core', 'manifest.json')) continue; // sha256 は長い16進文字列（鍵ではない）
  const isDev = rel(f).startsWith('dev' + path.sep);
  const text = fs.readFileSync(f, 'utf8');
  text.split('\n').forEach((line, i) => {
    for (const [re, label] of PATTERNS) {
      if (isDev && (label.startsWith('長い') || label.startsWith('Google の ID'))) continue; // テスト用ダミーは除外
      if (rel(f) === path.join('tools', 'precheck_public.js')) continue; // このファイル自身の検査パターン
      if (re.test(line)) errors.push(`${rel(f)}:${i + 1} ${label}: ${line.trim().slice(0, 80)}`);
    }
    for (const w of words) if (line.toLowerCase().includes(w.toLowerCase())) errors.push(`${rel(f)}:${i + 1} 指定の語「${w}」が含まれます`);
  });
}

// 3. manifest が最新か
try {
  const cur = fs.readFileSync(path.join(ROOT, 'core', 'manifest.json'), 'utf8');
  if (cur !== serialize(build())) errors.push('core/manifest.json が最新ではありません → node tools/gen_manifest.js');
} catch (e) {
  errors.push('core/manifest.json を確認できません: ' + e.message);
}

// 4. ローダーの取得先
const loader = fs.readFileSync(path.join(ROOT, 'Loader.gs'), 'utf8');
const m = /var LOADER_DEFAULT_BASE_URL = '([^']*)'/.exec(loader);
if (!m) errors.push('Loader.gs に LOADER_DEFAULT_BASE_URL がありません');
else if (m[1].includes('YOUR_GITHUB_USER')) (release ? errors : warns).push('Loader.gs の LOADER_DEFAULT_BASE_URL が未設定（YOUR_GITHUB_USER のまま）。購入者に配るテンプレートでは自分のリポジトリのURLにしてください');
else if (!/^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[^/]+\/.*core\/$/.test(m[1])) warns.push('LOADER_DEFAULT_BASE_URL が raw.githubusercontent.com の core/ を指していません: ' + m[1]);

// 5. 親ディレクトリ（リポジトリのルート）に個人データがある場合の注意
const parent = path.join(ROOT, '..');
const personal = ['account_profile.txt', 'posted_history.json', 'generated_settings.json', 'generated_settings.prev.json'].filter((n) => fs.existsSync(path.join(parent, n)));
if (personal.length) warns.push(`親ディレクトリに個人データがあります（${personal.join(', ')}）。リポジトリのルートごと公開せず、gas_version/ の中身だけを Public リポジトリに置いてください`);

for (const w of warns) console.log('⚠ ' + w);
for (const e of errors) console.log('✖ ' + e);
if (errors.length) { console.log(`\n${errors.length} 件の問題があります。公開前に直してください。`); process.exit(1); }
console.log(`✔ 公開前チェックOK（${files.length} ファイルを検査${warns.length ? '、警告 ' + warns.length + ' 件' : ''}）`);
