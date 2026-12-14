<#
.SYNOPSIS
  预下载 Python 推理服务需要的东西：portable Python、依赖（uv 缓存）与模型文件。

.DESCRIPTION
  产物：
    <dir>\python\      portable Python 发行版（目标机器不需要预装 Python）
    <dir>\uv-cache\    所有 Python 依赖的 wheel 缓存（离线安装用）
    <dir>\models\      模型文件（turbo / 0.6B 语言模型）

  目标机器上离线安装：
    scripts\setup-python-backend.ps1 -Offline -CacheDir <dir>\uv-cache -PythonDir <dir>\python -ModelsDir <dir>\models

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\prefetch-python-backend.ps1

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\prefetch-python-backend.ps1 -Dir D:\prefetch -Package acestep-prefetch.tar.gz
#>
[CmdletBinding()]
param(
    [string] $Dir = '',
    [string] $Models = 'turbo,lm0.6b',
    [string] $Package = '',
    [switch] $SkipDeps,
    [switch] $SkipModels
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent $scriptDir
$workDir = Join-Path $rootDir '.acestep-py'
$repoDir = Join-Path $workDir 'ACE-Step-1.5'
$upstream = 'https://github.com/ACE-Step/ACE-Step-1.5.git'
$pythonVersion = '3.12'

if ([string]::IsNullOrWhiteSpace($Dir)) { $Dir = Join-Path $workDir 'prefetch' }
$cacheDir = Join-Path $Dir 'uv-cache'
$pythonDir = Join-Path $Dir 'python'
$modelsDir = Join-Path $Dir 'models'

Write-Host "==> 预下载目录：$Dir"
New-Item -ItemType Directory -Force -Path $cacheDir, $pythonDir, $modelsDir | Out-Null
$env:UV_CACHE_DIR = $cacheDir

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

# portable Python：目标机器上不需要预装 Python，这里先把独立发行版备好
Write-Host "==> 预下载 portable Python $pythonVersion"
& uv python install --install-dir $pythonDir $pythonVersion
if ($LASTEXITCODE -ne 0) { Write-Host 'portable Python 预下载失败' -ForegroundColor Red; exit 1 }
$pythonSize = '{0:N0} MB' -f ((Get-ChildItem -Recurse -File $pythonDir | Measure-Object Length -Sum).Sum / 1MB)
Write-Host "    Python 大小：$pythonSize"

if (-not (Test-Path (Join-Path $repoDir '.git'))) {
    Write-Host '==> 克隆官方仓库'
    New-Item -ItemType Directory -Force -Path $workDir | Out-Null
    & git clone --depth 1 $upstream $repoDir
    if ($LASTEXITCODE -ne 0) { Write-Host '克隆失败' -ForegroundColor Red; exit 1 }
}

Push-Location $repoDir
try {
    if (-not $SkipDeps) {
        Write-Host '==> 预下载 Python 依赖（uv sync，wheel 会留在缓存里）'
        & uv sync --python $pythonVersion
        if ($LASTEXITCODE -ne 0) { Write-Host '依赖预下载失败' -ForegroundColor Red; exit 1 }
        $cacheSize = '{0:N1} GB' -f ((Get-ChildItem -Recurse -File $cacheDir | Measure-Object Length -Sum).Sum / 1GB)
        Write-Host "    缓存大小：$cacheSize"
    }

    if (-not $SkipModels) {
        if ($Models -like '*turbo*') {
            Write-Host '==> 预下载 DiT 模型（acestep-v15-turbo）'
            & uv run acestep-download --dir $modelsDir
            if ($LASTEXITCODE -ne 0) { Write-Host '模型预下载失败' -ForegroundColor Red; exit 1 }
        }
        if ($Models -like '*lm0.6b*') {
            Write-Host '==> 预下载语言模型（acestep-5Hz-lm-0.6B）'
            & uv run acestep-download --model acestep-5Hz-lm-0.6B --dir $modelsDir
            if ($LASTEXITCODE -ne 0) { Write-Host '语言模型预下载失败' -ForegroundColor Red; exit 1 }
        }
        $modelSize = '{0:N1} GB' -f ((Get-ChildItem -Recurse -File $modelsDir | Measure-Object Length -Sum).Sum / 1GB)
        Write-Host "    模型大小：$modelSize"
    }
} finally {
    Pop-Location
}

if (-not [string]::IsNullOrWhiteSpace($Package)) {
    Write-Host "==> 打包：$Package"
    & tar -czf $Package -C (Split-Path -Parent $Dir) (Split-Path -Leaf $Dir)
    if ($LASTEXITCODE -ne 0) { Write-Host '打包失败' -ForegroundColor Red; exit 1 }
    $packageSize = '{0:N1} GB' -f ((Get-Item $Package).Length / 1GB)
    Write-Host "    包大小：$packageSize"
}

Write-Host ''
Write-Host '预下载完成。' -ForegroundColor Green
Write-Host "  目录        $Dir"
Write-Host "  依赖缓存    $cacheDir"
Write-Host "  Python      $pythonDir"
Write-Host "  模型        $modelsDir"
Write-Host ''
Write-Host '拷到目标机器后离线安装：'
Write-Host "  powershell -ExecutionPolicy ByPass -File scripts\setup-python-backend.ps1 -Offline -CacheDir `"$cacheDir`" -PythonDir `"$pythonDir`" -ModelsDir `"$modelsDir`""

# 原生命令（uv 等）会把进度写到 stderr，PowerShell 5.1 会把它记成错误记录，
# 导致脚本退出码变成 1 —— 这里显式返回 0。
exit 0
