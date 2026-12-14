#!/usr/bin/env bash
# 在项目目录里准备官方 Python 推理服务（acestep-api）
#
# 用法：
#   ./scripts/setup-python-backend.sh                          # 全新安装（联网）
#   ./scripts/setup-python-backend.sh --update                 # 只更新代码并重新装依赖
#   ./scripts/setup-python-backend.sh --offline \
#       --cache-dir  .acestep-py/prefetch/uv-cache \
#       --python-dir .acestep-py/prefetch/python \
#       --models-dir .acestep-py/prefetch/models              # 离线安装
#
# 做五件事：克隆官方仓库 → 装 portable Python → 装依赖（uv）→ 准备模型 → 写好 .env
# 完成后用
#   cd .acestep-py/ACE-Step-1.5 && uv run acestep-api
# 启动服务。
#
# portable Python：uv 下载的独立 CPython 发行版，装在 .acestep-py/python 下，
# 不需要机器上预装 Python，虚拟环境的 base_prefix 也指向它。
#
# 离线安装的依赖、portable Python 与模型可以用 scripts/prefetch-python-backend.sh 预先下载。

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
WORK_DIR="${ROOT_DIR}/.acestep-py"
REPO_DIR="${WORK_DIR}/ACE-Step-1.5"
UPSTREAM="https://github.com/ACE-Step/ACE-Step-1.5.git"
PYTHON_VERSION="3.12"
LM_MODEL="acestep-5Hz-lm-0.6B"

UPDATE_ONLY="false"
OFFLINE="false"
CACHE_DIR="${WORK_DIR}/uv-cache"
PYTHON_DIR="${WORK_DIR}/python"
MODELS_DIR=""
SKIP_MODELS="false"

usage() {
  cat <<'EOF'
用法：./scripts/setup-python-backend.sh [选项]

  --update                只更新官方仓库代码
  --offline               离线安装：不联网，依赖用本地 uv 缓存，Python 用本地 portable 发行版，模型用本地目录
  --cache-dir <目录>      uv 缓存目录（默认 .acestep-py/uv-cache）
  --python-dir <目录>     portable Python 目录（默认 .acestep-py/python）
  --models-dir <目录>     模型目录（离线安装时从这里复制）
  --skip-models           不准备模型
  -h, --help              显示本帮助
EOF
}

for arg in "$@"; do
  case "$arg" in
    --update) UPDATE_ONLY="true"; shift ;;
    --offline) OFFLINE="true"; shift ;;
    --cache-dir) CACHE_DIR="$2"; shift 2 ;;
    --python-dir) PYTHON_DIR="$2"; shift 2 ;;
    --models-dir) MODELS_DIR="$2"; shift 2 ;;
    --skip-models) SKIP_MODELS="true"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数：$arg" >&2; usage; exit 1 ;;
  esac
done

export UV_CACHE_DIR="$CACHE_DIR"

# 在目录里找 uv 装出来的 portable Python（只认带补丁号的真实目录，
# 跳过 cpython-3.12 这种指向它的软链接）
find_portable_python() {
  local dir="$1"
  [[ -d "$dir" ]] || return 1
  local candidate
  for candidate in "$dir"/cpython-3.12.*/; do
    [[ -d "$candidate" ]] || continue
    if [[ -x "${candidate}bin/python3" ]]; then
      echo "${candidate}bin/python3"
      return 0
    fi
  done
  return 1
}

echo "==> 检查 uv"
if ! command -v uv >/dev/null 2>&1; then
  echo "错误：没有找到 uv。安装：https://docs.astral.sh/uv/getting-started/installation/" >&2
  exit 1
fi
uv --version

# ---------------------------------------------------------------------------
# 1. portable Python
# ---------------------------------------------------------------------------
if ! PORTABLE_PYTHON="$(find_portable_python "$PYTHON_DIR")"; then
  if [[ "$OFFLINE" == "true" ]]; then
    echo "错误：离线安装需要 --python-dir 指向已备好的 portable Python 目录（当前：$PYTHON_DIR）" >&2
    echo "      预下载目录里应该有 python 子目录，把它整个拷过来即可。" >&2
    exit 1
  fi
  echo "==> 安装 portable Python $PYTHON_VERSION 到 $PYTHON_DIR"
  mkdir -p "$PYTHON_DIR"
  uv python install --install-dir "$PYTHON_DIR" "$PYTHON_VERSION"
  if ! PORTABLE_PYTHON="$(find_portable_python "$PYTHON_DIR")"; then
    echo "错误：portable Python 安装后在 $PYTHON_DIR 里找不到解释器" >&2
    exit 1
  fi
fi
echo "==> portable Python：$PORTABLE_PYTHON"

if [[ "$UPDATE_ONLY" == "true" ]]; then
  echo "==> 更新官方仓库"
  cd "$REPO_DIR"
  git pull --ff-only
else
  echo "==> 克隆官方仓库到 ${REPO_DIR}"
  mkdir -p "$WORK_DIR"
  if [[ -d "$REPO_DIR/.git" ]]; then
    echo "    已存在，先拉取最新代码"
    cd "$REPO_DIR" && git pull --ff-only
  else
    git clone --depth 1 "$UPSTREAM" "$REPO_DIR"
  fi
fi

cd "$REPO_DIR"

# 把 uv 的解析环境锁到本机平台 + Python 3.12，
# 否则 uv 会为 3.11 分支去拉另一个平台的预编译 wheel
PLATFORM_TAG="linux"
if [[ "$(uname -s)" == "Darwin" ]]; then PLATFORM_TAG="darwin"; fi
EXPECTED="environments = [\"sys_platform == '${PLATFORM_TAG}' and python_version == '3.12'\"]"
if ! grep -qF "$EXPECTED" pyproject.toml; then
  echo "==> 锁定 uv 解析环境（${PLATFORM_TAG} + Python 3.12）"
  python3 - "$EXPECTED" <<'PY' || true
import sys
from pathlib import Path

expected = sys.argv[1]
path = Path("pyproject.toml")
text = path.read_text(encoding="utf-8")
marker = "[tool.uv.sources]"
addition = expected + "\n\n" + marker
if "environments = [" not in text:
    text = text.replace(marker, addition, 1)
    path.write_text(text, encoding="utf-8")
    print("已写入 environments")
PY
fi

echo "==> 安装依赖（uv sync）"
if [[ "$OFFLINE" == "true" ]]; then
  if [[ ! -d "$CACHE_DIR" ]]; then
    echo "错误：离线安装需要 --cache-dir 指向已有的 uv 缓存（当前：$CACHE_DIR）" >&2
    exit 1
  fi
  uv sync --offline --python "$PORTABLE_PYTHON"
else
  uv sync --python "$PORTABLE_PYTHON"
fi

if [[ "$SKIP_MODELS" != "true" ]]; then
  CHECKPOINT_DIR="$(pwd)/checkpoints"
  if [[ -n "$MODELS_DIR" && -d "$MODELS_DIR" ]]; then
    echo "==> 从本地复制模型：${MODELS_DIR}"
    mkdir -p "$CHECKPOINT_DIR"
    cp -r "$MODELS_DIR"/. "$CHECKPOINT_DIR"/
  elif [[ "$OFFLINE" == "true" ]]; then
    echo "错误：离线安装需要 --models-dir 指向已有的模型目录" >&2
    exit 1
  else
    echo "==> 下载模型（turbo + $LM_MODEL）"
    mkdir -p "$CHECKPOINT_DIR"
    uv run acestep-download --dir "$CHECKPOINT_DIR"
    uv run acestep-download --model "$LM_MODEL" --dir "$CHECKPOINT_DIR"
  fi
fi

echo "==> 写入 .env"
ENV_TEMPLATE="${ROOT_DIR}/config/acestep-api.env.example"
if [[ -f .env ]]; then
  echo "    .env 已存在，保留原配置"
else
  cp "$ENV_TEMPLATE" .env
  echo "    已从 $ENV_TEMPLATE 生成 .env"
fi

cat <<EOF

准备完成。

  portable Python  $PORTABLE_PYTHON
  源码目录         $REPO_DIR
  模型目录         $REPO_DIR/checkpoints
  配置文件         $REPO_DIR/.env

启动：
  cd $REPO_DIR && uv run acestep-api
  （或用 scripts/start-python-backend.ps1）

然后把平台 .env 里的 INFERENCE_BACKEND 设成 python，ACESTEP_BASE_URL 指向服务地址。

注意：虚拟环境记录了 portable Python 的绝对路径，安装后不要再移动项目目录；
      要换位置就换个新目录重新跑一次本脚本。
EOF
