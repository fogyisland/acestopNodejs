<#
.SYNOPSIS
  在项目目录里准备一份 portable Node.js（不依赖系统安装）。

.DESCRIPTION
  从 nodejs.org 下载官方独立发行包并解压到 .acestep-node：

    .acestep-node\
    ├── node.exe        Windows
    ├── npm.cmd
    └── node_modules\
    （Linux / macOS 是 bin\node、bin\npm、lib\…）

  机器上没装 Node 也能跑：安装脚本会自动用这一份，
  npm 脚本里的 node 也解析到它（npm 会把自己所在目录放到 PATH 最前面）。

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\setup-node.ps1

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\setup-node.ps1 -Version 22.24.0 -Dir D:\node
#>
[CmdletBinding()]
param(
    [string] $Dir = '',
    [string] $Version = '22.24.0',
    [switch] $Force
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent $scriptDir

# Windows PowerShell 5.1 没有 $IsWindows / $IsMacOS，$PSVersionTable.Platform 也是空的，
# 这里用最朴素可靠的判断：$env:OS 在所有 Windows 上都是 Windows_NT。
$onWindows = ($env:OS -eq 'Windows_NT')
$onMacOS = $false
if (-not $onWindows) {
    try {
        $onMacOS = [System.Runtime.InteropServices.RuntimeInformation]::IsOSPlatform(
            [System.Runtime.InteropServices.OSPlatform]::OSX)
    } catch {
        $onMacOS = $false
    }
}

if ([string]::IsNullOrWhiteSpace($Dir)) { $Dir = Join-Path $rootDir '.acestep-node' }

$nodeExe = if ($onWindows) { Join-Path $Dir 'node.exe' } else { Join-Path $Dir 'bin/node' }
if ((Test-Path $nodeExe) -and -not $Force) {
    $current = (& $nodeExe -v) 2>$null
    Write-Host "==> 已有 portable Node：$nodeExe（$current）" -ForegroundColor Green
    exit 0
}

# 平台与架构对应的发行包名
$arch = switch ($env:PROCESSOR_ARCHITECTURE) {
    'ARM64' { 'arm64' }
    default { 'x64' }
}
if ($onWindows) {
    $platform = "win-$arch"
} elseif ($onMacOS) {
    $platform = "darwin-$arch"
} else {
    $platform = "linux-$arch"
}
$archiveName = "node-v$Version-$platform.zip"
if (-not $onWindows) { $archiveName = "node-v$Version-$platform.tar.gz" }
$url = "https://nodejs.org/dist/v$Version/$archiveName"

Write-Host "==> 下载 portable Node v$Version（$archiveName，约 34 MB）"
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("node-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
try {
    $archive = Join-Path $tmp $archiveName
    Invoke-WebRequest -Uri $url -OutFile $archive -UseBasicParsing -TimeoutSec 1800

    $extractDir = Join-Path $tmp 'x'
    New-Item -ItemType Directory -Force -Path $extractDir | Out-Null
    if ($onWindows) {
        Expand-Archive -Path $archive -DestinationPath $extractDir -Force
    } else {
        & tar -xzf $archive -C $extractDir
        if ($LASTEXITCODE -ne 0) { throw '解压 Node 压缩包失败' }
    }

    # 压缩包里有一层 node-v<版本>-<平台>，把它的内容提到 $Dir 下
    $inner = Get-ChildItem $extractDir -Directory | Select-Object -First 1
    if (-not $inner) { throw '压缩包结构不对' }
    if (Test-Path $Dir) { Remove-Item $Dir -Recurse -Force -ErrorAction SilentlyContinue }
    New-Item -ItemType Directory -Force -Path $Dir | Out-Null
    Get-ChildItem $inner.FullName -Force | ForEach-Object {
        Move-Item $_.FullName (Join-Path $Dir $_.Name) -Force
    }
} finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}

if (-not (Test-Path $nodeExe)) {
    Write-Host "错误：解压后没找到 $nodeExe" -ForegroundColor Red
    exit 1
}

$versionText = (& $nodeExe -v) 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Host "错误：$nodeExe 无法执行" -ForegroundColor Red
    exit 1
}

Write-Host ''
Write-Host '准备完成。' -ForegroundColor Green
Write-Host "  Node.js   $nodeExe（$versionText）"
Write-Host "  目录      $Dir"
Write-Host ''
Write-Host '安装脚本会自动用这一份；手动启动平台可以用：'
Write-Host "  powershell -ExecutionPolicy ByPass -File scripts\start-platform.ps1"
exit 0
