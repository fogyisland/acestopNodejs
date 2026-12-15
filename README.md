# ACE-Step 1.5 Node.js 平台

用 Node.js 重做的 ACE-Step 1.5 控制台：**Express + TypeScript 网关**负责参数校验、任务管理、音频代理和历史记录，**React + Vite 前端**负责生成与试听。

推理后端有两种，用 `INFERENCE_BACKEND` 切换：

- **python**（默认）：官方的 `acestep-api` 服务，需要单独部署 Python 环境，平台通过 HTTP 调用它。
- **cpp**：C++/GGML 实现的 `ace-server`，不依赖 Python，由 Node 拉起并管理进程，任务在网关本地排队。

写词和润色还可以交给**云端大模型**（任何 OpenAI 兼容接口），没有本地语言模型时也能用。

| 控制台 | 自定义模式与歌词扩展 | 服务面板 |
|---|---|---|
| ![控制台](docs/images/console.png) | ![歌词扩展](docs/images/lyrics.png) | ![服务面板](docs/images/service.png) |

## 功能

### 生成

- **三种生成模式**
  - 一句话：用自然语言描述歌曲，语言模型自动补全描述、歌词和元数据
  - 自定义：音乐描述、歌词（两个页签）、BPM / 调性 / 拍号 / 时长、参考音频、润色、随机示例
  - 音频编辑：翻唱（cover）、局部重绘（repaint）、音轨分离（extract）、叠加音轨（lego）、编曲补全（complete）
- **输出控制**：人声语言、音频格式、生成条数、时长、种子、采样步数、CFG 等 DiT 高级参数
- **参考音频与源音频上传**：multipart 直传，网关缓存后转发给推理服务
- **参数校验**：网关用 zod 校验所有输入，把上游错误翻译成可读的中文提示

### 歌词区：两个页签

- **填写后润色**：自己写歌词，文本框右侧点「润色」交给模型优化（描述、歌词与元数据一起回填）。
- **生成歌词**：点「生成歌词」弹出对话框，填写「想写什么」和「方向」（可配语言、时长、段落数），
  模型写完后自动填回歌词框并切回第一个页签，可以继续手动改或再润色。

### 任务

- **队列与进度**：排队位置、生成阶段（LM 规划 / 合成 / 解码 / 保存）、百分比进度
- **历史记录**：持久化到 `data/tasks.json`，刷新页面不丢失；可删除单条、清空、**复用参数**继续迭代
- **失败可诊断**：失败原因附带推理进程最后的输出（C++ 后端）

### 试听

- 每条结果都有播放器：播放/暂停、拖动定位、时长显示、**实时电平条**
- 一键下载（`Content-Disposition` 带文件名），音频由网关代理，不暴露推理服务路径
- 任务详情里能看到本次使用的模型、歌词、BPM、调性、拍号、种子

### 写词与润色（三级降级）

| 优先级 | 引擎 | 说明 |
|---|---|---|
| 1 | **云端大模型** `cloud` | 配置 `CLOUD_LLM_API_KEY` 后启用，走 OpenAI 兼容 `/chat/completions`，模型输出结构化 JSON |
| 2 | **本地语言模型** `llm` | Python 后端，或 C++ 后端配了 `--lm` |
| 3 | **规则整理** `rule` | 解析段落标签、按常见歌曲结构排版、复用已有句子；**不会凭空写新词** |

任何一级失败自动降级，`note` 字段写明原因。详见[歌词扩展接口](#歌词扩展接口)。

### 服务面板

- 推理服务状态、响应耗时、当前 DiT 模型、语言模型、**云端模型是否已配置**
- 队列统计（排队 / 生成中 / 成功 / 失败 / 平均耗时）
- 模型清单与在线切换（Python 后端支持）、随机示例
- **LoRA 运行时适配器**：加载 / 卸载 / 启用停用 / 强度调整 / 状态查看

### 推理后端切换

服务面板里可以随时在 **Python（官方 acestep-api）** 和 **C++（ace-server）** 之间切换：

- 切换时先停掉当前推理进程，再拉起另一个，**显存只会被一个后端占用**
- 本机实测：Python → C++ 约 7 秒，C++ → Python 约 28 秒（含语言模型加载）
- 有任务在生成时会拒绝切换，等任务结束再切
- 新后端起不来时会自动恢复原来的后端，不会让平台失去推理能力
- 要让切换真正释放显存，需要让平台托管 Python 服务：`.env` 里设 `PYTHON_MANAGED=true`（见 `.env.example`）
- 切换后历史音频照常播放：C++ 后端生成的音频存在本机，Python 后端生成的音频在推理服务上，代理会分别处理

### 设置页：云端模型

顶栏「设置」打开配置界面，填一个 OpenAI 兼容模型的 **接口地址 / API Key / 模型名**，
用来做「扩展歌词」和「润色」：

- 预设按钮：OpenAI、DeepSeek、通义千问、智谱 GLM、Kimi、本地 vLLM
- 「测试连接」用当前填写的值发一条最短请求，验证地址、密钥、模型是否可用（不用先保存）
- 「清除界面配置」回到环境变量里的设置
- 密钥只保存在本机 `data/cloud-llm.json`，**不会回传到界面**（只给掩码），也不会进仓库
- 界面上保存的配置优先级高于 `.env` 里的 `CLOUD_LLM_*`

配置好之后，歌词区的「生成歌词」页签就会用这个模型写词；没配置时它会提示去设置，
否则只能用本地语言模型（只能出编曲大纲，写不出真正的歌词句）。

### 扩展能力（需要 Python 后端）

这四项能力在官方 `acestep-api` 里都有对应接口，网关负责代理与归一化；
C++ 后端（ace-server）没有这些接口，界面会明确提示并禁用入口，不会静默失败。

| 能力 | 界面入口 | 说明 |
|---|---|---|
| **音频分析** | 音频编辑模式 → 源音频下方「分析音频」 | LM Codes（音频语义编码）与音乐理解（BPM / 调性 / 拍号 / 时长 / 风格 / 歌词） |
| **LoRA 训练** | 顶栏「训练」 | 数据集扫描 → 预处理 → 训练（rank / alpha / 轮数 / 学习率）→ 停止 → 导出适配器 |
| **LoRA 运行时** | 服务面板 → LoRA 适配器 | 加载适配器目录或 safetensors、启用停用、强度滑杆 |
| **质量评分 / LRC** | 每条结果下方的「评分」「LRC」按钮 | 评分与 LRC 需要给 acestep-api 打补丁，见 [docs/DEPLOY_ACESTEP_SCORING.md](docs/DEPLOY_ACESTEP_SCORING.md) |

本机（RTX 4060 8GB + `acestep-5Hz-lm-0.6B`）实测：音乐理解给出 `BPM 80 / E major / 4 拍 / folk`，
质量评分 `0.6178`（caption 0.9876、lyrics 0.0014），LRC 给到 `[00:07.18]The rain has stopped` 这样的真实时间轴。

### C++ 后端的进程管理

- 由 Node 拉起 `ace-server`，等待**真正就绪**（不是进程存活就当就绪）
- 端口预检：端口被占用时明确报错，而不是让请求超时
- 进程崩溃后不立即重启，下次任务自动重新拉起
- 推理进程的 stdout/stderr 实时转发到平台日志

## 架构

```
浏览器（React 19 + Vite）
   │  /api/*
   ▼
Node.js 网关（Express 5 + TypeScript）   任务历史：data/tasks.json
   │  HTTP
   ├──▶ python：acestep-api（默认 127.0.0.1:8001，任务由上游排队）
   ├──▶ cpp：ace-server（默认 127.0.0.1:8080，由 Node 拉起，任务在网关排队）
   └──▶ 云端大模型：OpenAI 兼容 /chat/completions（写词、润色）
```

浏览器只访问 Node 网关：音频经网关代理播放，推理服务的文件路径不会暴露给前端，推理服务也不需要开启跨域。

网关用统一的 `InferenceBackend` 接口抽象两种推理后端，路由层只依赖这个接口，不关心底层实现。

## 两种后端的能力差异

| 能力 | python | cpp |
|---|---|---|
| 文生音乐、翻唱、重绘、叠加音轨 | 支持 | 支持 |
| 音轨分离、编曲补全、参考音频 | 支持 | 不支持 |
| 输出格式 | mp3 / flac / wav / wav32 / opus / aac | mp3 / wav |
| 在线切换模型 | 支持 | 不支持（启动时固定） |
| 随机示例 | 来自推理服务 | 平台内置 |
| 进程由谁管理 | 自己启动 | **Node 自动拉起与守护** |
| 任务排队 | 上游排队 | 网关本地排队 |
| 歌词扩展 / 润色 | 语言模型 | 语言模型或云端模型（无模型时规则整理） |
| LoRA 运行时适配器 | 支持 | 不支持（返回 501） |
| 音频分析（LM Codes / 音乐理解） | 支持 | 不支持（返回 501） |
| LoRA 训练与数据集 | 支持 | 不支持（返回 501） |
| 质量评分 / LRC | 支持（需给 acestep-api 打补丁） | 不支持（返回 501） |

## 本地 Python 推理服务

不想单独装 Python 环境时，可以把官方推理服务装在项目目录里（`.acestep-py/`，已 gitignore）：

```bash
mkdir -p .acestep-py
git clone --depth 1 https://github.com/ACE-Step/ACE-Step-1.5.git .acestep-py/ACE-Step-1.5
cd .acestep-py/ACE-Step-1.5

# Windows + Python 3.12：把 uv 的解析环境锁到本机，避免为 3.11 分支拉 Linux 的 flash-attn wheel
# 在 pyproject.toml 的 [tool.uv] 里加：environments = ["sys_platform == 'win32' and python_version == '3.12'"]

uv sync --python 3.12
uv run acestep-download --dir ../checkpoints
```

然后用脚本启动（配置在 `.acestep-py/acestep-api.env`）：

```powershell
powershell -ExecutionPolicy ByPass -File scripts/start-python-backend.ps1
```

平台侧把 `.env` 改成 `INFERENCE_BACKEND=python` 即可对接。详见 [docs/DEPLOY_ACESTEP.md](docs/DEPLOY_ACESTEP.md)。


## 目录结构

```
Acestep15/
├── server/                     Express + TypeScript 网关
│   ├── src/
│   │   ├── backends/           推理后端抽象：python 与 cpp 两套实现
│   │   │   └── cpp/            ace-server 客户端、进程管理、本地任务队列
│   │   ├── clients/            acestep-api 的 HTTP 客户端
│   │   ├── llm/                云端大模型客户端（OpenAI 兼容）
│   │   ├── routes/             任务、音频代理、系统接口、扩展能力（LoRA / 分析 / 训练 / 评分）
│   │   ├── schemas/            请求校验与上游响应结构
│   │   ├── services/           任务状态归一化、歌词规则引擎、云端写词
│   │   ├── store/              任务历史存储
│   │   └── middleware/         统一错误处理
│   └── tests/                  单元与端到端测试（模拟两种推理服务 + 模拟云端）
├── web/                        React + Vite 前端
│   └── src/
│       ├── api/                网关请求与类型
│       ├── components/         界面组件
│       ├── hooks/              任务轮询、服务状态
│       └── lib/                表单转换、格式化
├── scripts/check-upstream.mjs  推理服务连通性检查
├── scripts/install.ps1         Windows 一键安装 / 启动脚本
├── scripts/install.sh          Linux / macOS 一键安装 / 启动脚本
├── scripts/setup-node.ps1      准备项目内的 portable Node.js（Windows）
├── scripts/setup-node.sh       同上（Linux / macOS）
├── scripts/start-platform.ps1  用项目内 Node 启动平台（Windows）
├── scripts/start-platform.sh   同上（Linux / macOS）
├── scripts/setup-python-backend.ps1  准备本地 Python 推理环境（Windows）
├── scripts/setup-python-backend.sh   准备本地 Python 推理环境（Linux / macOS）
├── scripts/prefetch-python-backend.ps1  预下载 portable Python、依赖与模型（Windows）
├── scripts/prefetch-python-backend.sh   预下载 portable Python、依赖与模型（Linux / macOS）
├── scripts/verify-prefetch.ps1     校验预下载的环境是否完整可用
├── scripts/verify-prefetch.sh      同上（Linux / macOS）
├── scripts/start-python-backend.ps1  启动本地 Python 推理服务
├── scripts/write-env.mjs       按参数生成 .env（端口等配置的唯一来源）
├── scripts/package-release.mjs 打一键安装包
├── config/                    各服务的配置模板
├── docs/DEPLOY.md              部署指南（安装包、端口、后台运行、升级回滚）
├── docs/DEPLOY_ACESTEP.md      Python 推理服务部署指南
├── docs/DEPLOY_ACESTEP_CPP.md  C++ 推理后端部署指南
├── docs/DEPLOY_ACESTEP_SCORING.md  质量评分与 LRC 的上游补丁说明
├── patches/                    给 acestep-api 的可选补丁
└── .env.example                平台配置模板
```

## 快速开始

**前置条件**

- 推理后端二选一：
  - Python：按 [docs/DEPLOY_ACESTEP.md](docs/DEPLOY_ACESTEP.md) 部署 `acestep-api`
  - C++：按 [docs/DEPLOY_ACESTEP_CPP.md](docs/DEPLOY_ACESTEP_CPP.md) 准备 `ace-server` 和 GGUF 模型

**Node.js 和 Python 都不用预装**：安装脚本会自己下载 portable 版本放进项目目录
（`.acestep-node/` 和 `.acestep-py/`），系统里有没有装、装的是哪份，都不影响。
唯一需要人工准备的是 **NVIDIA 驱动**（CUDA 运行时由 PyTorch 的 wheel 自带）。

Python 后端的环境由脚本一次备齐：

```powershell
# Windows：克隆官方仓库 + 装项目内 uv + 装 portable Python + 装依赖 + 下模型 + 写配置
powershell -ExecutionPolicy ByPass -File scripts\setup-python-backend.ps1
```

Node.js 想要项目内的版本：

```powershell
powershell -ExecutionPolicy ByPass -File scripts\setup-node.ps1
```

详见 [docs/DEPLOY_ACESTEP.md 的「CUDA 需要单独装吗？」](docs/DEPLOY_ACESTEP.md#11-cuda-需要单独装吗)。

**步骤**

```bash
# 1. 安装依赖
npm install

# 2. 创建配置文件（按需修改）
copy .env.example .env        # Windows
# cp .env.example .env        # Linux / macOS

# 3. 确认推理服务可达
npm run check:upstream

# 4. 开发模式：网关 http://127.0.0.1:3001 ，界面 http://localhost:5173
npm run dev
# 指定端口：npm run dev -- --port 5180 --api-port 3111

# 5. 生产模式：构建后由网关在同一端口提供界面与 API
npm run build
npm start
# 打开 http://127.0.0.1:3001
```

开发模式启动时会打印各端口：

```
  ACE-Step 1.5 Node.js 平台 · 开发环境
  ────────────────────────────────────────────
  前端界面      http://localhost:5180
  平台 API      http://127.0.0.1:3111
  推理服务      http://127.0.0.1:8001   （后端：python）
  ────────────────────────────────────────────
```

**也可以用一键安装包**（Releases 里有打包好的压缩包，端口可配）：

```bash
# Linux / macOS
./scripts/install.sh --port 3001 --backend python --python-port 8001
# Windows
powershell -ExecutionPolicy ByPass -File scripts\install.ps1 -Port 3001 -Backend python -PythonPort 9001
```

安装脚本会检查 Node → `npm ci` → 生成 `.env`（端口等参数）→ 构建 → 启动。
完整部署说明（后台运行、systemd、升级回滚、端口一览、常见问题）见 [docs/DEPLOY.md](docs/DEPLOY.md)。

**连推理服务一起装好**（加 `--setup-backend` / `-SetupBackend`）：

```bash
./scripts/install.sh --port 3001 --backend python --python-port 8001 --setup-backend
```

这一条命令把整条链路走完：装平台依赖 → 下载项目内的 **uv** → 下载 **portable Python** →
装推理依赖（8 GB）→ 下模型（11 GB）→ 启动平台并托管拉起 `acestep-api`。
装完直接访问 `http://127.0.0.1:3001` 就能用。

**机器上不需要预装 Python，不需要预装 uv，也不需要装 CUDA Toolkit** ——
整套 Python 环境都在 `.acestep-py/` 里，只要 NVIDIA 驱动就行。

**可选：接云端大模型写词**（显存不够加载语言模型时很有用）

```ini
# .env
CLOUD_LLM_BASE_URL=https://api.deepseek.com/v1
CLOUD_LLM_API_KEY=sk-xxxx
CLOUD_LLM_MODEL=deepseek-chat
```

改完重启平台即可，「扩展歌词」和「润色」会由云端模型完成。

## 网关 API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health/live` | 平台存活检查 |
| GET | `/api/health` | 平台与推理服务状态（推理服务离线时返回 `degraded`，HTTP 仍为 200）；`cloudLlm` 字段报告云端模型是否已配置 |
| GET | `/api/models` | DiT 与语言模型清单 |
| POST | `/api/models/init` | 切换模型 |
| GET | `/api/stats` | 推理服务队列统计 |
| POST | `/api/tasks` | 创建任务（JSON 或 multipart 上传音频），返回 202 |
| POST | `/api/tasks/query` | 批量查询任务进度 |
| GET | `/api/tasks` | 历史列表（`limit`、`offset`） |
| GET | `/api/tasks/:taskId` | 单个任务 |
| DELETE | `/api/tasks/:taskId` | 从历史中移除（Python 后端不删除推理服务上的文件；C++ 后端会删除本地音频） |
| DELETE | `/api/tasks` | 清空历史 |
| GET | `/api/audio/:audioId` | 音频流，支持 Range；`?download=1&filename=名称` 触发下载 |
| POST | `/api/format` | 润色描述与歌词（优先云端模型，其次本地语言模型，最后规则整理） |
| POST | `/api/lyrics` | 歌词扩展 / 优化 |
| POST | `/api/samples/random` | 随机示例 |
| GET | `/api/lora/status` | LoRA 适配器状态 |
| POST | `/api/lora/load` | 加载适配器（`lora_path`、`adapter_name?`） |
| POST | `/api/lora/unload` | 卸载适配器 |
| POST | `/api/lora/toggle` | 启用 / 停用适配器（`use_lora`） |
| POST | `/api/lora/scale` | 调整强度（`scale` 0–1、`adapter_name?`） |
| POST | `/api/analysis` | 音频分析：LM Codes 与音乐理解（`mode`: `codes`/`full`） |
| GET | `/api/training/status` | LoRA 训练状态（步数、轮数、loss、日志） |
| POST | `/api/training/start` | 启动 LoRA 训练 |
| POST | `/api/training/stop` | 停止训练 |
| POST | `/api/training/export` | 导出训练好的适配器 |
| POST | `/api/training/tensor-info` | 读取预处理张量目录信息 |
| POST | `/api/dataset/scan` | 扫描音频目录建立数据集 |
| POST | `/api/dataset/load` | 加载已有数据集 JSON |
| POST | `/api/dataset/preprocess` | 启动数据集预处理 |
| GET | `/api/dataset/preprocess/status` | 预处理进度 |
| POST | `/api/score` | 质量评分（`task_id`、`take_index?`） |
| POST | `/api/lrc` | 生成 LRC 歌词时间戳（`task_id`、`take_index?`） |
| GET | `/api/settings/cloud` | 读取云端模型设置（不含明文密钥） |
| PUT | `/api/settings/cloud` | 保存云端模型设置（界面上的「设置」页调用） |
| DELETE | `/api/settings/cloud` | 清除界面保存的配置，回到环境变量 |
| POST | `/api/settings/cloud/test` | 用当前配置做一次连通性测试 |
| GET | `/api/backends` | 当前推理后端与健康状态 |
| POST | `/api/backends/switch` | 切换推理后端（`backend`: `python` / `cpp`） |

### 一个端口对外

浏览器和脚本都只需要平台的端口。推理服务的接口由平台反向代理到 `/upstream/*`：

```bash
curl http://127.0.0.1:3001/upstream/health
curl http://127.0.0.1:3001/upstream/v1/models
```

代理是透明的（请求体、响应体、二进制音频都原样流式转发），所以第三方工具把地址指向
`http://127.0.0.1:3001/upstream` 就能用上完整的上游接口。

托管模式下，平台会自己给推理服务挑端口：配置里的端口被占用时会自动换一个并记日志，
所以部署时通常不用关心推理服务占哪个端口。

创建任务的参数沿用推理服务的 snake_case 命名（如 `prompt`、`lyrics`、`audio_duration`、`task_type`），完整列表见 `server/src/schemas/taskSchemas.ts`。

## 歌词扩展接口

`POST /api/lyrics` 用来扩写或整理歌词，界面上的「扩展歌词」按钮调的就是它。歌词文本可以由**云端大模型**来写，也可以由本地推理服务的语言模型来写，两者都没有时退化成规则整理。

`POST /api/format`（界面上的「润色」按钮）走同一套优先级：配置了云端密钥时由云端模型润色，否则用本地语言模型，本地没有语言模型时只做规则整理。

请求：

| 字段 | 类型 | 说明 |
|---|---|---|
| `prompt` | string | 必填，音乐描述，写新词时的依据 |
| `lyrics` | string | 现有歌词草稿，可为空 |
| `language` | string | 人声语言，如 `zh`、`en` |
| `duration` | number | 目标时长（秒），影响建议的段落数 |
| `sections` | number | 期望段落数（2–12） |
| `style` | `expand` / `polish` / `both` | 扩写、只整理段落，或两者都做 |

响应：

| 字段 | 说明 |
|---|---|
| `lyrics` | 处理后的歌词，统一了段落标签与空行 |
| `caption` / `bpm` / `keyScale` / `timeSignature` / `duration` / `vocalLanguage` | 顺带返回的元数据 |
| `engine` | `cloud` 表示由云端模型改写，`llm` 表示本地语言模型，`rule` 表示只做了规则整理 |
| `note` | 说明这次做了什么 |

三级降级顺序：

1. **云端大模型**（界面「设置」里配置了密钥，或 `.env` 里有 `CLOUD_LLM_API_KEY`）：走 OpenAI 兼容的 `/chat/completions` 接口，模型按提示词输出结构化 JSON，平台再统一段落格式。
2. **本地推理服务的语言模型**：Python 后端，或 C++ 后端配置了 `--lm`。
3. **规则整理**：解析已有段落标签、按常见歌曲结构（主歌/副歌/桥段）排版、复用你写过的句子。规则模式不会凭空写新词。

任何一级失败都会自动降级，并在 `note` 里说明原因。

`/api/format` 的响应结构相同，也带 `engine` 与 `note`：`engine` 为 `cloud` 表示云端模型润色，`llm` 表示本地语言模型，`rule` 表示只整理了段落结构。

```bash
curl -X POST http://127.0.0.1:3001/api/lyrics \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"温暖的独立民谣，木吉他与轻柔鼓点","lyrics":"[Verse 1]\n窗外的雨停了\n路灯亮起一片暖黄","language":"zh","duration":120,"style":"expand"}'
```

## 配置

所有配置通过环境变量或根目录 `.env` 提供，详见 `.env.example`。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `3001` | 平台监听地址与端口（界面与 API 共用这个端口） |
| `WEB_DEV_PORT` | `5173` | 开发模式（`npm run dev`）下前端 Vite 服务器的端口；被占用时自动往后找一个 |
| `INFERENCE_BACKEND` | `python` | 推理后端：`python` 或 `cpp` |
| `ACESTEP_BASE_URL` | `http://127.0.0.1:8001` | Python 后端的推理服务地址 |
| `ACESTEP_API_KEY` | 空 | Python 推理服务启用鉴权时填写相同密钥 |
| `ACESTEP_TIMEOUT_MS` | `120000` | Python 后端普通接口超时 |
| `ACESTEP_AUDIO_TIMEOUT_MS` | `600000` | Python 后端音频传输超时 |
| `CPP_SERVER_BIN` | 空 | `ace-server` 可执行文件路径 |
| `CPP_SERVER_HOST` / `CPP_SERVER_PORT` | `127.0.0.1` / `8080` | C++ 推理进程监听地址与端口 |
| `CPP_MODEL_DIR` | `models` | GGUF 模型目录 |
| `CPP_LM_MODEL` | 空 | 语言模型文件；留空则不加载语言模型 |
| `CPP_EMBEDDING_MODEL` / `CPP_DIT_MODEL` / `CPP_VAE_MODEL` | 空 | 合成管线三个模型，必须同时配置 |
| `CPP_MAX_BATCH` | `2` | 单次最多生成条数（1–9） |
| `CPP_AUTO_START` | `true` | 是否由 Node 拉起推理进程 |
| `CPP_STARTUP_TIMEOUT_MS` | `600000` | 等待推理进程就绪的超时 |
| `CPP_REQUEST_TIMEOUT_MS` | `1800000` | 单次语言模型 / 合成请求的超时 |
| `CPP_QUEUE_MAXSIZE` | `8` | 网关本地排队上限 |
| `CLOUD_LLM_BASE_URL` | `https://api.openai.com/v1` | 云端大模型地址（OpenAI 兼容） |
| `CLOUD_LLM_API_KEY` | 空 | 云端密钥；填了才启用云端歌词扩展 |
| `CLOUD_LLM_MODEL` | `gpt-4o-mini` | 云端模型名 |
| `CLOUD_LLM_TEMPERATURE` | `0.8` | 云端采样温度 |
| `CLOUD_LLM_TIMEOUT_MS` | `60000` | 云端请求超时 |
| `DATA_DIR` | `data` | 任务历史目录（C++ 后端的音频保存在其下的 `audio/`） |
| `HISTORY_LIMIT` | `500` | 最多保留的历史任务数 |
| `MAX_UPLOAD_MB` | `200` | 单个上传音频的大小上限 |
| `CORS_ORIGINS` | 空 | 允许跨域访问 API 的来源，留空表示仅同源 |
| `LOG_LEVEL` | `info` | 日志级别 |
| `WEB_DIST_DIR` | `web/dist` | 前端构建产物目录 |

C++ 后端其余参数（码率、VAE 分块、附加启动参数等）见 `.env.example` 与 [docs/DEPLOY_ACESTEP_CPP.md](docs/DEPLOY_ACESTEP_CPP.md)。

## npm 脚本与质量门禁

| 命令 | 内容 |
|---|---|
| `npm run dev` | 开发模式：网关 + 前端，端口可用 `--port` / `--api-port` 指定 |
| `npm run build` | 构建网关与前端 |
| `npm start` | 生产模式启动网关，同时提供前端静态文件 |
| `npm run lint` | ESLint（server、web、scripts） |
| `npm run typecheck` | 两个工作区的 `tsc --noEmit` |
| `npm test` | 网关测试（含模拟上游的端到端测试）、前端测试 |
| `npm run verify` | **= lint + typecheck + test，发布前必须全绿** |
| `npm run package` | 打一键安装包到 `release/`（tar.gz + zip） |
| `npm run check:upstream` | 打印推理服务与模型的加载状态 |

打包或部署前必须在本地跑完 `npm run verify`，任一步失败都不允许发布。当前测试规模：网关 132 项、前端 23 项。

仓库还带了一条 GitHub Actions（`.github/workflows/ci.yml`）：每次推送和 PR 都会在
Ubuntu / Windows × Node 22 / 24 上跑 `npm ci` → `npm run verify` → `npm run build`，
并检查 `patches/` 里的上游补丁仍是合法 Python、且能干净应用到官方仓库。

## 本机实测结论

在 RTX 4060 Laptop（8 GB 显存）、Windows、Vulkan 后端下实测：

- 后端用 Vulkan，自动选中 NVIDIA 显卡（未安装 CUDA 工具链）。
- DiT 用 Q4_K_M，`CPP_MAX_BATCH=1`；20 秒歌曲从提交到完成约 15 秒，输出 128 kbps MP3，播放、拖动、下载都正常。
- **8 GB 显存不要加载语言模型**：语言模型权重加 KV 缓存约占 2.5 GB，和合成管线一起加载会耗尽显存，VAE 解码极慢甚至崩溃（`ErrorOutOfDeviceMemory`）。
- 所以本机走「纯 DiT 模式」：写词与润色交给云端大模型或规则整理。

## 许可

MIT，见 [LICENSE](LICENSE)。本项目是 ACE-Step 1.5 的第三方 Node.js 平台，
与官方 [ACE-Step](https://github.com/ACE-Step/ACE-Step-1.5)（同为 MIT）没有隶属关系。

## 与官方 Gradio 界面的差异

本平台覆盖了 Gradio 界面的全部生成模式与核心参数，并额外接入了 Gradio 里没有 HTTP 接口的能力：

- **已接入**（需要给 acestep-api 打补丁）：质量评分、LRC 歌词时间戳 —— 见 [docs/DEPLOY_ACESTEP_SCORING.md](docs/DEPLOY_ACESTEP_SCORING.md)
- **已接入**（官方已有接口）：LoRA 运行时适配器、LoRA 训练与数据集、LM Codes、音频理解
- **未包含**，仍需使用官方 Gradio 界面或直接调用推理服务：
  - LM Codes 的手工编辑界面（平台只做展示与回填）
  - 数据集样本的逐条手工打标（平台只做扫描、预处理与训练）

## 常见问题

| 现象 | 原因与处理 |
|---|---|
| 界面提示「无法连接 C++ 推理服务」 | 推理进程没起来或端口不对：检查 `CPP_SERVER_BIN`、`CPP_SERVER_PORT`；平台会在下次生成时自动拉起 |
| 启动报「监听地址已被其他程序占用」 | 换 `CPP_SERVER_PORT`（例如 18080） |
| 生成很慢，尤其是最后的解码阶段 | 显存不足导致显卡借用系统内存：去掉语言模型、DiT 换更低量化、`CPP_MAX_BATCH=1`、缩短时长 |
| 「扩展歌词」只整理了段落，没有新词 | 说明本地没有语言模型：配置 `CLOUD_LLM_API_KEY` 接云端模型，或换更大显存的机器 |
| LoRA / 训练 / 分析按钮点了没反应 | 当前是 C++ 后端，这些能力只在 Python 后端（acestep-api）上有；C++ 会直接返回 501 |
| 评分或 LRC 报 400 | 上游没有对应的补丁接口，或语言模型未加载、该音频没有生成时保存的对齐工件，见 [docs/DEPLOY_ACESTEP_SCORING.md](docs/DEPLOY_ACESTEP_SCORING.md) |
| 任务失败提示「未加载所需管线」 | 合成需要三个模型同时配置（embedding / dit / vae）；润色和自动写词需要语言模型 |

## 安全说明

- 平台**没有内置登录鉴权**，默认只监听 `127.0.0.1`。需要多人或公网访问时，请放在带鉴权的反向代理后面，不要直接暴露端口。
- 设置页保存的 API Key 以明文放在 `data/cloud-llm.json`（该目录已 gitignore）。拿到这个文件就等于拿到密钥，别把它拷到别处。
- 音频代理只允许访问任务历史中记录的文件（通过不透明的音频 ID），无法用任意路径读取推理服务上的文件。
- 上传音频会先缓存在网关内存中再转发，文件越大占用内存越多，请按机器内存调整 `MAX_UPLOAD_MB`。
- 日志里 `cookie`、`authorization` 等敏感请求头会被脱敏成 `[已隐藏]`。
- Python 后端：从历史中删除任务不会删除推理服务上的音频文件，文件由推理服务按其自身策略清理。
- C++ 后端：生成的音频保存在 `data/audio/`；从历史中删除任务时会一并删除，超过 `HISTORY_LIMIT` 被淘汰的任务音频不会自动清理。`ace-server` 本身没有鉴权，只监听本机。
