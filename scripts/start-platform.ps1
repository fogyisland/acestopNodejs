<#
.SYNOPSIS
  用项目内的 portable Node.js 启动平台。

.DESCRIPTION
  优先用 .acestep-node 里那份 Node（环境准备时下载的），
  没有才退回系统 PATH 里的 node。

  托管模式（PYTHON_MANAGED=true）下，平台会自己拉起 acestep-api。

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\start-platform.ps1
#>
[CmdletBinding()]
param(
    [string] $Prefix = ''
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if ([string]::IsNullOrWhiteSpace($Prefix)) { $Prefix = Split-Path -Parent $scriptDir }
Set-Location $Prefix

$onWindows = ($env:OS -eq 'Windows_NT')

# 项目内的 portable Node 优先
$node = $null
$localDir = Join-Path $Prefix '.acestep-node'
foreach ($candidate in @((Join-Path $localDir 'node.exe'), (Join-Path $localDir 'bin\node'))) {
    if (Test-Path $candidate) { $node = $candidate; break }
}
if (-not $node) {
    $resolved = (Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($resolved) { $node = $resolved.Source }
}
if (-not $node) {
    Write-Host '错误：没有找到 Node.js。' -ForegroundColor Red
    Write-Host '  可以先跑一次：powershell -ExecutionPolicy ByPass -File scripts\setup-node.ps1' -ForegroundColor Yellow
    exit 1
}

$version = (& $node -v) 2>$null
Write-Host "用 Node $version（$node）启动平台…" -ForegroundColor Green

$entry = Join-Path $Prefix 'server\dist\index.js'
if (-not (Test-Path $entry)) {
    Write-Host "错误：找不到构建产物 $entry" -ForegroundColor Red
    Write-Host '  先构建：npm run build' -ForegroundColor Yellow
    exit 1
}

Set-Location (Join-Path $Prefix 'server')
& $node 'dist/index.js'
