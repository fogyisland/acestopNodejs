<#
.SYNOPSIS
  ACE-Step 1.5 Node.js 平台 · 一键安装 / 启动脚本（Windows）

.DESCRIPTION
  检查 Node → 安装依赖 → 生成 .env（端口可配）→ 构建 → 启动平台。

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\install.ps1 -Port 3001 -Backend cpp -CppPort 18080

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\install.ps1 -Port 8080 -Backend python -PythonPort 9001 -NoStart
#>
[CmdletBinding()]
param(
    [string] $Prefix = '',
    [int] $Port = 3001,
    [string] $Host_ = '127.0.0.1',
    [ValidateSet('cpp', 'python')]
    [string] $Backend = 'python',
    [int] $CppPort = 18080,
    [int] $PythonPort = 8001,
    [string] $DataDir = './data',
    [switch] $SkipInstall,
    [switch] $SkipBuild,
    [switch] $WithVerify,
    [switch] $NoStart
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if ([string]::IsNullOrWhiteSpace($Prefix)) { $Prefix = Split-Path -Parent $scriptDir }
Set-Location $Prefix

Write-Host '==> 检查 Node.js'
try {
    $nodeVersion = (& node -v) 2>$null
} catch {
    $nodeVersion = $null
}
if (-not $nodeVersion) {
    Write-Host '错误：没有找到 node，请先安装 Node.js 22.12 以上版本' -ForegroundColor Red
    exit 1
}
$version = $nodeVersion.TrimStart('v').Split('.')
if ([int]$version[0] -lt 22 -or ([int]$version[0] -eq 22 -and [int]$version[1] -lt 12)) {
    Write-Host "错误：Node.js 版本过低（$nodeVersion），需要 22.12 以上" -ForegroundColor Red
    exit 1
}
Write-Host "    Node.js $nodeVersion"

if ($SkipInstall) {
    Write-Host '==> 跳过依赖安装'
} else {
    Write-Host '==> 安装依赖（npm ci）'
    & npm ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { Write-Host '依赖安装失败' -ForegroundColor Red; exit 1 }
}

Write-Host '==> 生成配置文件 .env'
& node (Join-Path $scriptDir 'write-env.mjs') `
    --out '.env' `
    --template '.env.example' `
    --port $Port `
    --host $Host_ `
    --backend $Backend `
    --cpp-port $CppPort `
    --python-port $PythonPort `
    --data-dir $DataDir
if ($LASTEXITCODE -ne 0) { Write-Host '配置生成失败' -ForegroundColor Red; exit 1 }

if ($WithVerify) {
    Write-Host '==> 质量门禁（npm run verify）'
    & npm run verify
    if ($LASTEXITCODE -ne 0) { Write-Host '质量门禁未通过' -ForegroundColor Red; exit 1 }
}

if ($SkipBuild) {
    Write-Host '==> 跳过构建'
} else {
    Write-Host '==> 构建（npm run build）'
    & npm run build
    if ($LASTEXITCODE -ne 0) { Write-Host '构建失败' -ForegroundColor Red; exit 1 }
}

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

if ($Backend -eq 'cpp') {
    $cppBin = (Select-String -Path '.env' -Pattern '^CPP_SERVER_BIN=(.+)$' | Select-Object -First 1).Matches.Groups[1].Value
    if ([string]::IsNullOrWhiteSpace($cppBin)) {
        Write-Host ''
        Write-Host '注意：选择了 C++ 后端，但 .env 里没有配置 CPP_SERVER_BIN 和三个模型文件，' -ForegroundColor Yellow
        Write-Host '平台启动时会拒绝运行。请按 docs/DEPLOY_ACESTEP_CPP.md 准备 ace-server 与 GGUF 模型后重新启动。' -ForegroundColor Yellow
    }
}

Write-Host ''
Write-Host '安装完成。' -ForegroundColor Green
Write-Host "  平台地址   http://${Host_}:$Port"
Write-Host "  推理后端   $Backend"
Write-Host "  数据目录   $DataDir"
Write-Host "  配置文件   $Prefix\.env"
Write-Host ''
Write-Host "启动：cd $Prefix && npm start"

if ($NoStart) { exit 0 }

Write-Host '==> 启动平台'
& npm start
