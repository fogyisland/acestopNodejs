#!/usr/bin/env bash
# 校验预下载的推理环境是否完整可用。
#
# 用法：
#   ./scripts/verify-prefetch.sh                       # 检查结构、Python、模型、离线依赖
#   ./scripts/verify-prefetch.sh --dir D:/prefetch
#   ./scripts/verify-prefetch.sh --start-service       # 额外真启动一次推理服务
#
# 检查六件事：
#   1. 目录结构：portable Python、依赖缓存与模型目录都在
#   2. portable Python：能执行、版本正确
#   3. 模型完整性：每个模型有配置文件和权重文件，且体积合理
#   4. 依赖可用性：用本地缓存 + 本地 portable Python 做一次离线安装（uv sync --offline）
#   5. 依赖真的能跑：虚拟环境里 import torch 并打印 CUDA 状态
#   6. 可选（--start-service）：真启动一次推理服务并检查 /health

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

PREFETCH_DIR="${ROOT_DIR}/.acestep-py/prefetch"
REPO_DIR="${ROOT_DIR}/.acestep-py/ACE-Step-1.5"
START_SERVICE="false"
SERVICE_TIMEOUT=180

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) PREFETCH_DIR="$2"; shift 2 ;;
    --repo) REPO_DIR="$2"; shift 2 ;;
    --start-service) START_SERVICE="true"; shift ;;
    -h|--help) sed -n '2,14p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "未知参数：$1" >&2; exit 1 ;;
  esac
done

CACHE_DIR="${PREFETCH_DIR}/uv-cache"
UV_DIR="${PREFETCH_DIR}/uv"
PYTHON_DIR="${PREFETCH_DIR}/python"
MODELS_DIR="${PREFETCH_DIR}/models"
NODE_DIR="${PREFETCH_DIR}/node"
FAILURES=()

step() {
  local name="$1"; local ok="$2"; local detail="${3:-}"
  if [[ "$ok" == "true" ]]; then
    printf '[OK  ] %s' "$name"
  else
    printf '[FAIL] %s' "$name"
    FAILURES+=("$name")
  fi
  if [[ -n "$detail" ]]; then printf '  %s' "$detail"; fi
  printf '\n'
}

# 在目录里找 portable Python 解释器（只认带补丁号的真实目录）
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

echo ''
echo '校验预下载的推理环境'
echo "  预下载目录  $PREFETCH_DIR"
echo "  推理服务    $REPO_DIR"
echo ''

[[ -d "$PREFETCH_DIR" ]] && step '预下载目录存在' true "$PREFETCH_DIR" || step '预下载目录存在' false "$PREFETCH_DIR"
[[ -d "$CACHE_DIR" ]] && step '依赖缓存目录存在' true "$CACHE_DIR" || step '依赖缓存目录存在' false "$CACHE_DIR"
[[ -d "$UV_DIR" ]] && step 'uv 目录存在' true "$UV_DIR" || step 'uv 目录存在' false "$UV_DIR"
[[ -d "$PYTHON_DIR" ]] && step 'Python 目录存在' true "$PYTHON_DIR" || step 'Python 目录存在' false "$PYTHON_DIR"
[[ -d "$MODELS_DIR" ]] && step '模型目录存在' true "$MODELS_DIR" || step '模型目录存在' false "$MODELS_DIR"

# portable Node（目标机器不用预装 Node）
if [[ -x "${NODE_DIR}/bin/node" || -x "${NODE_DIR}/node.exe" ]]; then
  node_text="$("${NODE_DIR}/bin/node" -v 2>&1 || "${NODE_DIR}/node.exe" -v 2>&1 | tail -n 1)"
  step 'portable Node 可执行' true "$node_text"
else
  step 'portable Node 可执行' false '目录里找不到 node 可执行文件'
fi

# uv（独立可执行文件，目标机器不用预装）
if [[ -x "${UV_DIR}/uv" ]]; then
  uv_text="$("${UV_DIR}/uv" --version 2>&1 | tail -n 1)"
  if [[ $? -eq 0 ]]; then
    step 'uv 可执行' true "$uv_text"
  else
    step 'uv 可执行' false "$uv_text"
  fi
else
  step 'uv 可执行' false '目录里找不到 uv 可执行文件'
fi

# portable Python
PORTABLE_PYTHON=""
if PORTABLE_PYTHON="$(find_portable_python "$PYTHON_DIR")"; then
  version="$("$PORTABLE_PYTHON" --version 2>&1 | tail -n 1)"
  if [[ "$version" == *"3.12"* ]]; then
    step 'portable Python 可执行且为 3.12' true "$version"
  else
    step 'portable Python 可执行且为 3.12' false "$version"
  fi
else
  step 'portable Python 可执行且为 3.12' false '目录里找不到 cpython-3.12.x 解释器'
fi

if [[ -d "$MODELS_DIR" ]]; then
  for name in acestep-v15-turbo acestep-5Hz-lm-0.6B vae Qwen3-Embedding-0.6B; do
    model_path="${MODELS_DIR}/${name}"
    if [[ ! -d "$model_path" ]]; then
      step "模型 ${name}" false '目录不存在'
      continue
    fi
    bytes=$(du -sb "$model_path" | cut -f1)
    has_config="false"
    [[ -f "${model_path}/config.json" ]] && has_config="true"
    has_weights="false"
    if find "$model_path" -maxdepth 2 -type f \( -name '*.safetensors' -o -name '*.bin' -o -name '*.pt' \) | grep -q .; then
      has_weights="true"
    fi
    ok="false"
    if [[ "$has_config" == "true" && "$has_weights" == "true" && "$bytes" -gt 10485760 ]]; then ok="true"; fi
    step "模型 ${name}" "$ok" "$(awk "BEGIN{printf \"%.0f MB\", $bytes/1048576}")｜配置 ${has_config}｜权重 ${has_weights}"
  done
fi

if [[ ! -d "$REPO_DIR/.git" ]]; then
  step '推理服务源码目录存在' false "$REPO_DIR"
else
  export UV_CACHE_DIR="$CACHE_DIR"
  # 用临时目录做一次「从零离线安装」，既验证缓存齐全，又不会动到已经装好的 venv
  temp_dir="${PREFETCH_DIR}/.verify-offline"
  rm -rf "$temp_dir"
  mkdir -p "$temp_dir"
  # 复制源码（不含 .venv / checkpoints / .git）：上游有本地路径依赖
  # （acestep/third_parts/nano-vllm），光复制 pyproject.toml 装不起来
  (cd "$REPO_DIR" && tar -cf - --exclude=./.venv --exclude=./checkpoints --exclude=./.git .) \
    | (cd "$temp_dir" && tar -xf -)
  if [[ -f "$temp_dir/pyproject.toml" ]]; then
    step '复制源码到临时目录' true "$temp_dir"
  else
    step '复制源码到临时目录' false "$REPO_DIR"
  fi

  # 用预下载的 portable Python 建虚拟环境：目标机器不需要预装 Python
  sync_target="3.12"
  [[ -n "$PORTABLE_PYTHON" ]] && sync_target="$PORTABLE_PYTHON"
  echo '     正在用本地缓存做一次干净的离线安装（uv sync --offline）…'
  if (cd "$temp_dir" && uv sync --frozen --offline --python "$sync_target" >/dev/null 2>&1); then
    step '离线依赖解析成功（uv sync --offline）' true "$CACHE_DIR"
    probe=$(cd "$temp_dir" && uv run python -c "import torch, transformers; print(torch.__version__, torch.cuda.is_available())" 2>&1 | tail -n 1)
    if [[ $? -eq 0 ]]; then
      step '依赖可正常导入（torch / transformers）' true "$(echo "$probe" | tr -s ' ')"
    else
      step '依赖可正常导入（torch / transformers）' false "$(echo "$probe" | tr -s ' ' | tail -c 120)"
    fi
  else
    step '离线依赖解析成功（uv sync --offline）' false "$CACHE_DIR"
  fi
  rm -rf "$temp_dir"
fi

if [[ "$START_SERVICE" == "true" ]]; then
  export UV_CACHE_DIR="$CACHE_DIR"
  # 用一个独立端口，避免和已经在跑的推理服务撞端口导致误判
  check_port=8099
  while nc -z 127.0.0.1 "$check_port" 2>/dev/null && [[ "$check_port" -lt 8199 ]]; do
    check_port=$(( check_port + 1 ))
  done
  export ACESTEP_API_PORT="$check_port"

  log_file="${PREFETCH_DIR}/service-check.log"
  echo "     正在启动推理服务做端到端检查（端口 ${check_port}）…"
  (cd "$REPO_DIR" && uv run --no-sync acestep-api >"$log_file" 2>&1) &
  service_pid=$!
  healthy="false"
  deadline=$(( $(date +%s) + SERVICE_TIMEOUT ))
  while [[ $(date +%s) -lt $deadline ]]; do
    sleep 3
    if ! kill -0 "$service_pid" 2>/dev/null; then break; fi
    if curl -fsS --max-time 5 "http://127.0.0.1:${check_port}/health" >/dev/null 2>&1; then
      healthy="true"
      break
    fi
  done
  step '推理服务启动并通过 /health' "$healthy" "http://127.0.0.1:${check_port}/health"
  kill "$service_pid" 2>/dev/null
  wait "$service_pid" 2>/dev/null
fi

echo ''
if [[ ${#FAILURES[@]} -eq 0 ]]; then
  echo '全部检查通过，预下载的环境可用。'
  exit 0
fi
echo "有 ${#FAILURES[@]} 项未通过："
for item in "${FAILURES[@]}"; do echo "  - $item"; done
exit 1
