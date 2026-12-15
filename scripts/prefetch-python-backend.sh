#!/usr/bin/env bash
# 预下载 Python 推理服务需要的东西：uv、portable Python、依赖（uv 缓存）与模型文件
#
# 用法：
#   ./scripts/prefetch-python-backend.sh                     # 下载到 .acestep-py/prefetch
#   ./scripts/prefetch-python-backend.sh --dir /data/prefetch
#   ./scripts/prefetch-python-backend.sh --models turbo,lm0.6b
#   ./scripts/prefetch-python-backend.sh --package acestep-prefetch.tar.gz
#
# 产物：
#   <dir>/uv/          uv 独立可执行文件（目标机器不需要预装 uv）
#   <dir>/python/      portable Python 发行版（目标机器不需要预装 Python）
#   <dir>/uv-cache/    所有 Python 依赖的 wheel 缓存（离线安装用）
#   <dir>/models/      模型文件（turbo / 0.6B 语言模型）
#
# 目标机器上离线安装：
#   ./scripts/setup-python-backend.sh --offline \
#     --uv-dir <dir>/uv --cache-dir <dir>/uv-cache \
#     --python-dir <dir>/python --models-dir <dir>/models

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
WORK_DIR="${ROOT_DIR}/.acestep-py"
REPO_DIR="${WORK_DIR}/ACE-Step-1.5"
UPSTREAM="https://github.com/ACE-Step/ACE-Step-1.5.git"
PYTHON_VERSION="3.12"

PREFETCH_DIR="${WORK_DIR}/prefetch"
MODELS="turbo,lm0.6b"
UV_VERSION="0.10.9"
PACKAGE=""
SKIP_DEPS="false"
SKIP_MODELS="false"

usage() {
  cat <<'EOF'
用法：./scripts/prefetch-python-backend.sh [选项]

  --dir <目录>         预下载目录（默认 .acestep-py/prefetch）
  --models <列表>      要预下载的模型：turbo,lm0.6b（默认两个都要）
  --uv-version <版本>  要下载的 uv 版本（默认 0.10.9）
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
    --uv-version) UV_VERSION="$2"; shift 2 ;;
    --package) PACKAGE="$2"; shift 2 ;;
    --skip-deps) SKIP_DEPS="true"; shift ;;
    --skip-models) SKIP_MODELS="true"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数：$arg" >&2; usage; exit 1 ;;
  esac
done

CACHE_DIR="${PREFETCH_DIR}/uv-cache"
UV_DIR="${PREFETCH_DIR}/uv"
PYTHON_DIR="${PREFETCH_DIR}/python"
MODELS_DIR="${PREFETCH_DIR}/models"
NODE_DIR="${PREFETCH_DIR}/node"

echo "==> 预下载目录：${PREFETCH_DIR}"
mkdir -p "$CACHE_DIR" "$UV_DIR" "$PYTHON_DIR" "$MODELS_DIR" "$NODE_DIR"
export UV_CACHE_DIR="$CACHE_DIR"
export UV_PYTHON_INSTALL_DIR="$PYTHON_DIR"
export UV_PYTHON_PREFERENCE="only-managed"

# portable Node：目标机器上没装 Node 也能用，直接调 setup-node 脚本复用同一份逻辑
echo "==> 预下载 portable Node 到 ${NODE_DIR}"
"$SCRIPT_DIR/setup-node.sh" --dir "$NODE_DIR"

# 当前平台对应的 uv 发行包名
uv_asset_name() {
  local arch="x86_64"
  case "$(uname -m)" in
    arm64|aarch64) arch="aarch64" ;;
  esac
  case "$(uname -s)" in
    Darwin) echo "uv-${arch}-apple-darwin.tar.gz" ;;
    *) echo "uv-${arch}-unknown-linux-gnu.tar.gz" ;;
  esac
}

# 准备项目内的 uv：已有就用，没有就下载解压
install_project_uv() {
  local dir="$1" version="$2" target asset url tmp extract_dir uv_file uvx_file
  target="${dir}/uv"
  if [[ -x "$target" ]]; then
    echo "$target"
    return 0
  fi

  asset="$(uv_asset_name)"
  url="https://github.com/astral-sh/uv/releases/download/${version}/${asset}"
  tmp="$(mktemp -d)"
  extract_dir="${tmp}/x"
  mkdir -p "$extract_dir"

  echo "    下载 uv $version（${asset}，约 22 MB）"
  if ! curl -fsSL --retry 3 -o "${tmp}/uv.tar.gz" "$url"; then
    rm -rf "$tmp"
    return 1
  fi
  tar -xzf "${tmp}/uv.tar.gz" -C "$extract_dir"

  uv_file="$(find "$extract_dir" -type f -name uv | head -n 1)"
  if [[ -z "$uv_file" ]]; then
    rm -rf "$tmp"
    return 1
  fi
  mkdir -p "$dir"
  cp "$uv_file" "$target"
  chmod +x "$target"
  uvx_file="$(find "$extract_dir" -type f -name uvx | head -n 1)"
  if [[ -n "$uvx_file" ]]; then
    cp "$uvx_file" "${dir}/uvx"
    chmod +x "${dir}/uvx"
  fi
  rm -rf "$tmp"
  echo "$target"
}

echo "==> 预下载 uv ${UV_VERSION} 到 ${UV_DIR}"
UV_EXE="$(install_project_uv "$UV_DIR" "$UV_VERSION")"
if [[ -z "$UV_EXE" ]]; then
  echo "错误：uv 下载失败" >&2
  exit 1
fi
"$UV_EXE" --version

echo "==> 预下载 portable Python ${PYTHON_VERSION}"
"$UV_EXE" python install --install-dir "$PYTHON_DIR" "$PYTHON_VERSION"
echo "    Python 大小：$(du -sh "$PYTHON_DIR" | cut -f1)"

if [[ ! -d "$REPO_DIR/.git" ]]; then
  echo "==> 克隆官方仓库"
  mkdir -p "$WORK_DIR"
  git clone --depth 1 "$UPSTREAM" "$REPO_DIR"
fi

cd "$REPO_DIR"

if [[ "$SKIP_DEPS" != "true" ]]; then
  echo "==> 预下载 Python 依赖（uv sync --frozen，wheel 会留在缓存里）"
  # --frozen：直接按上游锁文件装，不重新解析
  # （上游的锁只给 Python 3.11 钉了 flash-attn，重新解析会去拉 240 MB 的 wheel）
  "$UV_EXE" sync --frozen --python "$PYTHON_VERSION"
  echo "    缓存大小：$(du -sh "$CACHE_DIR" | cut -f1)"
fi

if [[ "$SKIP_MODELS" != "true" ]]; then
  if [[ "$MODELS" == *turbo* ]]; then
    echo "==> 预下载 DiT 模型（acestep-v15-turbo）"
    "$UV_EXE" run acestep-download --dir "$MODELS_DIR"
  fi
  if [[ "$MODELS" == *lm0.6b* ]]; then
    echo "==> 预下载语言模型（acestep-5Hz-lm-0.6B）"
    "$UV_EXE" run acestep-download --model acestep-5Hz-lm-0.6B --dir "$MODELS_DIR"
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
  Node        $NODE_DIR
  uv          $UV_DIR
  依赖缓存    $CACHE_DIR
  Python      $PYTHON_DIR
  模型        $MODELS_DIR

拷到目标机器后离线安装：
  ./scripts/setup-python-backend.sh --offline \\
    --uv-dir "$UV_DIR" \\
    --cache-dir "$CACHE_DIR" \\
    --python-dir "$PYTHON_DIR" \\
    --models-dir "$MODELS_DIR"
  （Node 直接把 $NODE_DIR 整个拷成 .acestep-node）
EOF
