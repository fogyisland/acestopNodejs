#!/usr/bin/env bash
# 在项目目录里准备官方 Python 推理服务（acestep-api）
#
# 用法：
#   ./scripts/setup-python-backend.sh                          # 全新安装（联网）
#   ./scripts/setup-python-backend.sh --update                 # 只更新代码并重新装依赖
#   ./scripts/setup-python-backend.sh --offline \
#       --uv-dir     .acestep-py/prefetch/uv \
#       --cache-dir  .acestep-py/prefetch/uv-cache \
#       --python-dir .acestep-py/prefetch/python \
#       --models-dir .acestep-py/prefetch/models              # 离线安装
#
# 做六件事，全部在项目目录内完成，不碰系统环境：
#   1. 下载并解压项目内的 uv（独立静态二进制，约 22 MB）到 .acestep-py/uv
#   2. 用它下载 portable Python 到 .acestep-py/python（独立 CPython 发行版，约 60 MB）
#   3. uv sync 装依赖（虚拟环境 .venv 的 base_prefix 指向第 2 步那份 Python）
#   4. 克隆官方仓库到 .acestep-py/ACE-Step-1.5
#   5. 下载模型到 .acestep-py/ACE-Step-1.5/checkpoints
#   6. 写好 .acestep-py/ACE-Step-1.5/.env
#
# 机器上**不需要预装 Python，也不需要预装 uv**：
#   - uv 是独立可执行文件，放进项目目录后由脚本自己调用
#   - Python 由 uv 下载成 portable 发行版放在项目目录里
#   - 全程设置 UV_PYTHON_PREFERENCE=only-managed，uv 不会去用系统 Python
#
# 离线安装的依赖、portable Python、模型与 uv 可以用
# scripts/prefetch-python-backend.sh 预先下载。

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
UV_DIR="${WORK_DIR}/uv"
UV_VERSION="0.10.9"
CACHE_DIR="${WORK_DIR}/uv-cache"
PYTHON_DIR="${WORK_DIR}/python"
MODELS_DIR=""
SKIP_MODELS="false"

usage() {
  cat <<'EOF'
用法：./scripts/setup-python-backend.sh [选项]

  --update                只更新官方仓库代码
  --offline               离线安装：不联网，依赖用本地 uv 缓存，Python 用本地 portable 发行版，模型用本地目录
  --uv-dir <目录>         项目内 uv 的目录（默认 .acestep-py/uv）
  --uv-version <版本>     要下载的 uv 版本（默认 0.10.9）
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
    --uv-dir) UV_DIR="$2"; shift 2 ;;
    --uv-version) UV_VERSION="$2"; shift 2 ;;
    --cache-dir) CACHE_DIR="$2"; shift 2 ;;
    --python-dir) PYTHON_DIR="$2"; shift 2 ;;
    --models-dir) MODELS_DIR="$2"; shift 2 ;;
    --skip-models) SKIP_MODELS="true"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数：$arg" >&2; usage; exit 1 ;;
  esac
done

export UV_CACHE_DIR="$CACHE_DIR"
export UV_PYTHON_INSTALL_DIR="$PYTHON_DIR"
# 只用 uv 托管的 Python：系统里装没装 Python 都不影响
export UV_PYTHON_PREFERENCE="only-managed"

# git 走 HTTP/2 时经常中途断流（RPC failed / early EOF），
# 强制 HTTP/1.1 并放宽限速，再重试几次
clone_upstream() {
  local url="$1" dir="$2" attempt
  for attempt in 1 2 3; do
    echo "    尝试 $attempt/3 ..."
    if git -c http.version=HTTP/1.1 -c http.postBuffer=524288000 \
           -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=600 \
           clone --depth 1 "$url" "$dir"; then
      return 0
    fi
    rm -rf "$dir"
    [[ "$attempt" -lt 3 ]] && sleep $(( attempt * 5 ))
  done
  return 1
}

# 兜底：直接下载源码压缩包（普通 HTTPS，比 git 协议稳）
fetch_tarball() {
  local dir="$1" tmp src
  tmp="$(mktemp -d)"
  if curl -fsSL --retry 3 -o "$tmp/src.tar.gz" \
      "https://codeload.github.com/ACE-Step/ACE-Step-1.5/tar.gz/refs/heads/main"; then
    mkdir -p "$tmp/extract"
    tar -xzf "$tmp/src.tar.gz" -C "$tmp/extract"
    src="$(find "$tmp/extract" -maxdepth 1 -mindepth 1 -type d | head -n 1)"
    if [[ -n "$src" ]]; then
      mkdir -p "$(dirname "$dir")"
      mv "$src" "$dir"
      touch "$dir/.from-tarball"
      rm -rf "$tmp"
      return 0
    fi
  fi
  rm -rf "$tmp"
  return 1
}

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

# ---------------------------------------------------------------------------
# 1. 项目内的 uv（独立可执行文件，不需要任何 Python）
# ---------------------------------------------------------------------------
echo "==> 准备项目内的 uv（${UV_DIR}）"
if [[ -x "${UV_DIR}/uv" ]]; then
  UV_EXE="${UV_DIR}/uv"
  echo "    已有：${UV_EXE}"
else
  if [[ "$OFFLINE" == "true" ]]; then
    echo "错误：离线安装需要 --uv-dir 指向已备好的 uv 目录（当前：${UV_DIR}）" >&2
    echo "      预下载目录里应该有 uv 子目录，把它整个拷过来即可。" >&2
    exit 1
  fi
  UV_EXE="$(install_project_uv "$UV_DIR" "$UV_VERSION")"
  if [[ -z "$UV_EXE" ]]; then
    echo "错误：uv 下载失败" >&2
    exit 1
  fi
fi
"$UV_EXE" --version

# ---------------------------------------------------------------------------
# 2. portable Python（uv 下载的独立 CPython 发行版）
# ---------------------------------------------------------------------------
if ! PORTABLE_PYTHON="$(find_portable_python "$PYTHON_DIR")"; then
  if [[ "$OFFLINE" == "true" ]]; then
    echo "错误：离线安装需要 --python-dir 指向已备好的 portable Python 目录（当前：$PYTHON_DIR）" >&2
    echo "      预下载目录里应该有 python 子目录，把它整个拷过来即可。" >&2
    exit 1
  fi
  echo "==> 下载 portable Python $PYTHON_VERSION 到 $PYTHON_DIR"
  mkdir -p "$PYTHON_DIR"
  "$UV_EXE" python install --install-dir "$PYTHON_DIR" "$PYTHON_VERSION"
  if ! PORTABLE_PYTHON="$(find_portable_python "$PYTHON_DIR")"; then
    echo "错误：portable Python 下载后在 $PYTHON_DIR 里找不到解释器" >&2
    exit 1
  fi
fi
echo "==> portable Python：$PORTABLE_PYTHON"

# ---------------------------------------------------------------------------
# 3. 克隆官方仓库
# ---------------------------------------------------------------------------
if [[ "$UPDATE_ONLY" == "true" ]]; then
  echo "==> 更新官方仓库"
  if [[ ! -d "$REPO_DIR" ]]; then
    echo "错误：找不到 $REPO_DIR，先不带 --update 跑一次" >&2
    exit 1
  fi
  if [[ -f "$REPO_DIR/.from-tarball" ]]; then
    # 压缩包装的源码不是完整 git 仓库，重新下载一份（本地改动会丢）
    echo "    之前是用压缩包装的，重新下载最新源码"
    rm -rf "$REPO_DIR"
    if ! clone_upstream "$UPSTREAM" "$REPO_DIR" && ! fetch_tarball "$REPO_DIR"; then
      echo "错误：更新失败，git 克隆和压缩包下载都没成功，请检查网络后重试。" >&2
      exit 1
    fi
  else
    cd "$REPO_DIR"
    git pull --ff-only
  fi
else
  echo "==> 克隆官方仓库到 ${REPO_DIR}"
  mkdir -p "$WORK_DIR"
  if [[ -d "$REPO_DIR/.git" ]]; then
    echo "    已存在，先拉取最新代码"
    cd "$REPO_DIR" && git pull --ff-only
  else
    if [[ -d "$REPO_DIR" ]]; then
      echo "    目录已存在但不是 git 仓库，重新下载"
      rm -rf "$REPO_DIR"
    fi
    if ! clone_upstream "$UPSTREAM" "$REPO_DIR"; then
      if ! fetch_tarball "$REPO_DIR"; then
        echo "错误：克隆失败，git 克隆和压缩包下载都没成功。" >&2
        echo "      可以手动下载 https://github.com/ACE-Step/ACE-Step-1.5/archive/refs/heads/main.zip" >&2
        echo "      解压到 $REPO_DIR 后重新运行本脚本。" >&2
        exit 1
      fi
      echo "    已改用源码压缩包（git 克隆失败时的兜底）"
    fi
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
import re
import sys
from pathlib import Path

expected = sys.argv[1]
path = Path("pyproject.toml")
text = path.read_text(encoding="utf-8")

# 上游的 pyproject 里已有 required-environments，判断时要锚定行首，
# 否则 required-environments 会被当成 environments 而漏改。
env_line_pattern = re.compile(r"(?m)^environments = \[.*\]$")
existing = env_line_pattern.search(text)

if existing is None:
    # 没有就插到 [tool.uv.sources] 之前（它属于 [tool.uv] 表）。
    # 只匹配行首的段落标题：上游注释里也提到了 [tool.uv.sources]，
    # 不锚定行首会把注释改坏，pyproject.toml 直接解析失败。
    text = re.sub(
        r"(?m)^\[tool\.uv\.sources\]",
        lambda m: expected + "\n\n" + m.group(0),
        text,
        count=1,
    )
else:
    # 已经有 environments 行（可能是别的平台的），直接换成当前平台的
    text = env_line_pattern.sub(lambda _m: expected, text, count=1)

# 自检：environments 行与段落标题都只能有一个
env_count = len(re.findall(r"(?m)^environments = \[", text))
header_count = len(re.findall(r"(?m)^\[tool\.uv\.sources\]", text))
if env_count != 1 or header_count != 1:
    print(f"改写后 pyproject.toml 不合法（environments {env_count} 个，段落 {header_count} 个）", file=sys.stderr)
    sys.exit(1)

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
  "$UV_EXE" sync --offline --python "$PORTABLE_PYTHON"
else
  "$UV_EXE" sync --python "$PORTABLE_PYTHON"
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
    "$UV_EXE" run acestep-download --dir "$CHECKPOINT_DIR"
    "$UV_EXE" run acestep-download --model "$LM_MODEL" --dir "$CHECKPOINT_DIR"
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

cd "$ROOT_DIR"

# 平台 .env 里如果写着 PYTHON_COMMAND=uv，改成项目内这份的绝对路径，
# 这样平台启动时也不会用到系统里装的 uv
PLATFORM_ENV="${ROOT_DIR}/.env"
if [[ -f "$PLATFORM_ENV" ]]; then
  if grep -q '^PYTHON_COMMAND=' "$PLATFORM_ENV"; then
    tmp_env="$(mktemp)"
    awk -v cmd="$UV_EXE" '/^PYTHON_COMMAND=/ { print "PYTHON_COMMAND=" cmd; next } { print }' \
      "$PLATFORM_ENV" > "$tmp_env"
    mv "$tmp_env" "$PLATFORM_ENV"
    echo "==> 平台 .env 的 PYTHON_COMMAND 已指向 ${UV_EXE}"
  fi
fi

cat <<EOF

准备完成。

  uv               $UV_EXE
  portable Python  $PORTABLE_PYTHON
  源码目录          $REPO_DIR
  模型目录          $REPO_DIR/checkpoints
  配置文件          $REPO_DIR/.env

启动：
  cd $REPO_DIR && uv run acestep-api
  （或用 scripts/start-python-backend.ps1）

然后把平台 .env 里的 INFERENCE_BACKEND 设成 python，ACESTEP_BASE_URL 指向服务地址。

注意：虚拟环境记录了 portable Python 的绝对路径，安装后不要再移动项目目录；
      要换位置就换个新目录重新跑一次本脚本。
EOF
