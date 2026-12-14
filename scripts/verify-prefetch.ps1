<#
.SYNOPSIS
  校验预下载的推理环境是否完整可用。

.DESCRIPTION
  检查四件事：
    1. 目录结构：依赖缓存与模型目录都在
    2. 模型完整性：每个模型有配置文件和权重文件，且体积合理
    3. 依赖可用性：用本地缓存做一次离线安装（uv sync --offline）
    4. 依赖真的能跑：虚拟环境里 import torch 并打印 CUDA 状态
    5. 可选（-StartService）：真启动一次推理服务并检查 /health

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\verify-prefetch.ps1 -Dir D:\prefetch

.EXAMPLE
  powershell -ExecutionPolicy ByPass -File scripts\verify-prefetch.ps1 -Dir D:\prefetch -StartService
#>
[CmdletBinding()]
param(
    [string] $Dir = '',
    [string] $Repo = '',
    [switch] $StartService,
    [int] $ServiceTimeoutSeconds = 180
)

# 原生命令（uv 等）会把进度写到 stderr，PowerShell 在 Stop 模式下会当成错误中断，
# 所以这里用 Continue，改用 $LASTEXITCODE 判断成败。
$ErrorActionPreference = 'Continue'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent $scriptDir

if ([string]::IsNullOrWhiteSpace($Dir)) { $Dir = Join-Path $rootDir '.acestep-py\prefetch' }
if ([string]::IsNullOrWhiteSpace($Repo)) { $Repo = Join-Path $rootDir '.acestep-py\ACE-Step-1.5' }

$cacheDir = Join-Path $Dir 'uv-cache'
$modelsDir = Join-Path $Dir 'models'
$failures = New-Object System.Collections.Generic.List[string]

function Write-Step([string] $name, [bool] $ok, [string] $detail) {
    $mark = if ($ok) { 'OK  ' } else { 'FAIL' }
    $color = if ($ok) { 'Green' } else { 'Red' }
    Write-Host "[$mark] $name" -ForegroundColor $color -NoNewline
    if ($detail.Length -gt 0) { Write-Host "  $detail" -ForegroundColor DarkGray } else { Write-Host '' }
    if (-not $ok) { $failures.Add($name) }
}

Write-Host ''
Write-Host '校验预下载的推理环境' -ForegroundColor Cyan
Write-Host "  预下载目录  $Dir"
Write-Host "  推理服务    $Repo"
Write-Host ''

# 1. 目录结构
Write-Step '预下载目录存在' (Test-Path $Dir) $Dir
Write-Step '依赖缓存目录存在' (Test-Path $cacheDir) $cacheDir
Write-Step '模型目录存在' (Test-Path $modelsDir) $modelsDir

# 2. 模型完整性
if (Test-Path $modelsDir) {
    $expected = @('acestep-v15-turbo', 'acestep-5Hz-lm-0.6B', 'vae', 'Qwen3-Embedding-0.6B')
    foreach ($name in $expected) {
        $modelPath = Join-Path $modelsDir $name
        if (-not (Test-Path $modelPath)) {
            Write-Step "模型 $name" $false '目录不存在'
            continue
        }
        $files = Get-ChildItem -Recurse -File $modelPath
        $bytes = ($files | Measure-Object Length -Sum).Sum
        $hasConfig = Test-Path (Join-Path $modelPath 'config.json')
        $hasWeights = @($files | Where-Object { $_.Name -like '*.safetensors' -or $_.Name -like '*.bin' -or $_.Name -like '*.pt' }).Count -gt 0
        $ok = $hasConfig -and $hasWeights -and $bytes -gt 10MB
        $detail = '{0:N0} MB｜配置 {1}｜权重 {2}' -f ($bytes / 1MB), $hasConfig, $hasWeights
        Write-Step "模型 $name" $ok $detail
    }
}

# 3 + 4. 依赖：离线安装 + 真的能 import
if (-not (Test-Path (Join-Path $Repo '.git'))) {
    Write-Step '推理服务源码目录存在' $false $Repo
} else {
    $env:UV_CACHE_DIR = $cacheDir
    Push-Location $Repo
    try {
        Write-Host '     正在用本地缓存做离线安装（uv sync --offline）…' -ForegroundColor DarkGray
        & uv sync --offline --python 3.12 2>$null | Out-Null
        $offlineOk = $LASTEXITCODE -eq 0
        Write-Step '离线依赖解析成功（uv sync --offline）' $offlineOk $cacheDir

        if ($offlineOk) {
            $probe = & uv run python -c "import torch, transformers; print(torch.__version__, torch.cuda.is_available())" 2>$null
            $probeOk = $LASTEXITCODE -eq 0
            Write-Step '依赖可正常导入（torch / transformers）' $probeOk (($probe | Select-Object -Last 1) -replace '\s+', ' ')
        }
    } finally {
        Pop-Location
    }
}

# 5. 可选：真启动一次推理服务
if ($StartService) {
    $env:UV_CACHE_DIR = $cacheDir
    # 用一个独立端口，避免和已经在跑的推理服务撞端口导致误判
    $checkPort = 8099
    while ((Get-NetTCPConnection -LocalPort $checkPort -State Listen -ErrorAction SilentlyContinue) -and $checkPort -lt 8199) {
        $checkPort += 1
    }
    $env:ACESTEP_API_PORT = [string] $checkPort

    $logFile = Join-Path $Dir 'service-check.log'
    $proc = Start-Process -FilePath 'uv' -ArgumentList 'run', 'acestep-api' -WorkingDirectory $Repo `
        -RedirectStandardOutput $logFile -RedirectStandardError "$logFile.err" -WindowStyle Hidden -PassThru
    try {
        Write-Host "     正在启动推理服务做端到端检查（端口 $checkPort，最多 $ServiceTimeoutSeconds 秒）…" -ForegroundColor DarkGray
        $deadline = (Get-Date).AddSeconds($ServiceTimeoutSeconds)
        $healthy = $false
        while ((Get-Date) -lt $deadline) {
            Start-Sleep -Seconds 3
            if ($proc.HasExited) { break }
            try {
                $response = Invoke-RestMethod -Uri "http://127.0.0.1:$checkPort/health" -TimeoutSec 5
                if ($response.data.status -eq 'ok') { $healthy = $true; break }
            } catch {
                # 服务还在加载模型，继续等
            }
        }
        Write-Step '推理服务启动并通过 /health' $healthy "http://127.0.0.1:$checkPort/health"
    } finally {
        if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
    }
}

Write-Host ''
if ($failures.Count -eq 0) {
    Write-Host '全部检查通过，预下载的环境可用。' -ForegroundColor Green
    exit 0
}
Write-Host "有 $($failures.Count) 项未通过：" -ForegroundColor Red
foreach ($item in $failures) { Write-Host "  - $item" -ForegroundColor Red }
exit 1
