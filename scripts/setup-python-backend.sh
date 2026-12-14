#!/usr/bin/env bash
# 在项目目录里准备官方 Python 推理服务（acestep-api）
#
# 用法：
#   ./scripts/setup-python-backend.sh                 # 全新安装
#   ./scripts/setup-python-backend.sh --update        # 只更新代码并重新装依赖
#
# 做四件事：克隆官方仓库 → 装依赖（uv）→ 下载模型 → 写好 .env
# 完成后用 ./scripts/start-python-backend.ps1（Windows）或
#   cd .acestep-py/ACE-Step-1.5 && uv run acestep-api
# 启动服务。

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
WORK_DIR="${ROOT_DIR}/.acestep-py"
REPO_DIR="${WORK_DIR}/ACE-Step-1.5"
UPSTREAM="https://github.com/ACE-Step/ACE-Step-1.5.git"
PYTHON_VERSION="3.12"
LM_MODEL="acestep-5Hz-lm-0.6B"

UPDATE_ONLY="false"
for arg in "$@"; do
  case "$arg" in
    --update) UPDATE_ONLY="true" ;;
    -h|--help)
      sed -n '2,14p' "${BASH_SOURCE[0]}"
      exit 0
      ;;
    *) echo "未知参数：$arg" >&2; exit 1 ;;
  esac
done

export UV_CACHE_DIR="${WORK_DIR}/uv-cache"

echo "==> 检查 uv"
if ! command -v uv >/dev/null 2>&1; then
  echo "错误：没有找到 uv。安装：https://docs.astral.sh/uv/getting-started/installation/" >&2
  exit 1
fi
uv --version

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

# Windows + Python 3.12：把 uv 的解析环境锁到本机，
# 否则 uv 会为 3.11 分支去拉 Linux/macOS 的 flash-attn 预编译 wheel（拉不通）
if ! grep -q 'environments = \["sys_platform' pyproject.toml; then
  echo "==> 锁定 uv 解析环境（当前平台 + Python 3.12）"
  python3 - <<'PY' || true
from pathlib import Path

path = Path("pyproject.toml")
text = path.read_text(encoding="utf-8")
marker = "[tool.uv.sources]"
addition = (
    'environments = ["sys_platform == \'win32\' and python_version == \'3.12\'"]\n\n'
    '[tool.uv.sources]'
)
if "environments = [" not in text:
    text = text.replace(marker, addition, 1)
    path.write_text(text, encoding="utf-8")
    print("已写入 environments")
PY
fi

echo "==> 安装依赖（uv sync）"
uv sync --python "$PYTHON_VERSION"

echo "==> 下载模型（turbo + $LM_MODEL）"
mkdir -p checkpoints
uv run acestep-download --dir checkpoints
uv run acestep-download --model "$LM_MODEL" --dir checkpoints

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

  源码目录   $REPO_DIR
  模型目录   $REPO_DIR/checkpoints
  配置文件   $REPO_DIR/.env

启动：
  cd $REPO_DIR && uv run acestep-api
  （或用 scripts/start-python-backend.ps1）

然后把平台 .env 里的 INFERENCE_BACKEND 设成 python，ACESTEP_BASE_URL 指向服务地址。
EOF
