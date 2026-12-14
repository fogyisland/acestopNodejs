<#
.SYNOPSIS
  在项目目录里准备官方 Python 推理服务（acestep-api）。

.DESCRIPTION
  做四件事：克隆官方仓库 → 装依赖（uv）→ 下载模型 → 写好 .env。
  完成后用 scripts\start-python-backend.ps1 启动服务。

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\setup-python-backend.ps1

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\setup-python-backend.ps1 -Update
#>
[CmdletBinding()]
param(
    [switch] $Update
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent $scriptDir
$workDir = Join-Path $rootDir '.acestep-py'
$repoDir = Join-Path $workDir 'ACE-Step-1.5'
$upstream = 'https://github.com/ACE-Step/ACE-Step-1.5.git'
$pythonVersion = '3.12'
$lmModel = 'acestep-5Hz-lm-0.6B'

$env:UV_CACHE_DIR = Join-Path $workDir 'uv-cache'

Write-Host '==> 检查 uv'
try {
    $uvVersion = (& uv --version) 2>$null
} catch {
    $uvVersion = $null
}
if (-not $uvVersion) {
    Write-Host '错误：没有找到 uv。安装：https://docs.astral.sh/uv/getting-started/installation/' -ForegroundColor Red
    exit 1
}
Write-Host "    $uvVersion"

if ($Update) {
    Write-Host '==> 更新官方仓库'
    if (-not (Test-Path (Join-Path $repoDir '.git'))) {
        Write-Host "错误：找不到 $repoDir，先不带 -Update 跑一次" -ForegroundColor Red
        exit 1
    }
    Push-Location $repoDir
    try { & git pull --ff-only } finally { Pop-Location }
} else {
    Write-Host "==> 克隆官方仓库到 $repoDir"
    New-Item -ItemType Directory -Force -Path $workDir | Out-Null
    if (Test-Path (Join-Path $repoDir '.git')) {
        Write-Host '    已存在，先拉取最新代码'
        Push-Location $repoDir
        try { & git pull --ff-only } finally { Pop-Location }
    } else {
        & git clone --depth 1 $upstream $repoDir
        if ($LASTEXITCODE -ne 0) { Write-Host '克隆失败' -ForegroundColor Red; exit 1 }
    }
}

Push-Location $repoDir
try {
    # Windows + Python 3.12：把 uv 的解析环境锁到本机，
    # 否则 uv 会为 3.11 分支去拉 Linux/macOS 的 flash-attn 预编译 wheel（拉不通）
    $pyproject = Join-Path $repoDir 'pyproject.toml'
    $content = Get-Content $pyproject -Raw
    if ($content -notmatch 'environments\s*=\s*\["sys_platform') {
        Write-Host '==> 锁定 uv 解析环境（当前平台 + Python 3.12）'
        $addition = "environments = [`"sys_platform == 'win32' and python_version == '3.12'`"]`r`n`r`n[tool.uv.sources]"
        $content = $content -replace '\[tool\.uv\.sources\]', $addition
        [System.IO.File]::WriteAllText($pyproject, $content, (New-Object System.Text.UTF8Encoding($false)))
    }

    Write-Host '==> 安装依赖（uv sync）'
    & uv sync --python $pythonVersion
    if ($LASTEXITCODE -ne 0) { Write-Host '依赖安装失败' -ForegroundColor Red; exit 1 }

    Write-Host '==> 下载模型（turbo + 0.6B 语言模型）'
    New-Item -ItemType Directory -Force -Path (Join-Path $repoDir 'checkpoints') | Out-Null
    & uv run acestep-download --dir checkpoints
    if ($LASTEXITCODE -ne 0) { Write-Host '模型下载失败' -ForegroundColor Red; exit 1 }
    & uv run acestep-download --model $lmModel --dir checkpoints
    if ($LASTEXITCODE -ne 0) { Write-Host '语言模型下载失败' -ForegroundColor Red; exit 1 }

    Write-Host '==> 写入 .env'
    $envTarget = Join-Path $repoDir '.env'
    $envTemplate = Join-Path $rootDir 'config\acestep-api.env.example'
    if (Test-Path $envTarget) {
        Write-Host '    .env 已存在，保留原配置'
    } else {
        Copy-Item $envTemplate $envTarget
        Write-Host "    已从 $envTemplate 生成 .env"
    }
} finally {
    Pop-Location
}

Write-Host ''
Write-Host '准备完成。' -ForegroundColor Green
Write-Host "  源码目录   $repoDir"
Write-Host "  模型目录   $repoDir\checkpoints"
Write-Host "  配置文件   $repoDir\.env"
Write-Host ''
Write-Host "启动：powershell -ExecutionPolicy ByPass -File scripts\start-python-backend.ps1"
Write-Host "然后把平台 .env 的 INFERENCE_BACKEND 设成 python，ACESTEP_BASE_URL 指向服务地址。"
