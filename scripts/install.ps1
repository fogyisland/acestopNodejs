<#
.SYNOPSIS
  ACE-Step 1.5 Node.js 平台 · 一键安装 / 启动脚本（Windows）

.DESCRIPTION
  准备 Node → 安装依赖 → 生成 .env（端口可配）→ 构建 → 启动平台。

  Node.js 优先用项目里的 portable 版本（.acestep-node，scripts\setup-node.ps1 下载的），
  没有才用系统 PATH 里的；系统里也没有就自动下一份到项目目录里。

  加 -SetupBackend 时，会顺便调 scripts\setup-python-backend.ps1 把 Python 推理服务
  也装好（uv + portable Python + 依赖 + 模型），机器上不需要预装 Python，也不需要 CUDA Toolkit。

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\install.ps1 -Port 3001 -Backend cpp -CppPort 18080

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\install.ps1 -Port 8080 -Backend python -PythonPort 9001 -NoStart

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\install.ps1 -Backend python -SetupBackend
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
    [switch] $SetupBackend,
    [switch] $SetupNode,
    [string] $NodeVersion = '22.24.0',
    [switch] $NoStart
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if ([string]::IsNullOrWhiteSpace($Prefix)) { $Prefix = Split-Path -Parent $scriptDir }
Set-Location $Prefix

$onWindows = ($env:OS -eq 'Windows_NT')

# 调子脚本用的 powershell：用当前这个的完整路径，
# 免得 PATH 被裁剪过（比如精简过的服务器环境）时找不到
$psExe = 'powershell'
$psInHome = Join-Path $PSHOME 'powershell.exe'
if (Test-Path $psInHome) { $psExe = $psInHome }

# ---------------------------------------------------------------------------
# Node.js：项目内的 portable 版本优先，其次系统
# ---------------------------------------------------------------------------
function Resolve-Node {
    param([string] $Root)
    $localDir = Join-Path $Root '.acestep-node'
    foreach ($candidate in @((Join-Path $localDir 'node.exe'), (Join-Path $localDir 'bin\node'))) {
        if (Test-Path $candidate) {
            return [PSCustomObject]@{
                Node = $candidate
                Npm  = if ($candidate.EndsWith('.exe')) { Join-Path $localDir 'npm.cmd' } else { Join-Path $localDir 'bin/npm' }
                Kind = '项目内 portable'
            }
        }
    }
    $resolved = (Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($resolved) {
        $dir = Split-Path -Parent $resolved.Source
        return [PSCustomObject]@{
            Node = $resolved.Source
            Npm  = if ($onWindows) { Join-Path $dir 'npm.cmd' } else { Join-Path $dir 'npm' }
            Kind = '系统安装'
        }
    }
    return $null
}

Write-Host '==> 准备 Node.js'
$nodeInfo = Resolve-Node -Root $Prefix
if (-not $nodeInfo) {
    # 系统里没有也没关系，下一份到项目目录里
    Write-Host '    系统里没有 Node.js，下一份 portable 版本到项目目录' -ForegroundColor DarkGray
    & $psExe -ExecutionPolicy ByPass -File (Join-Path $scriptDir 'setup-node.ps1') -Version $NodeVersion
    if ($LASTEXITCODE -ne 0) { Write-Host 'Node.js 准备失败' -ForegroundColor Red; exit 1 }
    $nodeInfo = Resolve-Node -Root $Prefix
    if (-not $nodeInfo) { Write-Host 'Node.js 准备失败' -ForegroundColor Red; exit 1 }
} elseif ($SetupNode) {
    # 明确要求用项目内的：强制刷新一份
    & $psExe -ExecutionPolicy ByPass -File (Join-Path $scriptDir 'setup-node.ps1') -Version $NodeVersion -Force
    if ($LASTEXITCODE -ne 0) { Write-Host 'Node.js 准备失败' -ForegroundColor Red; exit 1 }
    $nodeInfo = Resolve-Node -Root $Prefix
    if (-not $nodeInfo) { Write-Host 'Node.js 准备失败' -ForegroundColor Red; exit 1 }
}

$nodeVersion = (& $nodeInfo.Node -v) 2>$null
if ($LASTEXITCODE -ne 0 -or -not $nodeVersion) {
    Write-Host "错误：$($nodeInfo.Node) 无法执行" -ForegroundColor Red
    exit 1
}
$version = $nodeVersion.TrimStart('v').Split('.')
if ([int]$version[0] -lt 22 -or ([int]$version[0] -eq 22 -and [int]$version[1] -lt 12)) {
    Write-Host "错误：Node.js 版本过低（$nodeVersion），需要 22.12 以上" -ForegroundColor Red
    exit 1
}
Write-Host "    Node.js $nodeVersion（$($nodeInfo.Kind)：$($nodeInfo.Node)）"

# npm 脚本里的 node 是从 PATH 解析的，npm 自己不会把它所在目录加进去。
# 用 portable 版本时把目录放到 PATH 最前面，
# 保证「系统里没装 node」的机器上构建和启动都用项目内这一份。
if ($nodeInfo.Kind -eq '项目内 portable') {
    $env:PATH = (Split-Path -Parent $nodeInfo.Node) + [System.IO.Path]::PathSeparator + $env:PATH
}

if ($SkipInstall) {
    Write-Host '==> 跳过依赖安装'
} else {
    Write-Host '==> 安装依赖（npm ci）'
    & $nodeInfo.Npm ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { Write-Host '依赖安装失败' -ForegroundColor Red; exit 1 }
}

if ($SetupBackend) {
    if ($Backend -ne 'python') {
        Write-Host ''
        Write-Host '注意：-SetupBackend 只对 Python 后端有效，当前选的是 cpp，已跳过。' -ForegroundColor Yellow
    } else {
        Write-Host ''
        Write-Host '==> 准备 Python 推理服务（项目内 uv + portable Python + 依赖 + 模型）'
        Write-Host '    这一步会下载约 19 GB（uv 22 MB + Python 60 MB + 依赖 8 GB + 模型 11 GB）' -ForegroundColor DarkGray
        Write-Host '    机器上不需要预装 Python，也不需要预装 uv。' -ForegroundColor DarkGray
        $setupScript = Join-Path $scriptDir 'setup-python-backend.ps1'
        & $psExe -ExecutionPolicy ByPass -File $setupScript
        if ($LASTEXITCODE -ne 0) {
            Write-Host 'Python 推理服务准备失败，平台仍可安装，但推理后端需要手动处理。' -ForegroundColor Yellow
        }
    }
}

Write-Host '==> 生成配置文件 .env'
# uv 优先用项目内那份（环境准备时下载的），系统里没装 uv 也能用
$uvCommand = $null
$projectUv = Join-Path (Join-Path $Prefix '.acestep-py\uv') 'uv.exe'
if (-not (Test-Path $projectUv)) { $projectUv = Join-Path (Join-Path $Prefix '.acestep-py\uv') 'uv' }
if (Test-Path $projectUv) {
    $uvCommand = $projectUv
} else {
    $uvResolved = (Get-Command uv -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($uvResolved) { $uvCommand = $uvResolved.Source }
}

$envArgs = @(
    '--out', '.env',
    '--template', '.env.example',
    '--port', "$Port",
    '--host', $Host_,
    '--backend', $Backend,
    '--cpp-port', "$CppPort",
    '--python-port', "$PythonPort",
    '--data-dir', $DataDir
)
# 托管模式只在「装了推理环境」时打开：平台自己拉起 acestep-api，整套一条命令跑起来
if ($SetupBackend -and $Backend -eq 'python') { $envArgs += @('--python-managed', 'true') }
if ($uvCommand) { $envArgs += @('--python-command', $uvCommand) }

& $nodeInfo.Node (Join-Path $scriptDir 'write-env.mjs') @envArgs
if ($LASTEXITCODE -ne 0) { Write-Host '配置生成失败' -ForegroundColor Red; exit 1 }

if ($WithVerify) {
    Write-Host '==> 质量门禁（npm run verify）'
    & $nodeInfo.Npm run verify
    if ($LASTEXITCODE -ne 0) { Write-Host '质量门禁未通过' -ForegroundColor Red; exit 1 }
}

if ($SkipBuild) {
    Write-Host '==> 跳过构建'
} else {
    Write-Host '==> 构建（npm run build）'
    & $nodeInfo.Npm run build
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
Write-Host "  Node.js    $($nodeInfo.Node)"
Write-Host "  数据目录   $DataDir"
Write-Host "  配置文件   $Prefix\.env"
Write-Host ''
Write-Host "启动：powershell -ExecutionPolicy ByPass -File $Prefix\scripts\start-platform.ps1"
Write-Host "      （或 cd $Prefix && npm start，前提是 PATH 里有 node）"

if ($NoStart) { exit 0 }

Write-Host '==> 启动平台'
& $nodeInfo.Npm start
