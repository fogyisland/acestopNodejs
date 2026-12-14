#!/usr/bin/env bash
# 校验预下载的推理环境是否完整可用。
#
# 用法：
#   ./scripts/verify-prefetch.sh                       # 检查结构、模型、离线依赖
#   ./scripts/verify-prefetch.sh --dir D:/prefetch
#   ./scripts/verify-prefetch.sh --start-service       # 额外真启动一次推理服务
#
# 检查四件事：
#   1. 目录结构：依赖缓存与模型目录都在
#   2. 模型完整性：每个模型有配置文件和权重文件，且体积合理
#   3. 依赖可用性：用本地缓存做一次离线安装（uv sync --offline）
#   4. 依赖真的能跑：虚拟环境里 import torch 并打印 CUDA 状态
#   5. 可选（--start-service）：真启动一次推理服务并检查 /health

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
MODELS_DIR="${PREFETCH_DIR}/models"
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

echo ''
echo '校验预下载的推理环境'
echo "  预下载目录  $PREFETCH_DIR"
echo "  推理服务    $REPO_DIR"
echo ''

[[ -d "$PREFETCH_DIR" ]] && step '预下载目录存在' true "$PREFETCH_DIR" || step '预下载目录存在' false "$PREFETCH_DIR"
[[ -d "$CACHE_DIR" ]] && step '依赖缓存目录存在' true "$CACHE_DIR" || step '依赖缓存目录存在' false "$CACHE_DIR"
[[ -d "$MODELS_DIR" ]] && step '模型目录存在' true "$MODELS_DIR" || step '模型目录存在' false "$MODELS_DIR"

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

if [[ ! -d "${REPO_DIR}/.git" ]]; then
  step '推理服务源码目录存在' false "$REPO_DIR"
else
  export UV_CACHE_DIR="$CACHE_DIR"
  cd "$REPO_DIR"
  echo '     正在用本地缓存做离线安装（uv sync --offline）…'
  if uv sync --offline --python 3.12 >/dev/null 2>&1; then
    step '离线依赖解析成功（uv sync --offline）' true "$CACHE_DIR"
    probe=$(uv run python -c "import torch, transformers; print(torch.__version__, torch.cuda.is_available())" 2>&1 | tail -n 1)
    if [[ $? -eq 0 ]]; then
      step '依赖可正常导入（torch / transformers）' true "$(echo "$probe" | tr -s ' ')"
    else
      step '依赖可正常导入（torch / transformers）' false "$(echo "$probe" | tr -s ' ' | tail -c 120)"
    fi
  else
    step '离线依赖解析成功（uv sync --offline）' false "$CACHE_DIR"
  fi
  cd "$SCRIPT_DIR"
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
  (cd "$REPO_DIR" && uv run acestep-api >"$log_file" 2>&1) &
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
