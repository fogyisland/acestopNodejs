<#
.SYNOPSIS
  预下载 Python 推理服务需要的东西：uv、portable Python、依赖（uv 缓存）与模型文件。

.DESCRIPTION
  产物：
    <dir>\uv\          uv 独立可执行文件（目标机器不需要预装 uv）
    <dir>\python\      portable Python 发行版（目标机器不需要预装 Python）
    <dir>\uv-cache\    所有 Python 依赖的 wheel 缓存（离线安装用）
    <dir>\models\      模型文件（turbo / 0.6B 语言模型）

  目标机器上离线安装：
    scripts\setup-python-backend.ps1 -Offline -UvDir <dir>\uv -CacheDir <dir>\uv-cache -PythonDir <dir>\python -ModelsDir <dir>\models

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\prefetch-python-backend.ps1

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\prefetch-python-backend.ps1 -Dir D:\prefetch -Package acestep-prefetch.tar.gz
#>
[CmdletBinding()]
param(
    [string] $Dir = '',
    [string] $Models = 'turbo,lm0.6b',
    [string] $UvVersion = '0.10.9',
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

# 调子脚本用的 powershell 完整路径，PATH 被裁剪过也能用
$psExe = 'powershell'
$psInHome = Join-Path $PSHOME 'powershell.exe'
if (Test-Path $psInHome) { $psExe = $psInHome }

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

if ([string]::IsNullOrWhiteSpace($Dir)) { $Dir = Join-Path $workDir 'prefetch' }
$cacheDir = Join-Path $Dir 'uv-cache'
$uvDir = Join-Path $Dir 'uv'
$pythonDir = Join-Path $Dir 'python'
$modelsDir = Join-Path $Dir 'models'
$nodeDir = Join-Path $Dir 'node'

Write-Host "==> 预下载目录：$Dir"
New-Item -ItemType Directory -Force -Path $cacheDir, $uvDir, $pythonDir, $modelsDir, $nodeDir | Out-Null
$env:UV_CACHE_DIR = $cacheDir
$env:UV_PYTHON_INSTALL_DIR = $pythonDir
$env:UV_PYTHON_PREFERENCE = 'only-managed'

# portable Node：目标机器上没装 Node 也能用，直接调 setup-node 脚本复用同一份逻辑
Write-Host "==> 预下载 portable Node 到 $nodeDir"
& $psExe -ExecutionPolicy ByPass -File (Join-Path $scriptDir 'setup-node.ps1') -Dir $nodeDir
if ($LASTEXITCODE -ne 0) { Write-Host 'portable Node 预下载失败' -ForegroundColor Red; exit 1 }

# ---------------------------------------------------------------------------
# 项目内的 uv（独立静态二进制，不需要任何 Python）
# ---------------------------------------------------------------------------

function Get-UvAssetName {
    $arch = switch ($env:PROCESSOR_ARCHITECTURE) {
        'ARM64' { 'aarch64' }
        default { 'x86_64' }
    }
    if ($onWindows) { return "uv-$arch-pc-windows-msvc.zip" }
    if ($onMacOS) { return "uv-$arch-apple-darwin.tar.gz" }
    return "uv-$arch-unknown-linux-gnu.tar.gz"
}

function Install-ProjectUv {
    param([string] $Dir, [string] $Version)
    $exeName = if ($onWindows) { 'uv.exe' } else { 'uv' }
    $target = Join-Path $Dir $exeName
    if (Test-Path $target) { return $target }

    $asset = Get-UvAssetName
    $url = "https://github.com/astral-sh/uv/releases/download/$Version/$asset"
    $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("uv-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    try {
        Write-Host "    下载 uv $Version（$asset，约 22 MB）"
        $archive = Join-Path $tmp $asset
        Invoke-WebRequest -Uri $url -OutFile $archive -UseBasicParsing -TimeoutSec 900
        $extractDir = Join-Path $tmp 'x'
        New-Item -ItemType Directory -Force -Path $extractDir | Out-Null
        if ($asset.EndsWith('.zip')) {
            Expand-Archive -Path $archive -DestinationPath $extractDir -Force
        } else {
            & tar -xzf $archive -C $extractDir
            if ($LASTEXITCODE -ne 0) { throw '解压 uv 压缩包失败' }
        }
        $files = Get-ChildItem $extractDir -Recurse -File
        $uvFile = $files | Where-Object { $_.Name -eq $exeName } | Select-Object -First 1
        if (-not $uvFile) { throw "压缩包里没有找到 $exeName" }
        Copy-Item $uvFile.FullName $target -Force
        $uvxFile = $files | Where-Object { $_.Name -eq 'uvx.exe' -or $_.Name -eq 'uvx' } | Select-Object -First 1
        if ($uvxFile) { Copy-Item $uvxFile.FullName (Join-Path $Dir $uvxFile.Name) -Force }
        if (-not $onWindows) { & chmod '+x' $target }
    } finally {
        Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
    return $target
}

Write-Host "==> 预下载 uv $UvVersion 到 $uvDir"
$uvExe = Install-ProjectUv -Dir $uvDir -Version $UvVersion
& $uvExe --version
if ($LASTEXITCODE -ne 0) { Write-Host 'uv 下载失败或无法执行' -ForegroundColor Red; exit 1 }

Write-Host "==> 预下载 portable Python $pythonVersion"
& $uvExe python install --install-dir $pythonDir $pythonVersion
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
        Write-Host '==> 预下载 Python 依赖（uv sync --frozen，wheel 会留在缓存里）'
        # --frozen：直接按上游锁文件装，不重新解析
        # （上游的锁只给 Python 3.11 钉了 flash-attn，重新解析会去拉 240 MB 的 wheel）
        & $uvExe sync --frozen --python $pythonVersion
        if ($LASTEXITCODE -ne 0) { Write-Host '依赖预下载失败' -ForegroundColor Red; exit 1 }
        $cacheSize = '{0:N1} GB' -f ((Get-ChildItem -Recurse -File $cacheDir | Measure-Object Length -Sum).Sum / 1GB)
        Write-Host "    缓存大小：$cacheSize"
    }

    if (-not $SkipModels) {
        if ($Models -like '*turbo*') {
            Write-Host '==> 预下载 DiT 模型（acestep-v15-turbo）'
            & $uvExe run acestep-download --dir $modelsDir
            if ($LASTEXITCODE -ne 0) { Write-Host '模型预下载失败' -ForegroundColor Red; exit 1 }
        }
        if ($Models -like '*lm0.6b*') {
            Write-Host '==> 预下载语言模型（acestep-5Hz-lm-0.6B）'
            & $uvExe run acestep-download --model acestep-5Hz-lm-0.6B --dir $modelsDir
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
Write-Host "  Node        $nodeDir"
Write-Host "  uv          $uvDir"
Write-Host "  依赖缓存    $cacheDir"
Write-Host "  Python      $pythonDir"
Write-Host "  模型        $modelsDir"
Write-Host ''
Write-Host '拷到目标机器后离线安装：'
Write-Host "  powershell -ExecutionPolicy ByPass -File scripts\setup-python-backend.ps1 -Offline -UvDir `"$uvDir`" -CacheDir `"$cacheDir`" -PythonDir `"$pythonDir`" -ModelsDir `"$modelsDir`""
Write-Host "  （Node 直接把 $nodeDir 整个拷成 .acestep-node）"

# 原生命令（uv 等）会把进度写到 stderr，PowerShell 5.1 会把它记成错误记录，
# 导致脚本退出码变成 1 —— 这里显式返回 0。
exit 0
