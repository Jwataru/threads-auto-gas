#!/usr/bin/env node
'use strict';
/**
 * core/manifest.json を生成する（ローダーが取得・検証に使う目録）。
 *   node tools/gen_manifest.js          … manifest.json を作り直す
 *   node tools/gen_manifest.js --check  … 最新かどうかだけ確認（古ければ終了コード1）
 * ★ core/ の .gs を編集したら、GitHub に push する前に必ず実行すること（忘れるとローダーは新しい本体を取り込まず、キャッシュで動き続ける）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CORE_DIR = path.join(__dirname, '..', 'core');
// 連結して評価する順（順序に依存しない作りだが、読みやすさのため固定）。ここに無いファイルは最後にアルファベット順
const PREFERRED = ['Version', 'Entry', 'Config', 'Utils', 'Http', 'Sheets', 'Prompts', 'Products', 'History', 'Endings', 'Generator', 'Poster', 'Main', 'Menu'];

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function build(coreDir = CORE_DIR) {
  const names = fs.readdirSync(coreDir).filter((f) => f.endsWith('.gs'));
  const rank = (n) => { const i = PREFERRED.indexOf(n.replace(/\.gs$/, '')); return i === -1 ? 1000 : i; };
  names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const files = names.map((name) => {
    const buf = fs.readFileSync(path.join(coreDir, name));
    if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) throw new Error(`${name}: BOM があります（UTF-8 BOM なしで保存してください）`);
    if (buf.includes(13)) throw new Error(`${name}: 改行が CRLF です（LF にしてください。ハッシュが一致しなくなります）`);
    if (!/^[A-Za-z0-9_]+\.gs$/.test(name)) throw new Error(`${name}: ファイル名は英数字と _ だけにしてください`);
    return { name, bytes: buf.length, sha256: sha256(buf) };
  });
  const version = fs.readFileSync(path.join(coreDir, 'Version.gs'), 'utf8');
  const pick = (re, label) => { const m = re.exec(version); if (!m) throw new Error(`Version.gs から ${label} を読み取れません`); return m[1]; };
  return {
    format: 1,
    coreVersion: pick(/var TOOL_VERSION = '([0-9.]+)'/, 'TOOL_VERSION'),
    schemaVersion: Number(pick(/var SCHEMA_VERSION = ([0-9]+)/, 'SCHEMA_VERSION')),
    loaderMin: pick(/var REQUIRED_LOADER_VERSION = '([0-9.]+)'/, 'REQUIRED_LOADER_VERSION'),
    hash: sha256(files.map((f) => `${f.name}:${f.sha256}`).join('\n')),
    files,
  };
}

function serialize(m) { return JSON.stringify(m, null, 2) + '\n'; }

if (require.main === module) {
  const target = path.join(CORE_DIR, 'manifest.json');
  const next = serialize(build());
  if (process.argv.includes('--check')) {
    const cur = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
    if (cur !== next) { console.error('✖ core/manifest.json が最新ではありません。`node tools/gen_manifest.js` を実行してください'); process.exit(1); }
    console.log('✔ core/manifest.json は最新です');
  } else {
    fs.writeFileSync(target, next);
    const m = JSON.parse(next);
    console.log(`manifest.json を更新しました: 本体 v${m.coreVersion} / schema ${m.schemaVersion} / loaderMin ${m.loaderMin} / ${m.files.length} ファイル / hash ${m.hash.slice(0, 8)}`);
  }
}
module.exports = { build, serialize };
