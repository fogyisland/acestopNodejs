#!/usr/bin/env bash
# 预下载 Python 推理服务需要的东西：portable Python、依赖（uv 缓存）与模型文件
#
# 用法：
#   ./scripts/prefetch-python-backend.sh                     # 下载到 .acestep-py/prefetch
#   ./scripts/prefetch-python-backend.sh --dir /data/prefetch
#   ./scripts/prefetch-python-backend.sh --models turbo,lm0.6b
#   ./scripts/prefetch-python-backend.sh --package acestep-prefetch.tar.gz
#
# 产物：
#   <dir>/python/     portable Python 发行版（目标机器不需要预装 Python）
#   <dir>/uv-cache/   所有 Python 依赖的 wheel 缓存（离线安装用）
#   <dir>/models/     模型文件（turbo / 0.6B 语言模型）
#
# 目标机器上离线安装：
#   ./scripts/setup-python-backend.sh --offline \
#     --cache-dir <dir>/uv-cache --python-dir <dir>/python --models-dir <dir>/models

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
WORK_DIR="${ROOT_DIR}/.acestep-py"
REPO_DIR="${WORK_DIR}/ACE-Step-1.5"
UPSTREAM="https://github.com/ACE-Step/ACE-Step-1.5.git"
PYTHON_VERSION="3.12"

PREFETCH_DIR="${WORK_DIR}/prefetch"
MODELS="turbo,lm0.6b"
PACKAGE=""
SKIP_DEPS="false"
SKIP_MODELS="false"

usage() {
  cat <<'EOF'
用法：./scripts/prefetch-python-backend.sh [选项]

  --dir <目录>         预下载目录（默认 .acestep-py/prefetch）
  --models <列表>      要预下载的模型：turbo,lm0.6b（默认两个都要）
  --skip-deps         不预下载 Python 依赖
  --skip-models       不预下载模型
  --package <文件>    额外打一个 tar.gz 包，便于拷贝到离线机器
  -h, --help          显示本帮助
EOF
}

for arg in "$@"; do
  case "$arg" in
    --dir) PREFETCH_DIR="$2"; shift 2 ;;
    --models) MODELS="$2"; shift 2 ;;
    --package) PACKAGE="$2"; shift 2 ;;
    --skip-deps) SKIP_DEPS="true"; shift ;;
    --skip-models) SKIP_MODELS="true"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数：$arg" >&2; usage; exit 1 ;;
  esac
done

CACHE_DIR="${PREFETCH_DIR}/uv-cache"
PYTHON_DIR="${PREFETCH_DIR}/python"
MODELS_DIR="${PREFETCH_DIR}/models"

echo "==> 预下载目录：${PREFETCH_DIR}"
mkdir -p "$CACHE_DIR" "$PYTHON_DIR" "$MODELS_DIR"
export UV_CACHE_DIR="$CACHE_DIR"

echo "==> 检查 uv"
if ! command -v uv >/dev/null 2>&1; then
  echo "错误：没有找到 uv。安装：https://docs.astral.sh/uv/getting-started/installation/" >&2
  exit 1
fi
uv --version

# portable Python：目标机器上不需要预装 Python，这里先把独立发行版备好
echo "==> 预下载 portable Python ${PYTHON_VERSION}"
uv python install --install-dir "$PYTHON_DIR" "$PYTHON_VERSION"
echo "    Python 大小：$(du -sh "$PYTHON_DIR" | cut -f1)"

if [[ ! -d "$REPO_DIR/.git" ]]; then
  echo "==> 克隆官方仓库"
  mkdir -p "$WORK_DIR"
  git clone --depth 1 "$UPSTREAM" "$REPO_DIR"
fi

cd "$REPO_DIR"

if [[ "$SKIP_DEPS" != "true" ]]; then
  echo "==> 预下载 Python 依赖（uv sync，wheel 会留在缓存里）"
  uv sync --python "$PYTHON_VERSION"
  echo "    缓存大小：$(du -sh "$CACHE_DIR" | cut -f1)"
fi

if [[ "$SKIP_MODELS" != "true" ]]; then
  if [[ "$MODELS" == *turbo* ]]; then
    echo "==> 预下载 DiT 模型（acestep-v15-turbo）"
    uv run acestep-download --dir "$MODELS_DIR"
  fi
  if [[ "$MODELS" == *lm0.6b* ]]; then
    echo "==> 预下载语言模型（acestep-5Hz-lm-0.6B）"
    uv run acestep-download --model acestep-5Hz-lm-0.6B --dir "$MODELS_DIR"
  fi
  echo "    模型大小：$(du -sh "$MODELS_DIR" | cut -f1)"
fi

if [[ -n "$PACKAGE" ]]; then
  echo "==> 打包：${PACKAGE}"
  tar -czf "$PACKAGE" -C "$(dirname "$PREFETCH_DIR")" "$(basename "$PREFETCH_DIR")"
  echo "    包大小：$(du -h "$PACKAGE" | cut -f1)"
fi

cat <<EOF

预下载完成。

  目录        $PREFETCH_DIR
  依赖缓存    $CACHE_DIR
  Python      $PYTHON_DIR
  模型        $MODELS_DIR

拷到目标机器后离线安装：
  ./scripts/setup-python-backend.sh --offline \\
    --cache-dir "$CACHE_DIR" \\
    --python-dir "$PYTHON_DIR" \\
    --models-dir "$MODELS_DIR"
EOF
