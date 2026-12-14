# 启动本地 Python 推理服务（acestep-api）
#
# 用法：
#   powershell -ExecutionPolicy ByPass -File scripts/start-python-backend.ps1
#
# 说明：
# - 环境装在 .acestep-py/ACE-Step-1.5（.venv 在里面），不会污染系统 Python
# - Python 本体也是项目内的 portable Python（.acestep-py/python），机器上不用预装
# - 准备环境：scripts/setup-python-backend.ps1
# - 配置来自 config/acestep-api.env.example（复制成 .acestep-py/ACE-Step-1.5/.env）
# - 模型放在 .acestep-py/ACE-Step-1.5/checkpoints
# - 平台侧把 .env 的 INFERENCE_BACKEND 改成 python 即可对接
#
# 注意：平台开了托管模式（PYTHON_MANAGED=true）时会自己拉起这个服务，
#       不用再手动跑本脚本。

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$repo = Join-Path $root '.acestep-py/ACE-Step-1.5'
$envFile = Join-Path $repo '.env'
$envTemplate = Join-Path $root 'config/acestep-api.env.example'

if (-not (Test-Path $repo)) {
    Write-Host "找不到推理服务源码：$repo" -ForegroundColor Red
    Write-Host '请先运行：powershell -ExecutionPolicy ByPass -File scripts\setup-python-backend.ps1' -ForegroundColor Yellow
    exit 1
}

if (-not (Test-Path $envFile)) {
    if (Test-Path $envTemplate) {
        Copy-Item $envTemplate $envFile
        Write-Host "已根据 $envTemplate 生成 $envFile" -ForegroundColor Yellow
    } else {
        Write-Host "缺少配置文件：$envFile" -ForegroundColor Red
        Write-Host "请复制 config\acestep-api.env.example 到该位置。" -ForegroundColor Yellow
        exit 1
    }
}

# uv 可能不在 PATH 里，这里用绝对路径
$uv = (Get-Command uv -ErrorAction SilentlyContinue | Select-Object -First 1)
if (-not $uv) {
    Write-Host '没有找到 uv。安装：https://docs.astral.sh/uv/getting-started/installation/' -ForegroundColor Red
    exit 1
}

# uv 的缓存也放在项目目录，避免占用系统盘
$env:UV_CACHE_DIR = Join-Path $root '.acestep-py/uv-cache'

Set-Location $repo
Write-Host '启动 acestep-api（默认 http://127.0.0.1:8001，Ctrl+C 停止）…' -ForegroundColor Green
& $uv.Source run acestep-api
