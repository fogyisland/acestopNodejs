# 启动本地 Python 推理服务（acestep-api）
#
# 用法：
#   powershell -ExecutionPolicy ByPass -File scripts/start-python-backend.ps1
#
# 说明：
# - 环境装在 .acestep-py/ACE-Step-1.5（.venv 在里面），不会污染系统 Python
# - 配置来自 .acestep-py/acestep-api.env（复制成 .acestep-py/ACE-Step-1.5/.env）
# - 模型放在 .acestep-py/ACE-Step-1.5/checkpoints
# - 平台侧把 .env 的 INFERENCE_BACKEND 改成 python 即可对接

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$repo = Join-Path $root '.acestep-py/ACE-Step-1.5'
$envFile = Join-Path $repo '.env'

if (-not (Test-Path $repo)) {
    Write-Host "找不到推理服务源码：$repo" -ForegroundColor Red
    Write-Host '请先按 docs/DEPLOY_ACESTEP.md 的「方式 C」克隆并 uv sync。' -ForegroundColor Yellow
    exit 1
}

if (-not (Test-Path $envFile)) {
    Write-Host "缺少配置文件：$envFile" -ForegroundColor Red
    Write-Host "请复制 .acestep-py/acestep-api.env 到该位置。" -ForegroundColor Yellow
    exit 1
}

# uv 的缓存也放在项目目录，避免占用系统盘
$env:UV_CACHE_DIR = Join-Path $root '.acestep-py/uv-cache'

Set-Location $repo
Write-Host '启动 acestep-api（默认 http://127.0.0.1:8001，Ctrl+C 停止）…' -ForegroundColor Green
uv run acestep-api
