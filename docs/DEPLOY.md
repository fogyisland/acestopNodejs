# 部署 ACE-Step 1.5 Node.js 平台

本文说明怎么把平台部署到一台机器上：下载一键安装包、配置端口、准备推理服务、后台运行、升级回滚。

- 平台本体：Express + TypeScript 网关 + React 控制台，一个 Node 进程同时提供 API 和界面
- 推理服务：两种后端二选一
  - **python**：官方 `acestep-api`，功能最全（LoRA、音频分析、训练、评分、LRC）
  - **cpp**：`ace-server`（C++/GGML），不需要 Python，功能少一些
- 云端大模型：可选，用来写词和润色（界面里配 API Key 即可）

---

## 1. 一键安装包（推荐）

Releases 里提供打包好的压缩包：

| 文件 | 适用系统 |
|---|---|
| `acestep15-node-platform-<版本>.tar.gz` | Linux / macOS |
| `acestep15-node-platform-<版本>.zip` | Windows |

包里是源码 + 锁文件 + 构建脚本 + 安装脚本，不含 `node_modules`、模型和密钥。

### 完整链路（一条命令）

```bash
# Linux / macOS
tar -xzf acestep15-node-platform-1.0.0.tar.gz && cd acestep15-node-platform-1.0.0
./scripts/install.sh --port 3001 --backend python --python-port 8001 --setup-backend
```

```powershell
# Windows
Expand-Archive acestep15-node-platform-1.0.0.zip -DestinationPath .
cd acestep15-node-platform-1.0.0
powershell -ExecutionPolicy ByPass -File scripts\install.ps1 -Port 3001 -Backend python -PythonPort 8001 -SetupBackend
```

这条命令会把整条链路走完（实测耗时见最后一列）：

| 步骤 | 做什么 | 耗时（本机实测） |
|---|---|---|
| 1 | 检查 Node.js —— 系统里没有就下一份 **portable Node** 到 `.acestep-node/` | 45 秒 |
| 2 | `npm ci` 装平台依赖 | 1–2 分钟 |
| 3 | 下载项目内的 **uv**（独立可执行文件，22 MB） | 85 秒 |
| 4 | 下载 **portable Python**（独立 CPython 3.12，60 MB） | 39 秒 |
| 5 | 克隆官方仓库 `ACE-Step-1.5` | 30 秒 |
| 6 | `uv sync --frozen` 装推理依赖（约 8 GB 缓存） | 与下一步合计 26 分钟 |
| 7 | 下载模型到 `.acestep-py/ACE-Step-1.5/checkpoints`（约 11 GB） | ↑ |
| 8 | 生成 `.env` → `npm run build` → 启动平台并托管拉起 `acestep-api` | 2–3 分钟 |

装完 `http://127.0.0.1:3001` 就能用，推理服务的接口也由平台反向代理到 `/upstream/*`。

### 这台机器需要准备什么

| 需要 | 不需要 |
|---|---|
| NVIDIA 驱动 | Node.js（脚本自己下 portable 版本到 `.acestep-node/`） |
| 约 25 GB 磁盘 | Python（用 `.acestep-py/python` 那份 portable 发行版） |
| | uv（脚本自己下独立二进制） |
| | CUDA Toolkit（CUDA 运行时在 PyTorch 的 wheel 里） |

整套 Node 与 Python 环境都在项目目录里：
`.acestep-node/`（Node）、`.acestep-py/`（uv + portable Python + 虚拟环境 + 模型）。

> **Windows 上装依赖前先停掉平台**：Windows 会锁住正在运行的 `acestep-api.exe`，
> uv 换不了文件会报「另一个程序正在使用此文件」。
>
> ```powershell
> Get-NetTCPConnection -LocalPort 3001 -State Listen | ForEach-Object {
>   taskkill /PID $_.OwningProcess /T /F
> }
> ```

### 启动平台

```powershell
# Windows：用项目内的 portable Node
powershell -ExecutionPolicy ByPass -File scripts\start-platform.ps1
```

```bash
# Linux / macOS
./scripts/start-platform.sh
```

如果系统 PATH 里有 node，`npm start` 也一样能用。

### 安装步骤（分步版）

```bash
# 1. 解压
tar -xzf acestep15-node-platform-1.0.0.tar.gz      # Linux / macOS
# 解压 ZIP（Windows）：用资源管理器解压，或 Expand-Archive acestep15-node-platform-1.0.0.zip

cd acestep15-node-platform-1.0.0

# 2. 跑安装脚本（Linux / macOS）
./scripts/install.sh --port 3001 --backend python --python-port 8001

# 2'. 跑安装脚本（Windows）
powershell -ExecutionPolicy ByPass -File scripts\install.ps1 -Port 3001 -Backend python -PythonPort 9001
```

安装脚本会依次做这些事：

1. 检查 Node.js ≥ 22.12
2. `npm ci` 安装依赖
3. 生成 `.env`（按参数写入端口等配置；已有 `.env` 只改指定的键，其余保留）
4. `npm run build` 构建网关与前端
5. 启动平台（`--no-start` 可以只装不启）

加 `--setup-backend` / `-SetupBackend` 时，会多一步：把 Python 推理服务也装好
（portable Python + 依赖 + 模型，约 19 GB 下载），机器上**不需要预装 Python，也不需要 CUDA Toolkit**，
只要有 NVIDIA 驱动即可。

### 安装脚本的参数

| 参数 | Linux / macOS | Windows | 默认 | 说明 |
|---|---|---|---|---|
| 平台端口 | `--port` | `-Port` | 3001 | 平台监听端口 |
| 监听地址 | `--host` | `-Host_` | 127.0.0.1 | 只在本机用保持默认；对外提供服务再改成 0.0.0.0 |
| 推理后端 | `--backend` | `-Backend` | python | `python` 或 `cpp` |
| C++ 推理端口 | `--cpp-port` | `-CppPort` | 18080 | `ace-server` 的端口 |
| Python 推理端口 | `--python-port` | `-PythonPort` | 8001 | `acestep-api` 的端口 |
| 数据目录 | `--data-dir` | `-DataDir` | ./data | 任务历史、音频、云端模型配置 |
| 安装目录 | `--prefix` | `-Prefix` | 当前目录 | 在别处安装时用 |
| 跳过依赖安装 | `--skip-install` | `-SkipInstall` | — | 已经装过依赖时用 |
| 跳过构建 | `--skip-build` | `-SkipBuild` | — | 用已构建产物时用 |
| 附带质量检查 | `--with-verify` | `-WithVerify` | — | 安装后跑一次 `npm run verify` |
| 一并装推理服务 | `--setup-backend` | `-SetupBackend` | — | 顺便装 Python 推理服务（下载约 19 GB） |
| 强制用项目内 Node | `--setup-node` | `-SetupNode` | — | 重新下一份 portable Node 到 `.acestep-node/` |
| Node 版本 | `--node-version` | `-NodeVersion` | 22.24.0 | 要下的 portable Node 版本 |
| 只装不启 | `--no-start` | `-NoStart` | — | 交给 systemd / 计划任务拉起 |

### 装完确认

```bash
curl http://127.0.0.1:3001/api/health
```

返回里 `status` 为 `ok` 说明平台正常；`degraded` 说明平台起来了但推理服务没连上（见第 3 节）。

---

## 2. 从源码部署

不想用安装包时：

```bash
git clone https://github.com/fogyisland/acestopNodejs.git
cd acestopNodejs
npm install
cp .env.example .env      # Windows: copy .env.example .env
npm run verify             # 质量门禁，必须全绿
npm run build
npm start
```

开发模式（前端热更新）：`npm run dev`，网关在 3001，前端在 5173。

---

## 3. 准备推理服务

平台本身不含模型，推理服务要单独准备。两种后端二选一。

### 3.1 Python 后端（功能最全）

在**平台目录里**装（不污染系统 Python）：

```bash
mkdir -p .acestep-py
git clone --depth 1 https://github.com/ACE-Step/ACE-Step-1.5.git .acestep-py/ACE-Step-1.5
cd .acestep-py/ACE-Step-1.5

# Windows + Python 3.12：把 uv 的解析环境锁到本机
# 在 pyproject.toml 的 [tool.uv] 里加：environments = ["sys_platform == 'win32' and python_version == '3.12'"]

uv sync --python 3.12
uv run acestep-download --dir ../checkpoints     # 下载模型（约 10 GB）

cp ../acestep-api.env .env                      # 配置模型、后端、端口
uv run --no-sync acestep-api                    # 监听 127.0.0.1:8001（--no-sync 跳过联网同步）
```

用仓库自带的启动脚本：`powershell -ExecutionPolicy ByPass -File scripts\start-python-backend.ps1`（平台目录里）。

模型按显存选：

| 显存 | DiT | 语言模型 | 后端 |
|---|---|---|---|
| ≤ 6 GB | 2B turbo | 不加载 | — |
| 6–8 GB | 2B turbo | `acestep-5Hz-lm-0.6B` | `pt` |
| 8–16 GB | 2B turbo/sft | 0.6B / 1.7B | `vllm` |
| ≥ 16 GB | 2B sft 或 XL turbo | 1.7B / 4B | `vllm` |

详细说明见 [DEPLOY_ACESTEP.md](DEPLOY_ACESTEP.md)。

### 3.2 C++ 后端（不需要 Python）

1. 下载 `ace-server` 与 GGUF 模型（turbo / 文本编码器 / VAE），见 [DEPLOY_ACESTEP_CPP.md](DEPLOY_ACESTEP_CPP.md)
2. 在 `.env` 里填：

```ini
INFERENCE_BACKEND=cpp
CPP_SERVER_BIN=.acestep-cpp/bin/ace-server.exe
CPP_SERVER_HOST=127.0.0.1
CPP_SERVER_PORT=18080
CPP_MODEL_DIR=.acestep-cpp/models
CPP_EMBEDDING_MODEL=Qwen3-Embedding-0.6B-Q8_0.gguf
CPP_DIT_MODEL=acestep-v15-turbo-Q4_K_M.gguf
CPP_VAE_MODEL=vae-BF16.gguf
```

平台会自己拉起 `ace-server`、等它就绪、崩溃后自动重启；任务在网关本地排队。

### 3.3 质量评分与 LRC（可选）

官方只把这两个能力做在 Gradio 界面里，需要给 `acestep-api` 打补丁：
见 [DEPLOY_ACESTEP_SCORING.md](DEPLOY_ACESTEP_SCORING.md)，仓库里有现成的 `patches/`。

---

## 4. 配置云端模型（可选）

界面上：顶栏「设置」→ 填接口地址 / API Key / 模型名 → 「测试连接」→ 「保存」。

也可以直接写 `.env`：

```ini
CLOUD_LLM_BASE_URL=https://api.deepseek.com/v1
CLOUD_LLM_API_KEY=sk-xxxx
CLOUD_LLM_MODEL=deepseek-chat
```

界面保存的配置写在 `data/cloud-llm.json`，优先级高于 `.env`；密钥是明文，**别把这个文件拷到别处**。

配好后，「扩展歌词」和「润色」会用这个模型；不配就退回本地语言模型（只能出编曲大纲）或规则整理。

---

## 5. 端口一览

| 端口 | 谁在用 | 默认 | 改法 |
|---|---|---|---|
| 平台 | Node 网关与界面 | 3001 | `PORT`（安装脚本 `--port`） |
| 前端（仅开发模式） | Vite 开发服务器 | 5173 | `WEB_DEV_PORT`；**被占用时自动往后找一个**，不会启动失败 |
| Python 推理 | `acestep-api` | 8001 | `ACESTEP_API_PORT`（安装脚本 `--python-port`，平台侧自动写 `ACESTEP_BASE_URL`） |
| C++ 推理 | `ace-server` | 18080 | `CPP_SERVER_PORT`（安装脚本 `--cpp-port`） |

平台端口和推理端口可以完全分开；`--python-port` 会同时把平台侧的 `ACESTEP_BASE_URL` 指向 `http://127.0.0.1:<该端口>`。

端口冲突的处理：

- **前端开发端口**：被占用时 Vite 自动往后找（5174、5175…），并在终端打印实际地址
- **平台端口**：被占用时启动失败，日志会直接告诉你改哪个配置
- **推理服务端口**：托管模式下平台自动挑空闲端口（配置端口被占用时换一个并记日志）

开发模式也可以用命令行直接指定端口：

```bash
npm run dev -- --port 5180 --api-port 3111
```

启动横幅会列出前端、平台 API 与推理服务三个地址。

> 多开平台实例时注意：托管模式（`PYTHON_MANAGED=true`）下每个实例都会拉起一个推理服务，
> 显存不够时只让一个实例托管（其它实例设 `PYTHON_MANAGED=false` 并指向同一个推理服务）。

### 推理服务其实只有一个对外端口

推理服务的接口由平台反向代理到 `/upstream/*`，脚本和第三方工具只需要平台的端口：

```bash
curl http://127.0.0.1:3001/upstream/health
curl http://127.0.0.1:3001/upstream/v1/models
```

代理是透明的：请求体、响应体、二进制音频都原样流式转发。

托管模式下（`PYTHON_MANAGED=true`）平台还会自己给推理服务挑端口：配置里的端口被占用时
自动换一个并在日志里说明，所以通常不用关心推理服务具体占哪个端口。

### 切换推理后端

服务面板里可以随时切换 Python / C++ 后端。切换会先停掉当前推理进程再拉起另一个，
**显存只会被一个后端占用** —— 这在 8 GB 这类小显存机器上很关键。

要让切换真正释放显存，需要让平台托管 Python 服务（否则平台停不掉外部启动的服务）：

```ini
# .env
PYTHON_MANAGED=true
PYTHON_COMMAND=uv
PYTHON_ARGS=run --no-sync acestep-api
PYTHON_WORKDIR=.acestep-py/ACE-Step-1.5
```

开启后：平台启动时会把 `acestep-api` 拉起来；切到 C++ 时把它停掉（连带它拉起的 python 子进程），
切回 Python 时再拉起来。

切换时的注意事项：

- 有任务在生成时会拒绝切换，等任务结束再切
- 新后端起不来时平台会自动恢复原后端
- 切换一次大约 10–60 秒，取决于模型加载时间
- 两种后端生成的音频存放位置不同（Python 在推理服务上，C++ 在本机 `data/audio/`），
  平台会分别处理，历史音频照常播放

---

## 6. 后台运行

### Linux（systemd）

```ini
# /etc/systemd/system/acestep15.service
[Unit]
Description=ACE-Step 1.5 Node.js Platform
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/acestep15-node-platform
ExecStart=/usr/bin/npm start
Environment=NODE_ENV=production
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now acestep15
sudo journalctl -u acestep15 -f
```

### 任意系统（PM2）

```bash
npm i -g pm2
pm2 start npm --name acestep15 -- start
pm2 save
pm2 startup        # 按提示配置开机自启
```

### Windows（计划任务）

```powershell
# 登录时启动，隐藏窗口
schtasks /Create /TN "ACE-Step 1.5 平台" /TR "cmd /c cd /d C:\acestep15 && npm start" /SC ONLOGON /RL HIGHEST
```

也可以用 [nssm](https://nssm.cc/) 把 `npm start` 注册成 Windows 服务。

---

## 7. 升级与回滚

```bash
# 升级
git pull
npm ci
npm run verify
npm run build
sudo systemctl restart acestep15

# 回滚到上一个版本
git checkout v1.0.0        # 或上一个 tag
npm ci && npm run build
sudo systemctl restart acestep15
```

数据在 `data/`（任务历史、音频、云端模型配置），升级不会动它。回滚前建议先备份：

```bash
cp -r data /backup/data-$(date +%F)
```

---

## 8. 常见问题

| 现象 | 原因与处理 |
|---|---|
| 启动报「Node.js 版本过低」 | 需要 Node.js ≥ 22.12 |
| 启动报「环境变量配置无效」 | 选了 C++ 后端却没配 `CPP_SERVER_BIN` 和三个模型；按 3.2 补齐，或改回 `INFERENCE_BACKEND=python` |
| 界面打得开但一直提示推理服务离线 | `curl http://127.0.0.1:8001/health`（Python）或 `http://127.0.0.1:18080/props`（C++）确认推理服务活着，再核对平台 `.env` 里的地址端口 |
| 端口被占用 | 换端口：`--port` / `--python-port` / `--cpp-port`，或直接改 `.env` |
| 任务一直排队 | C++ 后端任务在网关本地排队，看服务面板的队列统计；Python 后端看推理服务的 `/v1/stats` |
| 「扩展歌词」只整理段落不写词 | 没配云端模型，或本地语言模型只能出大纲；去「设置」配 API Key |
| 评分 / LRC 报 404 | 推理服务没打评分补丁，见 [DEPLOY_ACESTEP_SCORING.md](DEPLOY_ACESTEP_SCORING.md) |
| 外网访问不了 | 平台默认只监听 127.0.0.1；改成 0.0.0.0 后**务必**放在带鉴权的反向代理后面，并设置 `CORS_ORIGINS` |

---

## 9. 安全

- 平台**没有内置登录鉴权**。默认只监听 `127.0.0.1`；要对外服务请放在 Nginx / Caddy 等反向代理后面，由代理做鉴权和 HTTPS。
- `.env`（含 `ACESTEP_API_KEY`）和 `data/cloud-llm.json`（含云端模型密钥）都是明文，注意文件权限，别进版本库。
- 开启跨域前先想清楚 `CORS_ORIGINS`：填 `*` 等于任何网页都能调你的接口。
- 上传的音频会先进网关内存再转发，注意机器内存和 `MAX_UPLOAD_MB`。
