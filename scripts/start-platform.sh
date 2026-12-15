#!/usr/bin/env bash
# 用项目内的 portable Node.js 启动平台。
#
# 优先用 .acestep-node 里那份 Node（环境准备时下载的），
# 没有才退回系统 PATH 里的 node。
#
# 用法：
#   ./scripts/start-platform.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

NODE=""
for candidate in "${ROOT_DIR}/.acestep-node/bin/node" "${ROOT_DIR}/.acestep-node/node.exe"; do
  if [[ -x "$candidate" ]]; then
    NODE="$candidate"
    break
  fi
done
if [[ -z "$NODE" ]]; then
  NODE="$(command -v node || true)"
fi
if [[ -z "$NODE" ]]; then
  echo "错误：没有找到 Node.js。" >&2
  echo "  可以先跑一次：./scripts/setup-node.sh" >&2
  exit 1
fi

ENTRY="${ROOT_DIR}/server/dist/index.js"
if [[ ! -f "$ENTRY" ]]; then
  echo "错误：找不到构建产物 $ENTRY" >&2
  echo "  先构建：npm run build" >&2
  exit 1
fi

echo "用 Node $("$NODE" -v)（$NODE）启动平台…"
cd "${ROOT_DIR}/server"
exec "$NODE" dist/index.js
