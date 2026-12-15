#!/usr/bin/env bash
# ACE-Step 1.5 Node.js 平台 · 一键安装 / 启动脚本（Linux / macOS）
#
# 用法：
#   ./scripts/install.sh --port 3001 --backend cpp --cpp-port 18080
#   ./scripts/install.sh --help
#
# 脚本做的事：准备 Node → 安装依赖 → 生成 .env（端口可配）→ 构建 → 启动平台。
#
# Node.js 优先用项目里的 portable 版本（.acestep-node，scripts/setup-node.sh 下载的），
# 没有才用系统 PATH 里的；系统里也没有就自动下一份到项目目录里。
#
# 加 --setup-backend 时，会顺便调 scripts/setup-python-backend.sh 把 Python 推理服务
# 也装好（uv + portable Python + 依赖 + 模型），机器上不需要预装 Python，也不需要 CUDA Toolkit。

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

PORT="3001"
HOST="127.0.0.1"
BACKEND="python"
CPP_PORT="18080"
PYTHON_PORT="8001"
DATA_DIR="./data"
PREFIX="$ROOT_DIR"
SKIP_INSTALL="false"
SKIP_BUILD="false"
NO_START="false"
WITH_VERIFY="false"
SETUP_BACKEND="false"
SETUP_NODE="false"
NODE_VERSION="22.24.0"

usage() {
  cat <<'EOF'
用法：./scripts/install.sh [选项]

  --prefix <目录>        安装目录（默认：脚本所在的项目目录）
  --port <端口>          平台监听端口（默认 3001）
  --host <地址>          平台监听地址（默认 127.0.0.1）
  --backend <cpp|python> 推理后端（默认 python）
  --cpp-port <端口>      C++ 推理服务端口（默认 18080）
  --python-port <端口>   Python 推理服务端口（默认 8001）
  --data-dir <目录>      数据目录（默认 ./data）
  --skip-install         跳过 npm ci
  --skip-build           跳过 npm run build
  --with-verify          安装后跑一次 npm run verify
  --setup-backend        顺便把 Python 推理服务也装好（下载约 19 GB）
  --setup-node           强制用项目内的 portable Node（重新下载一份）
  --node-version <版本>  portable Node 的版本（默认 22.24.0）
  --no-start             只安装不启动
  -h, --help             显示本帮助

示例：
  ./scripts/install.sh --port 8080 --backend python --python-port 9001
  ./scripts/install.sh --backend python --setup-backend
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --prefix) PREFIX="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --host) HOST="$2"; shift 2 ;;
    --backend) BACKEND="$2"; shift 2 ;;
    --cpp-port) CPP_PORT="$2"; shift 2 ;;
    --python-port) PYTHON_PORT="$2"; shift 2 ;;
    --data-dir) DATA_DIR="$2"; shift 2 ;;
    --skip-install) SKIP_INSTALL="true"; shift ;;
    --skip-build) SKIP_BUILD="true"; shift ;;
    --with-verify) WITH_VERIFY="true"; shift ;;
    --setup-backend) SETUP_BACKEND="true"; shift ;;
    --setup-node) SETUP_NODE="true"; shift ;;
    --node-version) NODE_VERSION="$2"; shift 2 ;;
    --no-start) NO_START="true"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数：$1" >&2; usage; exit 1 ;;
  esac
done

if [[ "$BACKEND" != "cpp" && "$BACKEND" != "python" ]]; then
  echo "错误：--backend 只能是 cpp 或 python" >&2
  exit 1
fi

cd "$PREFIX"

# ---------------------------------------------------------------------------
# Node.js：项目内的 portable 版本优先，其次系统
# ---------------------------------------------------------------------------
resolve_node() {
  local root="$1"
  if [[ -x "${root}/.acestep-node/bin/node" ]]; then
    echo "${root}/.acestep-node/bin/node|${root}/.acestep-node/bin/npm|项目内 portable"
    return 0
  fi
  if [[ -x "${root}/.acestep-node/node.exe" ]]; then
    echo "${root}/.acestep-node/node.exe|${root}/.acestep-node/npm.cmd|项目内 portable"
    return 0
  fi
  local system_node
  system_node="$(command -v node || true)"
  if [[ -n "$system_node" ]]; then
    echo "${system_node}|$(dirname "$system_node")/npm|系统安装"
    return 0
  fi
  return 1
}

echo "==> 准备 Node.js"
if ! NODE_INFO="$(resolve_node "$PREFIX")"; then
  echo "    系统里没有 Node.js，下一份 portable 版本到项目目录"
  "$SCRIPT_DIR/setup-node.sh" --version "$NODE_VERSION"
  NODE_INFO="$(resolve_node "$PREFIX")"
elif [[ "$SETUP_NODE" == "true" ]]; then
  # 明确要求用项目内的：强制刷新一份
  "$SCRIPT_DIR/setup-node.sh" --version "$NODE_VERSION" --force
  NODE_INFO="$(resolve_node "$PREFIX")"
fi

if [[ -z "${NODE_INFO:-}" ]]; then
  echo "错误：Node.js 准备失败" >&2
  exit 1
fi
NODE_BIN="${NODE_INFO%%|*}"
REST="${NODE_INFO#*|}"
NPM_BIN="${REST%%|*}"
NODE_KIND="${REST#*|}"

NODE_VERSION_TEXT="$("$NODE_BIN" -v)"
NODE_MAJOR="$(echo "$NODE_VERSION_TEXT" | sed 's/^v//' | cut -d. -f1)"
NODE_MINOR="$(echo "$NODE_VERSION_TEXT" | sed 's/^v//' | cut -d. -f2)"
if [[ "$NODE_MAJOR" -lt 22 || ( "$NODE_MAJOR" -eq 22 && "$NODE_MINOR" -lt 12 ) ]]; then
  echo "错误：Node.js 版本过低（$NODE_VERSION_TEXT），需要 22.12 以上" >&2
  exit 1
fi
echo "    Node.js $NODE_VERSION_TEXT（$NODE_KIND：$NODE_BIN）"

# npm 脚本里的 node 是从 PATH 解析的，npm 自己不会把它所在目录加进去。
# 用 portable 版本时把目录放到 PATH 最前面，
# 保证「系统里没装 node」的机器上构建和启动都用项目内这一份。
if [[ "$NODE_KIND" == "项目内 portable" ]]; then
  export PATH="$(dirname "$NODE_BIN"):$PATH"
fi

if [[ "$SKIP_INSTALL" != "true" ]]; then
  echo "==> 安装依赖（npm ci）"
  "$NPM_BIN" ci --no-audit --no-fund
else
  echo "==> 跳过依赖安装"
fi

if [[ "$SETUP_BACKEND" == "true" ]]; then
  if [[ "$BACKEND" != "python" ]]; then
    echo ''
    echo '注意：--setup-backend 只对 Python 后端有效，当前选的是 cpp，已跳过。'
  else
    echo ''
    echo '==> 准备 Python 推理服务（项目内 uv + portable Python + 依赖 + 模型）'
    echo '    这一步会下载约 19 GB（uv 22 MB + Python 60 MB + 依赖 8 GB + 模型 11 GB）'
    echo '    机器上不需要预装 Python，也不需要预装 uv。'
    if ! "$SCRIPT_DIR/setup-python-backend.sh"; then
      echo 'Python 推理服务准备失败，平台仍可安装，但推理后端需要手动处理。' >&2
    fi
  fi
fi

echo "==> 生成配置文件 .env"
# uv 优先用项目内那份（环境准备时下载的），系统里没装 uv 也能用
UV_COMMAND=""
if [[ -x "$PREFIX/.acestep-py/uv/uv" ]]; then
  UV_COMMAND="$PREFIX/.acestep-py/uv/uv"
elif command -v uv >/dev/null 2>&1; then
  UV_COMMAND="$(command -v uv)"
fi

ENV_ARGS=(
  --out .env
  --template .env.example
  --port "$PORT"
  --host "$HOST"
  --backend "$BACKEND"
  --cpp-port "$CPP_PORT"
  --python-port "$PYTHON_PORT"
  --data-dir "$DATA_DIR"
)
# 托管模式只在「装了推理环境」时打开：平台自己拉起 acestep-api，整套一条命令跑起来
if [[ "$SETUP_BACKEND" == "true" && "$BACKEND" == "python" ]]; then
  ENV_ARGS+=(--python-managed true)
fi
if [[ -n "$UV_COMMAND" ]]; then
  ENV_ARGS+=(--python-command "$UV_COMMAND")
fi

"$NODE_BIN" scripts/write-env.mjs "${ENV_ARGS[@]}"

if [[ "$WITH_VERIFY" == "true" ]]; then
  echo "==> 质量门禁（npm run verify）"
  "$NPM_BIN" run verify
fi

if [[ "$SKIP_BUILD" != "true" ]]; then
  echo "==> 构建（npm run build）"
  "$NPM_BIN" run build
else
  echo "==> 跳过构建"
fi

mkdir -p "$DATA_DIR"

if [[ "$BACKEND" == "cpp" ]]; then
  if [[ -z "$(grep -E '^CPP_SERVER_BIN=.+' .env | cut -d= -f2-)" ]]; then
    cat <<'EOF'

注意：选择了 C++ 后端，但 .env 里没有配置 CPP_SERVER_BIN 和三个模型文件，
平台启动时会拒绝运行。请按 docs/DEPLOY_ACESTEP_CPP.md 准备 ace-server 与 GGUF 模型后重新启动。
EOF
  fi
fi

cat <<EOF

安装完成。

  平台地址   http://$HOST:$PORT
  推理后端   $BACKEND
  Node.js    $NODE_BIN
  数据目录   $DATA_DIR
  配置文件   $PREFIX/.env

启动：$PREFIX/scripts/start-platform.sh
     （或 cd $PREFIX && npm start，前提是 PATH 里有 node）
EOF

if [[ "$NO_START" == "true" ]]; then
  exit 0
fi

echo "==> 启动平台"
exec "$NPM_BIN" start
