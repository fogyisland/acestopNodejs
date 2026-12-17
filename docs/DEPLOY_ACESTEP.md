# 部署 ACE-Step 1.5 推理服务

Node.js 平台通过 HTTP 调用官方的 `acestep-api` 服务。本文说明如何把它跑起来。内容依据官方仓库 [ACE-Music/ACE-Step-1.5](https://github.com/ACE-Music/ACE-Step-1.5) 的 README、API 文档与 `acestep/api` 源码整理。

## 1. 环境要求

- Python 3.11–3.12（**不需要预装**，脚本会用 uv 下一个 portable Python 装进项目目录）
- 推荐使用 CUDA 显卡；也支持 Apple MPS、AMD ROCm、Intel XPU 和纯 CPU
- 首次启动会自动下载模型，需要稳定的网络和足够的磁盘空间

> 当前机器的 `python --version` 是 3.10.6，低于要求。用下面的脚本安装时，uv 会下载一份
> 独立的 CPython 3.12 发行版放进 `.acestep-py/python/`，**系统里不需要装 Python**。

## 1.1 CUDA 需要单独装吗？

**不需要。** 只要机器上有 NVIDIA 驱动就够了。

| 要装吗 | 东西 | 说明 |
|---|---|---|
| ✅ 必须 | NVIDIA 驱动 | 唯一需要手动装的。CUDA 12.8 对应 Windows ≥ 570.65 / Linux ≥ 570.26 的驱动 |
| ❌ 不用 | CUDA Toolkit | PyTorch 的官方 wheel **自带 CUDA 运行时**，pip 装 torch 时一起装好 |
| ❌ 不用 | cuDNN | 同上，已经在 wheel 里 |
| ⚠️ 只有这几种情况才要装 Toolkit | `flash-attn` / vLLM 后端 | 需要 nvcc 现场编译；本项目默认 `ACESTEP_LM_BACKEND=pt`，正好绕开 |

具体是什么情况：

- **Windows**：CUDA 运行库直接打包在 `torch/lib` 里（`cudart64_12.dll`、`cublasLt64_12.dll`、
  `cudnn_engines_precompiled64_9.dll` 等，本机实测合计 4.6 GB）
- **Linux / macOS**：拆成独立的 `nvidia-cuda-runtime-cu12`、`nvidia-cudnn-cu12` 等 pip 包，
  `uv sync` 时自动装好

所以整个流程是：**装驱动 → 装依赖 → 下模型 → 就能跑**，中间没有 CUDA Toolkit 这一步。

自己确认一下：

```bash
nvidia-smi                                   # 看驱动版本与显存
.venv/Scripts/python -c "import torch; print(torch.version.cuda, torch.cuda.is_available())"
# Linux: .venv/bin/python -c "..."
# 本机实测：12.8 True / NVIDIA GeForce RTX 4060 Laptop GPU
```

> 如果 `torch.cuda.is_available()` 是 `False`：先升级 NVIDIA 驱动（老驱动带不动 CUDA 12.x），
> 再确认 `ACESTEP_DEVICE=auto` 没被改掉。

## 2. 选择安装方式

### 方式 A：Windows 便携包（推荐，依赖已预装）

1. 下载 <https://files.acemusic.ai/acemusic/win/ACE-Step-1.5.7z> 并解压
2. 在解压目录运行 `start_api_server.bat`
3. 首次启动会下载模型，耐心等待

### 方式 B：源码安装（Windows / Linux / macOS）

```bash
# 安装 uv
# Linux / macOS:
curl -LsSf https://astral.sh/uv/install.sh | sh
# Windows PowerShell:
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"

# 克隆并安装依赖
git clone https://github.com/ACE-Step/ACE-Step-1.5.git
cd ACE-Step-1.5
uv python install 3.12
uv sync

# 启动 REST API 服务（默认 http://127.0.0.1:8001）
uv run --no-sync acestep-api
```

也可以用仓库自带的启动脚本：`start_api_server.bat`（Windows）、`start_api_server.sh`（Linux）、`start_api_server_macos.sh`（macOS）。

> 推理服务的队列和任务状态都在内存里，**必须单进程运行**（官方启动方式已固定 `workers=1`）。不要用多 worker 的方式横向扩展。

### 方式 C：装在平台目录里（本仓库的实际做法）

为了不污染系统环境，本仓库把推理服务装在 `.acestep-py/` 下（已 gitignore）。
一条命令搞定克隆、装依赖、下模型、写配置：

```powershell
# Windows
powershell -ExecutionPolicy ByPass -File scripts\setup-python-backend.ps1
```

```bash
# Linux / macOS
./scripts/setup-python-backend.sh
```

脚本做六件事，**全部在项目目录内完成，机器上不需要预装 Python，也不需要预装 uv**：

1. 下载并解压**独立的 uv 可执行文件**到 `.acestep-py/uv`（约 22 MB，它是个静态二进制，跟 Python 无关）
2. 用它下载 **portable Python** 到 `.acestep-py/python`（独立 CPython 3.12 发行版，约 60 MB）
3. 克隆官方仓库到 `.acestep-py/ACE-Step-1.5`
4. `uv sync --frozen --python <portable python>` 装依赖（`.venv` 的 `base_prefix` 指向第 2 步那份 Python —— 整套 Python 栈都在项目目录内）
5. `acestep-download` 下载 turbo 与 0.6B 语言模型到 `checkpoints/`
6. 把 `config/acestep-api.env.example` 复制成 `.acestep-py/ACE-Step-1.5/.env`

全程设置 `UV_PYTHON_PREFERENCE=only-managed`，**uv 不会去用系统里的 Python**；
平台托管启动时也带上同样的环境变量，`.env` 里的 `PYTHON_COMMAND` 指向项目内那份 uv。

装好后启动服务：

```powershell
powershell -ExecutionPolicy ByPass -File scripts\start-python-backend.ps1
# 或：cd .acestep-py/ACE-Step-1.5 && uv run --no-sync acestep-api
```

本机实测：8GB 显存的笔记本用 `acestep-v15-turbo` + `acestep-5Hz-lm-0.6B`（`ACESTEP_LM_BACKEND=pt`）。
`pt` 后端不需要 flash-attn，也就不需要那套只在 Linux/macOS 有预编译 wheel 的依赖。

> 仓库里只放**配置模板与脚本**（`config/`、`scripts/`），不放大文件：
> portable Python 约 60 MB、虚拟环境约 6 GB、模型约 11 GB、uv 缓存约 8 GB，都由上面的脚本按需下载。

#### 目录长什么样

```
.acestep-py/
├── uv/                            uv 独立可执行文件（脚本自己下的，不依赖系统）
│   └── uv.exe
├── python/                       portable Python（uv 装的独立 CPython 3.12）
│   └── cpython-3.12.13-windows-x86_64-none/
├── uv-cache/                     依赖的 wheel 缓存
└── ACE-Step-1.5/
    ├── .venv/                    虚拟环境，base_prefix 指向 ../python
    ├── checkpoints/              模型（turbo / 0.6B LM / vae / embedding）
    └── .env                      推理服务的配置
```

> 虚拟环境记录了 portable Python 的**绝对路径**，安装后不要再移动项目目录；
> 要换位置就换个新目录重新跑一次 setup 脚本。

#### 为什么不改上游的 pyproject.toml

上游的 `uv.lock` 只给 **Python 3.11** 钉了 flash-attn：

```toml
resolution-markers = ["python_full_version < '3.12' and ... sys_platform == 'win32'"]
source = { url = ".../flash_attn-2.8.2+cu128...-cp311-cp311-win_amd64.whl" }
```

Python 3.12 根本不需要它。但只要动一下 `pyproject.toml`，锁文件就失效，uv 会**重新解析**，
重新解析就得去 GitHub 把那个 240 MB 的 cp311 wheel 拉下来才能读到它的元数据 ——
网络不畅时这一步能卡一小时。

所以脚本**不改上游的 pyproject.toml**，改用 `uv sync --frozen` 直接按上游锁文件安装：

```bash
uv sync --frozen --python .acestep-py/python/cpython-3.12.13-*/python.exe
```

实测 0 秒解析、127 个包、不含 flash-attn。

#### Windows 上装依赖前要先停平台

Windows 会锁住正在运行的 `.exe`（`acestep-api.exe`），uv 换不了文件会报
`另一个程序正在使用此文件`。装依赖或更新之前先停掉平台和推理服务：

```powershell
# 停平台（会一起带走托管的推理服务）
Get-NetTCPConnection -LocalPort 3001 -State Listen | ForEach-Object {
  taskkill /PID $_.OwningProcess /T /F
}
```

### 3.1.1 预下载与离线安装

内网、或者想在多台机器上部署同一套环境时，可以先在有网机器上**预下载**依赖、Python 与模型，
再拷到目标机器离线安装：

```powershell
# 有网机器：portable Python + 依赖缓存 + 模型文件都备到 .acestep-py/prefetch
powershell -ExecutionPolicy ByPass -File scripts\prefetch-python-backend.ps1

# 想打成一个包方便传输
powershell -ExecutionPolicy ByPass -File scripts\prefetch-python-backend.ps1 -Package acestep-prefetch.tar.gz
```

产物：

```
.acestep-py/prefetch/
├── node/         portable Node.js（约 90 MB）
├── uv/           uv 独立可执行文件（约 22 MB）
├── python/       portable Python 发行版（约 60 MB）
├── uv-cache/     所有 Python 依赖的 wheel 缓存（约 8 GB）
└── models/       模型文件（约 11 GB）
```

目标机器上装 Node：把 `node/` 整个目录拷成项目的 `.acestep-node/` 即可，
`scripts/setup-node.ps1 -Dir <目录>` 也能直接用这份。

拷到目标机器后离线安装：

```powershell
powershell -ExecutionPolicy ByPass -File scripts\setup-python-backend.ps1 `
  -Offline `
  -CacheDir D:\prefetch\uv-cache `
  -PythonDir D:\prefetch\python `
  -ModelsDir D:\prefetch\models
```

Linux / macOS 用同名脚本的 `.sh` 版本，参数一致
（`--offline`、`--cache-dir`、`--python-dir`、`--models-dir`）。

Node 的离线安装就是拷目录：把 `prefetch/node` 拷成项目的 `.acestep-node`，
安装脚本会自动用它（不用系统的 node）。

下载完可以校验一遍，确认东西真的齐、真的能用：

```powershell
powershell -ExecutionPolicy ByPass -File scripts\verify-prefetch.ps1 -Dir D:\prefetch
```

校验内容：

1. 目录结构（依赖缓存、模型目录）
2. 每个模型的配置文件与权重文件是否齐全、体积是否合理
3. **用本地缓存做一次离线安装**（`uv sync --offline`）—— 缓存缺包这里就会暴露
4. **依赖真的能跑**：在虚拟环境里 `import torch / transformers` 并打印 CUDA 可用性
5. 加 `-StartService` 还会真启动一次推理服务，检查 `/health` 是否通过

```bash
./scripts/verify-prefetch.sh --dir /data/prefetch --start-service
```

## 3. 按显存选择模型

摘自官方 README 的建议，平台会自动适配：

| 显存 | DiT 模型 | 语言模型 | 说明 |
|---|---|---|---|
| ≤ 6 GB | 2B turbo | 不启用 | INT8 量化 + 全部卸载到 CPU |
| 6–8 GB | 2B turbo | `acestep-5Hz-lm-0.6B` | PyTorch 后端 |
| 8–16 GB | 2B turbo / sft | `acestep-5Hz-lm-0.6B` / `1.7B` | vllm 后端 |
| 16–20 GB | 2B sft 或 XL turbo | `acestep-5Hz-lm-1.7B` | XL 需要卸载到 CPU |
| 20–24 GB | XL turbo / sft | `acestep-5Hz-lm-1.7B` | XL 可完整放入显存 |
| ≥ 24 GB | XL sft | `acestep-5Hz-lm-4B` | 最佳质量 |

注意：`extract`、`lego`、`complete` 三种音频编辑模式只支持 Base 模型。

## 4. 常用配置

在 ACE-Step 仓库根目录创建 `.env`（可从 `.env.example` 复制），更新仓库时配置会保留。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `ACESTEP_API_HOST` | `127.0.0.1` | 监听地址 |
| `ACESTEP_API_PORT` | `8001` | 监听端口 |
| `ACESTEP_API_KEY` | 空 | API 密钥；设置后所有接口都需要鉴权 |
| `ACESTEP_CONFIG_PATH` | `acestep-v15-turbo` | 主 DiT 模型 |
| `ACESTEP_CONFIG_PATH2` / `ACESTEP_CONFIG_PATH3` | 空 | 额外加载的 DiT 模型，之后可在平台里切换 |
| `ACESTEP_LM_MODEL_PATH` | `acestep-5Hz-lm-0.6B` | 5Hz 语言模型 |
| `ACESTEP_LM_BACKEND` | `vllm` | 语言模型后端：`vllm` 或 `pt`。**选 `pt`** —— 不需要 flash-attn，也就不需要 CUDA Toolkit（见 1.1） |
| `ACESTEP_INIT_LLM` | 自动 | 是否在启动时加载语言模型 |
| `ACESTEP_OFFLOAD_TO_CPU` | `false` | 空闲时把模型卸载到 CPU，降低显存占用 |
| `ACESTEP_QUEUE_MAXSIZE` | `200` | 任务队列上限 |
| `ACESTEP_DOWNLOAD_SOURCE` | `auto` | 模型下载源：`auto`、`huggingface`、`modelscope` |

等价的命令行参数（`uv run --no-sync acestep-api --help`）：

```bash
uv run --no-sync acestep-api --host 127.0.0.1 --port 8001 --api-key 你的密钥 --lm-model-path acestep-5Hz-lm-0.6B --init-llm
```

国内网络下载模型慢时，加上 `--download-source modelscope` 或设置 `ACESTEP_DOWNLOAD_SOURCE=modelscope`。

## 5. 验证连通性

```bash
# 在 Node 平台目录
npm run check:upstream
```

脚本会检查 `/health`，并打印已加载的模型；配置了 API Key 时还会校验密钥是否正确。

也可以直接请求：

```bash
curl http://127.0.0.1:8001/health
```

## 6. 与平台对接

| 场景 | 推理服务配置 | 平台配置 |
|---|---|---|
| 默认 | 无 | `ACESTEP_BASE_URL=http://127.0.0.1:8001` |
| 改了端口 | `ACESTEP_API_PORT=9001` | `ACESTEP_BASE_URL=http://127.0.0.1:9001` |
| 启用密钥 | `ACESTEP_API_KEY=你的密钥` | `ACESTEP_API_KEY=你的密钥` |
| 推理服务在另一台机器 | `ACESTEP_API_HOST=0.0.0.0` | `ACESTEP_BASE_URL=http://那台机器的IP:8001` |

推理服务与平台不在同一台机器时，务必设置 `ACESTEP_API_KEY`，并只在内网开放端口。

## 7. 常见问题

| 现象 | 原因与处理 |
|---|---|
| 平台提示“无法连接 ACE-Step 推理服务” | 服务未启动或端口不一致。先 `npm run check:upstream`，再核对 `ACESTEP_BASE_URL` |
| 平台提示“API Key 校验失败” | 两边的 `ACESTEP_API_KEY` 不一致，或只在一侧配置 |
| 一句话生成 / 润色报错“LLM not initialized” | 显存不足时语言模型默认不加载。设置 `ACESTEP_INIT_LLM=true` 或加 `--init-llm`，显存不够就换 0.6B 模型或开启 `ACESTEP_OFFLOAD_TO_CPU` |
| 提交任务返回“队列已满” | 并发任务超过 `ACESTEP_QUEUE_MAXSIZE`，等待队列消化或调大上限 |
| 显存溢出（CUDA out of memory） | 减少生成数量、换更小的语言模型、开启卸载，或改用显存要求更低的模型 |
| 模型下载中断或很慢 | 换下载源（`modelscope`），或删除损坏的目录后重新启动 |
| 平台里看不到刚生成的任务 | 推理服务重启会清空内存中的任务，平台会把这类任务标记为“已丢失”，重新提交即可 |
