#!/usr/bin/env bash
# 在项目目录里准备一份 portable Node.js（不依赖系统安装）
#
# 用法：
#   ./scripts/setup-node.sh
#   ./scripts/setup-node.sh --version 22.24.0
#   ./scripts/setup-node.sh --dir /data/node
#
# 从 nodejs.org 下载官方独立发行包并解压到 .acestep-node：
#
#   .acestep-node/
#   ├── bin/node        Linux / macOS
#   ├── bin/npm
#   └── lib/…
#
# 机器上没装 Node 也能跑：安装脚本会自动用这一份，
# npm 脚本里的 node 也解析到它（npm 会把自己所在目录放到 PATH 最前面）。

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

NODE_DIR="${ROOT_DIR}/.acestep-node"
NODE_VERSION="22.24.0"
FORCE="false"

usage() {
  cat <<'EOF'
用法：./scripts/setup-node.sh [选项]

  --dir <目录>         portable Node 目录（默认 .acestep-node）
  --version <版本>     Node 版本（默认 22.24.0）
  --force              已存在也重新下载
  -h, --help           显示本帮助
EOF
}

for arg in "$@"; do
  case "$arg" in
    --dir) NODE_DIR="$2"; shift 2 ;;
    --version) NODE_VERSION="$2"; shift 2 ;;
    --force) FORCE="true"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数：$arg" >&2; usage; exit 1 ;;
  esac
done

NODE_EXE="${NODE_DIR}/bin/node"

if [[ -x "$NODE_EXE" && "$FORCE" != "true" ]]; then
  echo "==> 已有 portable Node：$NODE_EXE（$("$NODE_EXE" -v)）"
  exit 0
fi

# 平台与架构对应的发行包名
case "$(uname -m)" in
  arm64|aarch64) arch="arm64" ;;
  *) arch="x64" ;;
esac
case "$(uname -s)" in
  Darwin) platform="darwin-${arch}" ;;
  *) platform="linux-${arch}" ;;
esac
archive_name="node-v${NODE_VERSION}-${platform}.tar.gz"
url="https://nodejs.org/dist/v${NODE_VERSION}/${archive_name}"

echo "==> 下载 portable Node v${NODE_VERSION}（${archive_name}，约 34 MB）"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
if ! curl -fsSL --retry 3 -o "${tmp}/node.tar.gz" "$url"; then
  echo "错误：下载失败：$url" >&2
  exit 1
fi
mkdir -p "${tmp}/x"
tar -xzf "${tmp}/node.tar.gz" -C "${tmp}/x"

inner="$(find "${tmp}/x" -maxdepth 1 -mindepth 1 -type d | head -n 1)"
if [[ -z "$inner" ]]; then
  echo "错误：压缩包结构不对" >&2
  exit 1
fi
rm -rf "$NODE_DIR"
mkdir -p "$NODE_DIR"
cp -a "${inner}/." "$NODE_DIR/"

if [[ ! -x "$NODE_EXE" ]]; then
  echo "错误：解压后没找到 $NODE_EXE" >&2
  exit 1
fi

echo ""
echo "准备完成。"
echo "  Node.js   $NODE_EXE（$("$NODE_EXE" -v)）"
echo "  目录      $NODE_DIR"
echo ""
echo "安装脚本会自动用这一份；手动启动平台可以用："
echo "  ./scripts/start-platform.sh"
