#!/usr/bin/env bash
# push 前の一括確認: manifest を作り直す → テスト → 公開前チェック。すべて通ったら push してよい。
#   使い方: gas_version/ で  bash tools/release_check.sh   （配布用テンプレートを作るときは --release を付ける）
set -euo pipefail
cd "$(dirname "$0")/.."
node tools/gen_manifest.js
node dev/test_with_mocks.js
node tools/precheck_public.js "$@"
echo
echo "OK: git add -A && git commit && git push で反映できます。"
