<#
.SYNOPSIS
  在项目目录里准备官方 Python 推理服务（acestep-api）。

.DESCRIPTION
  做六件事，全部在项目目录内完成，不碰系统环境：

    1. 下载并解压项目内的 uv（独立静态二进制，约 22 MB）到 .acestep-py\uv
    2. 用它下载 portable Python 到 .acestep-py\python（独立 CPython 发行版，约 60 MB）
    3. uv sync 装依赖（虚拟环境 .venv 的 base_prefix 指向第 2 步那份 Python）
    4. 克隆官方仓库到 .acestep-py\ACE-Step-1.5
    5. 下载模型到 .acestep-py\ACE-Step-1.5\checkpoints
    6. 写好 .acestep-py\ACE-Step-1.5\.env

  机器上**不需要预装 Python，也不需要预装 uv**：
    - uv 是独立可执行文件，放进项目目录后由脚本自己调用
    - Python 由 uv 下载成 portable 发行版放在项目目录里
    - 全程设置 UV_PYTHON_PREFERENCE=only-managed，uv 不会去用系统 Python

  离线安装：依赖、portable Python、模型、uv 先用 scripts\prefetch-python-backend.ps1
  预下载好，拷到目标机器后用 -Offline -UvDir -CacheDir -PythonDir -ModelsDir 安装。

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\setup-python-backend.ps1

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\setup-python-backend.ps1 -Offline -UvDir D:\prefetch\uv -CacheDir D:\prefetch\uv-cache -PythonDir D:\prefetch\python -ModelsDir D:\prefetch\models
#>
[CmdletBinding()]
param(
    [switch] $Update,
    [switch] $Offline,
    [string] $UvDir = '',
    [string] $UvVersion = '0.10.9',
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

if ([string]::IsNullOrWhiteSpace($UvDir)) { $UvDir = Join-Path $workDir 'uv' }
if ([string]::IsNullOrWhiteSpace($CacheDir)) { $CacheDir = Join-Path $workDir 'uv-cache' }
if ([string]::IsNullOrWhiteSpace($PythonDir)) { $PythonDir = Join-Path $workDir 'python' }
$env:UV_CACHE_DIR = $CacheDir
$env:UV_PYTHON_INSTALL_DIR = $PythonDir
# 只用 uv 托管的 Python：系统里装没装 Python 都不影响
$env:UV_PYTHON_PREFERENCE = 'only-managed'

# ---------------------------------------------------------------------------
# 工具函数
# ---------------------------------------------------------------------------

# 在目录里找 uv 装出来的 portable Python（只认带补丁号的真实目录，
# 跳过 cpython-3.12 这种指向它的软链接）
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

# 当前平台对应的 uv 发行包名
function Get-UvAssetName {
    $arch = switch ($env:PROCESSOR_ARCHITECTURE) {
        'ARM64' { 'aarch64' }
        default { 'x86_64' }
    }
    if ($onWindows) { return "uv-$arch-pc-windows-msvc.zip" }
    if ($onMacOS) { return "uv-$arch-apple-darwin.tar.gz" }
    return "uv-$arch-unknown-linux-gnu.tar.gz"
}

# 准备项目内的 uv：已有就用，没有就下载解压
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

        New-Item -ItemType Directory -Force -Path $Dir | Out-Null
        Copy-Item $uvFile.FullName $target -Force
        $uvxFile = $files | Where-Object { $_.Name -eq 'uvx.exe' -or $_.Name -eq 'uvx' } | Select-Object -First 1
        if ($uvxFile) { Copy-Item $uvxFile.FullName (Join-Path $Dir $uvxFile.Name) -Force }
        if (-not $onWindows) { & chmod '+x' $target }
    } finally {
        Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
    return $target
}

# git 走 HTTP/2 时经常中途断流（RPC failed / early EOF），
# 强制 HTTP/1.1 并放宽限速，再重试几次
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

# ---------------------------------------------------------------------------
# 1. 项目内的 uv（独立可执行文件，不需要任何 Python）
# ---------------------------------------------------------------------------
Write-Host "==> 准备项目内的 uv（$UvDir）"
$uvExe = Join-Path $UvDir $(if ($onWindows) { 'uv.exe' } else { 'uv' })
if (Test-Path $uvExe) {
    Write-Host "    已有：$uvExe"
} elseif ($Offline) {
    Write-Host "错误：离线安装需要 -UvDir 指向已备好的 uv 目录（当前：$UvDir）" -ForegroundColor Red
    Write-Host '      预下载目录里应该有 uv 子目录，把它整个拷过来即可。' -ForegroundColor Yellow
    exit 1
} else {
    $uvExe = Install-ProjectUv -Dir $UvDir -Version $UvVersion
}
& $uvExe --version
if ($LASTEXITCODE -ne 0) { Write-Host 'uv 无法执行' -ForegroundColor Red; exit 1 }

# ---------------------------------------------------------------------------
# 2. portable Python（uv 下载的独立 CPython 发行版）
# ---------------------------------------------------------------------------
$portablePython = Get-PortablePython -Dir $PythonDir
if (-not $portablePython) {
    if ($Offline) {
        Write-Host "错误：离线安装需要 -PythonDir 指向已备好的 portable Python 目录（当前：$PythonDir）" -ForegroundColor Red
        Write-Host '      预下载目录里应该有 python 子目录，把它整个拷过来即可。' -ForegroundColor Yellow
        exit 1
    }
    Write-Host "==> 下载 portable Python $pythonVersion 到 $PythonDir"
    New-Item -ItemType Directory -Force -Path $PythonDir | Out-Null
    & $uvExe python install --install-dir $PythonDir $pythonVersion
    if ($LASTEXITCODE -ne 0) { Write-Host 'portable Python 下载失败' -ForegroundColor Red; exit 1 }
    $portablePython = Get-PortablePython -Dir $PythonDir
    if (-not $portablePython) {
        Write-Host "错误：portable Python 下载后在 $PythonDir 里找不到解释器" -ForegroundColor Red
        exit 1
    }
}
Write-Host "==> portable Python：$portablePython"

# ---------------------------------------------------------------------------
# 3. 克隆官方仓库
# ---------------------------------------------------------------------------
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
    $platformTag = if ($onWindows) { 'win32' } elseif ($onMacOS) { 'darwin' } else { 'linux' }
    $expected = "environments = [`"sys_platform == '$platformTag' and python_version == '3.12'`"]"
    # 上游的 pyproject 里已有 required-environments，判断时要锚定行首，
    # 否则 required-environments 会被当成 environments 而漏改。
    # 注意：不用 $ 收尾 —— .NET 的多行 $ 只认 \n，CRLF 文件会匹配不上。
    $envLinePattern = '(?m)^environments = \[[^\r\n]*\]'
    $existing = [regex]::Match($content, $envLinePattern).Value
    if ($existing -ne $expected) {
        Write-Host "==> 锁定 uv 解析环境（$platformTag + Python 3.12）"
        $evaluator = [System.Text.RegularExpressions.MatchEvaluator]{ param($match) $expected }
        if ($existing) {
            # 已经有 environments 行（可能是别的平台的），直接换成当前平台的
            $content = [regex]::Replace($content, $envLinePattern, $evaluator, 1)
        } else {
            # 没有就插到 [tool.uv.sources] 之前（它属于 [tool.uv] 表）。
            # 只匹配行首的段落标题：上游注释里也提到了 [tool.uv.sources]，
            # 不锚定行首会把注释改坏，pyproject.toml 直接解析失败。
            $prefix = "$expected`r`n`r`n"
            $content = [regex]::Replace(
                $content,
                '(?m)^\[tool\.uv\.sources\]',
                [System.Text.RegularExpressions.MatchEvaluator]{ param($match) $prefix + $match.Value },
                1
            )
        }
        # 自检：environments 行与段落标题都只能有一个
        $envCount = ([regex]::Matches($content, '(?m)^environments = \[')).Count
        $headerCount = ([regex]::Matches($content, '(?m)^\[tool\.uv\.sources\]')).Count
        if ($envCount -ne 1 -or $headerCount -ne 1) {
            Write-Host "错误：改写后 pyproject.toml 不合法（environments $envCount 个，段落 $headerCount 个）" -ForegroundColor Red
            exit 1
        }
        [System.IO.File]::WriteAllText($pyproject, $content, (New-Object System.Text.UTF8Encoding($false)))
    }

    Write-Host '==> 安装依赖（uv sync）'
    if ($Offline) {
        if (-not (Test-Path $CacheDir)) {
            Write-Host "错误：离线安装需要 -CacheDir 指向已有的 uv 缓存（当前：$CacheDir）" -ForegroundColor Red
            exit 1
        }
        & $uvExe sync --offline --python $portablePython
    } else {
        & $uvExe sync --python $portablePython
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
            & $uvExe run acestep-download --dir $checkpointDir
            if ($LASTEXITCODE -ne 0) { Write-Host '模型下载失败' -ForegroundColor Red; exit 1 }
            & $uvExe run acestep-download --model $lmModel --dir $checkpointDir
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

# 平台 .env 里如果写着 PYTHON_COMMAND=uv，改成项目内这份的绝对路径，
# 这样平台启动时也不会用到系统里装的 uv
$platformEnv = Join-Path $rootDir '.env'
if (Test-Path $platformEnv) {
    $platformContent = Get-Content $platformEnv -Raw
    if ($platformContent -match '(?m)^PYTHON_COMMAND=.*$') {
        $platformContent = $platformContent -replace '(?m)^PYTHON_COMMAND=.*$', "PYTHON_COMMAND=$uvExe"
        [System.IO.File]::WriteAllText($platformEnv, $platformContent, (New-Object System.Text.UTF8Encoding($false)))
        Write-Host "==> 平台 .env 的 PYTHON_COMMAND 已指向 $uvExe"
    }
}

Write-Host ''
Write-Host '准备完成。' -ForegroundColor Green
Write-Host "  uv              $uvExe"
Write-Host "  portable Python $portablePython"
Write-Host "  源码目录        $repoDir"
Write-Host "  模型目录        $repoDir\checkpoints"
Write-Host "  配置文件        $repoDir\.env"
Write-Host ''
Write-Host '启动：powershell -ExecutionPolicy ByPass -File scripts\start-python-backend.ps1'
Write-Host '然后把平台 .env 的 INFERENCE_BACKEND 设成 python，ACESTEP_BASE_URL 指向服务地址。'
Write-Host ''
Write-Host '注意：虚拟环境记录了 portable Python 的绝对路径，安装后不要再移动项目目录；'
Write-Host '      要换位置就换个新目录重新跑一次本脚本。' -ForegroundColor DarkGray

# 原生命令（uv 等）会把进度写到 stderr，PowerShell 5.1 会把它记成错误记录，
# 导致脚本退出码变成 1 —— 这里显式返回 0。
exit 0
