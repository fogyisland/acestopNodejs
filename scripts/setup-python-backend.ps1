<#
.SYNOPSIS
  在项目目录里准备官方 Python 推理服务（acestep-api）。

.DESCRIPTION
  做五件事：克隆官方仓库 → 装 portable Python → 装依赖（uv）→ 准备模型 → 写好 .env。
  完成后用 scripts\start-python-backend.ps1 启动服务。

  portable Python：uv 下载的独立 CPython 发行版，装在 .acestep-py\python 下，
  不需要机器上预装 Python，虚拟环境的 base_prefix 也指向它（整个 Python 栈都在项目目录里）。

  离线安装：依赖、portable Python、模型先用 scripts\prefetch-python-backend.ps1 预下载好，
  拷贝到目标机器后用 -Offline -CacheDir -PythonDir -ModelsDir 安装。

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\setup-python-backend.ps1

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\setup-python-backend.ps1 -Offline -CacheDir D:\prefetch\uv-cache -PythonDir D:\prefetch\python -ModelsDir D:\prefetch\models
#>
[CmdletBinding()]
param(
    [switch] $Update,
    [switch] $Offline,
    [string] $CacheDir = '',
    [string] $PythonDir = '',
    [string] $ModelsDir = '',
    [switch] $SkipModels
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent $scriptDir
$workDir = Join-Path $rootDir '.acestep-py'
$repoDir = Join-Path $workDir 'ACE-Step-1.5'
$upstream = 'https://github.com/ACE-Step/ACE-Step-1.5.git'
$pythonVersion = '3.12'
$lmModel = 'acestep-5Hz-lm-0.6B'

if ([string]::IsNullOrWhiteSpace($CacheDir)) { $CacheDir = Join-Path $workDir 'uv-cache' }
if ([string]::IsNullOrWhiteSpace($PythonDir)) { $PythonDir = Join-Path $workDir 'python' }
$env:UV_CACHE_DIR = $CacheDir

# ---------------------------------------------------------------------------
# portable Python 相关
# ---------------------------------------------------------------------------

# 在目录里找 uv 装出来的 portable Python（只认带补丁号的真实目录，
# 跳过 cpython-3.12 这种指向它的软链接/联接）
function Get-PortablePython {
    param([string] $Dir)
    if (-not (Test-Path $Dir)) { return $null }
    $candidate = Get-ChildItem -Path $Dir -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^cpython-3\.12\.\d+' } |
        Sort-Object -Property Name -Descending |
        Select-Object -First 1
    if (-not $candidate) { return $null }
    $exe = Join-Path $candidate.FullName 'python.exe'
    if (Test-Path $exe) { return $exe }
    return $null
}

# ---------------------------------------------------------------------------
# 克隆官方仓库
# ---------------------------------------------------------------------------

# Windows 的 git 走 schannel + HTTP/2 时经常中途断流（RPC failed / early EOF），
# 强制 HTTP/1.1 并放宽限速，再重试几次。
function Invoke-RobustClone {
    param([string] $Url, [string] $Dir, [int] $Attempts = 3)
    for ($attempt = 1; $attempt -le $Attempts; $attempt++) {
        Write-Host "    尝试 $attempt/$Attempts ..."
        & git -c http.version=HTTP/1.1 -c http.postBuffer=524288000 `
               -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=600 `
               clone --depth 1 $Url $Dir
        if ($LASTEXITCODE -eq 0) { return $true }
        if (Test-Path $Dir) { Remove-Item $Dir -Recurse -Force -ErrorAction SilentlyContinue }
        if ($attempt -lt $Attempts) { Start-Sleep -Seconds (5 * $attempt) }
    }
    return $false
}

# 兜底：直接下载源码压缩包（普通 HTTPS，比 git 协议稳）
function Invoke-TarballFallback {
    param([string] $Dir)
    $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("acestep-src-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    try {
        $archive = Join-Path $tmp 'src.zip'
        Invoke-WebRequest -Uri 'https://codeload.github.com/ACE-Step/ACE-Step-1.5/zip/refs/heads/main' `
            -OutFile $archive -UseBasicParsing -TimeoutSec 600
        Expand-Archive -Path $archive -DestinationPath $tmp -Force
        $extracted = Get-ChildItem $tmp -Directory | Where-Object { $_.Name -like 'ACE-Step-1.5*' } | Select-Object -First 1
        if (-not $extracted) { return $false }
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Dir) | Out-Null
        Move-Item $extracted.FullName $Dir
        Set-Content -Path (Join-Path $Dir '.from-tarball') -Value '1' -Encoding ASCII
        return $true
    } catch {
        Write-Host "    源码包下载失败：$($_.Exception.Message)" -ForegroundColor Red
        return $false
    } finally {
        Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
}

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

# ---------------------------------------------------------------------------
# 1. portable Python
# ---------------------------------------------------------------------------
$portablePython = Get-PortablePython -Dir $PythonDir
if (-not $portablePython) {
    if ($Offline) {
        Write-Host "错误：离线安装需要 -PythonDir 指向已备好的 portable Python 目录（当前：$PythonDir）" -ForegroundColor Red
        Write-Host '      预下载目录里应该有 python 子目录，把它整个拷过来即可。' -ForegroundColor Yellow
        exit 1
    }
    Write-Host "==> 安装 portable Python $pythonVersion 到 $PythonDir"
    New-Item -ItemType Directory -Force -Path $PythonDir | Out-Null
    & uv python install --install-dir $PythonDir $pythonVersion
    if ($LASTEXITCODE -ne 0) { Write-Host 'portable Python 安装失败' -ForegroundColor Red; exit 1 }
    $portablePython = Get-PortablePython -Dir $PythonDir
    if (-not $portablePython) {
        Write-Host "错误：portable Python 安装后在 $PythonDir 里找不到解释器" -ForegroundColor Red
        exit 1
    }
}
Write-Host "==> portable Python：$portablePython"

if ($Update) {
    Write-Host '==> 更新官方仓库'
    if (-not (Test-Path $repoDir)) {
        Write-Host "错误：找不到 $repoDir，先不带 -Update 跑一次" -ForegroundColor Red
        exit 1
    }
    if (Test-Path (Join-Path $repoDir '.from-tarball')) {
        # 压缩包装的源码不是完整 git 仓库，重新下载一份（本地改动会丢）
        Write-Host '    之前是用压缩包装的，重新下载最新源码'
        Remove-Item $repoDir -Recurse -Force -ErrorAction SilentlyContinue
        if (-not (Invoke-RobustClone -Url $upstream -Dir $repoDir)) {
            if (-not (Invoke-TarballFallback -Dir $repoDir)) {
                Write-Host '错误：更新失败，git 克隆和压缩包下载都没成功，请检查网络后重试。' -ForegroundColor Red
                exit 1
            }
        }
    } else {
        Push-Location $repoDir
        try { & git pull --ff-only } finally { Pop-Location }
    }
} else {
    Write-Host "==> 克隆官方仓库到 $repoDir"
    New-Item -ItemType Directory -Force -Path $workDir | Out-Null
    if (Test-Path (Join-Path $repoDir '.git')) {
        Write-Host '    已存在，先拉取最新代码'
        Push-Location $repoDir
        try { & git pull --ff-only } finally { Pop-Location }
    } elseif (Test-Path $repoDir) {
        Write-Host '    目录已存在但不是 git 仓库，重新下载'
        Remove-Item $repoDir -Recurse -Force -ErrorAction SilentlyContinue
        if (-not (Invoke-RobustClone -Url $upstream -Dir $repoDir)) {
            if (-not (Invoke-TarballFallback -Dir $repoDir)) {
                Write-Host '错误：克隆失败，git 克隆和压缩包下载都没成功。' -ForegroundColor Red
                Write-Host '      可以手动下载 https://github.com/ACE-Step/ACE-Step-1.5/archive/refs/heads/main.zip' -ForegroundColor Yellow
                Write-Host "      解压到 $repoDir 后重新运行本脚本。" -ForegroundColor Yellow
                exit 1
            }
            Write-Host '    已改用源码压缩包（git 克隆失败时的兜底）'
        }
    } else {
        if (-not (Invoke-RobustClone -Url $upstream -Dir $repoDir)) {
            if (-not (Invoke-TarballFallback -Dir $repoDir)) {
                Write-Host '错误：克隆失败，git 克隆和压缩包下载都没成功。' -ForegroundColor Red
                Write-Host '      可以手动下载 https://github.com/ACE-Step/ACE-Step-1.5/archive/refs/heads/main.zip' -ForegroundColor Yellow
                Write-Host "      解压到 $repoDir 后重新运行本脚本。" -ForegroundColor Yellow
                exit 1
            }
            Write-Host '    已改用源码压缩包（git 克隆失败时的兜底）'
        }
    }
}

Push-Location $repoDir
try {
    # 把 uv 的解析环境锁到本机平台 + Python 3.12，
    # 否则 uv 会为 3.11 分支去拉另一个平台的预编译 wheel（Windows 上拉不通）
    $pyproject = Join-Path $repoDir 'pyproject.toml'
    $content = Get-Content $pyproject -Raw
    $platformTag = switch ($PSVersionTable.Platform) {
        'Unix' { if ($IsMacOS) { 'darwin' } else { 'linux' } }
        default { 'win32' }
    }
    $expected = "environments = [`"sys_platform == '$platformTag' and python_version == '3.12'`"]"
    if ($content -notmatch [regex]::Escape($expected)) {
        Write-Host "==> 锁定 uv 解析环境（$platformTag + Python 3.12）"
        $addition = "$expected`r`n`r`n[tool.uv.sources]"
        $content = $content -replace '\[tool\.uv\.sources\]', $addition
        [System.IO.File]::WriteAllText($pyproject, $content, (New-Object System.Text.UTF8Encoding($false)))
    }

    Write-Host '==> 安装依赖（uv sync）'
    if ($Offline) {
        if (-not (Test-Path $CacheDir)) {
            Write-Host "错误：离线安装需要 -CacheDir 指向已有的 uv 缓存（当前：$CacheDir）" -ForegroundColor Red
            exit 1
        }
        & uv sync --offline --python $portablePython
    } else {
        & uv sync --python $portablePython
    }
    if ($LASTEXITCODE -ne 0) { Write-Host '依赖安装失败' -ForegroundColor Red; exit 1 }

    if (-not $SkipModels) {
        $checkpointDir = Join-Path $repoDir 'checkpoints'
        if (-not [string]::IsNullOrWhiteSpace($ModelsDir) -and (Test-Path $ModelsDir)) {
            Write-Host "==> 从本地复制模型：$ModelsDir"
            New-Item -ItemType Directory -Force -Path $checkpointDir | Out-Null
            Copy-Item -Path (Join-Path $ModelsDir '*') -Destination $checkpointDir -Recurse -Force
        } elseif ($Offline) {
            Write-Host '错误：离线安装需要 -ModelsDir 指向已有的模型目录' -ForegroundColor Red
            exit 1
        } else {
            Write-Host "==> 下载模型（turbo + $lmModel）"
            New-Item -ItemType Directory -Force -Path $checkpointDir | Out-Null
            & uv run acestep-download --dir $checkpointDir
            if ($LASTEXITCODE -ne 0) { Write-Host '模型下载失败' -ForegroundColor Red; exit 1 }
            & uv run acestep-download --model $lmModel --dir $checkpointDir
            if ($LASTEXITCODE -ne 0) { Write-Host '语言模型下载失败' -ForegroundColor Red; exit 1 }
        }
    }

    Write-Host '==> 写入 .env'
    $envTarget = Join-Path $repoDir '.env'
    $envTemplate = Join-Path $rootDir 'config\acestep-api.env.example'
    if (Test-Path $envTarget) {
        Write-Host '    .env 已存在，保留原配置'
    } else {
        Copy-Item $envTemplate $envTarget
        Write-Host "    已从 $envTemplate 生成 $envTarget"
    }
} finally {
    Pop-Location
}

Write-Host ''
Write-Host '准备完成。' -ForegroundColor Green
Write-Host "  portable Python  $portablePython"
Write-Host "  源码目录         $repoDir"
Write-Host "  模型目录         $repoDir\checkpoints"
Write-Host "  配置文件         $repoDir\.env"
Write-Host ''
Write-Host '启动：powershell -ExecutionPolicy ByPass -File scripts\start-python-backend.ps1'
Write-Host '然后把平台 .env 的 INFERENCE_BACKEND 设成 python，ACESTEP_BASE_URL 指向服务地址。'
Write-Host ''
Write-Host '注意：虚拟环境记录了 portable Python 的绝对路径，安装后不要再移动项目目录；'
Write-Host '      要换位置就换个新目录重新跑一次本脚本。' -ForegroundColor DarkGray

# 原生命令（uv 等）会把进度写到 stderr，PowerShell 5.1 会把它记成错误记录，
# 导致脚本退出码变成 1 —— 这里显式返回 0。
exit 0
