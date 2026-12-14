# 使用 C++ 推理后端（ace-server）

平台可以由 Node 拉起并管理 C++/GGML 实现的 `ace-server`，不依赖 Python。本文是按官方仓库 [ACE-Music/acestep.vst3](https://github.com/ACE-Music/acestep.vst3) 的发布包在本机实测后整理的。

## 与 Python 后端的区别

| 项目 | python（acestep-api） | cpp（ace-server） |
|---|---|---|
| 部署 | 需要 Python 3.11–3.12 环境 | 解压预编译包即可 |
| 任务排队 | 推理服务自己排队 | 网关在本地排队，逐个执行 |
| 接口 | 异步：提交任务 → 轮询结果 | 同步：请求一直挂到音频生成完 |
| 支持的任务 | 文生音乐、翻唱、重绘、音轨分离、叠加音轨、编曲补全 | 文生音乐、翻唱、重绘、叠加音轨 |
| 参考音频 | 支持 | 不支持（需要时改用“翻唱”并上传源音频） |
| 输出格式 | mp3 / flac / wav / wav32 / opus / aac | mp3 / wav |
| 在线切换模型 | 支持 | 不支持，模型在进程启动时固定 |
| 随机示例 | 来自推理服务 | 平台内置 |
| 音频文件 | 在推理服务上 | 由网关保存在 `data/audio/` |

## 1. 获取可执行文件

下载官方预编译包（v0.1.0）：

| 平台 | 文件 | 大小 |
|---|---|---|
| Windows x64 | `acestep-windows-x64.zip` | 131 MB |
| Linux x64 | `acestep-linux-x64.tar.gz` | 140 MB |
| macOS arm64 | `acestep-macos-arm64-metal.tar.gz` | 6 MB |

下载地址形如 `https://github.com/ACE-Music/acestep.vst3/releases/download/v0.1.0/acestep-windows-x64.zip`。

Windows 包校验值（SHA-256）：

```
636f1d9bb7b8966f0a0c35dfad0f19edb122cb6e79f7d9a00232f4b51e7b4108
```

```powershell
Get-FileHash .\acestep-windows-x64.zip -Algorithm SHA256
Expand-Archive .\acestep-windows-x64.zip -DestinationPath .\bin
```

包里包含 `ace-server.exe` 以及 CUDA、Vulkan、CPU 三套 GGML 后端。程序启动时自动选择可用的后端：没有安装 CUDA 工具链时会使用 Vulkan，有独立显卡时自动选独立显卡。

> 需要自己编译时：仓库带 `ggml` 子模块，用 CMake 构建，CUDA 加 `-DGGML_CUDA=ON`，Vulkan 加 `-DGGML_VULKAN=ON`。

## 2. 下载模型

模型是 GGUF 格式，放在 HuggingFace 的 `Serveurperso/ACE-Step-1.5-GGUF`。国内网络可以用镜像 `https://hf-mirror.com/Serveurperso/ACE-Step-1.5-GGUF/resolve/main/<文件名>`。

| 文件 | 用途 | 大小 |
|---|---|---|
| `vae-BF16.gguf` | VAE 解码（必需） | 322 MB |
| `Qwen3-Embedding-0.6B-Q8_0.gguf` | 文本编码器（必需） | 748 MB |
| `acestep-v15-turbo-Q4_K_M.gguf` | DiT，量化最小（必需，三选一） | 1.4 GB |
| `acestep-v15-turbo-Q8_0.gguf` | DiT，质量更好 | 2.4 GB |
| `acestep-5Hz-lm-0.6B-Q8_0.gguf` | 语言模型（可选） | 677 MB |
| `acestep-5Hz-lm-4B-Q8_0.gguf` | 语言模型，更强 | 4.2 GB |
| `acestep-v15-sft-Q8_0.gguf` | SFT 版 DiT，重绘效果更好 | 未实测 |
| `acestep-v15-base-Q8_0.gguf` | Base 版 DiT，叠加音轨（lego）必需 | 未实测 |

合成管线三个模型（VAE、文本编码器、DiT）必须同时配置。语言模型留空则不加载：没有它时不能自动写词和润色（可以改用云端大模型，见下文），生成时按纯 DiT 模式处理（没有歌词就生成无人声版本）。

## 3. 配置

在平台根目录的 `.env` 中：

```ini
INFERENCE_BACKEND=cpp
CPP_SERVER_BIN=.acestep-cpp/bin/ace-server.exe
CPP_SERVER_HOST=127.0.0.1
CPP_SERVER_PORT=18080
CPP_MODEL_DIR=.acestep-cpp/models
CPP_EMBEDDING_MODEL=Qwen3-Embedding-0.6B-Q8_0.gguf
CPP_DIT_MODEL=acestep-v15-turbo-Q4_K_M.gguf
CPP_VAE_MODEL=vae-BF16.gguf
CPP_MAX_BATCH=1
CPP_AUTO_START=true
```

- `CPP_SERVER_PORT` 默认 8080，经常被其他程序占用，换一个空闲端口即可。平台在拉起进程前会检查端口，被占用时直接报错。
- `CPP_AUTO_START=true` 时由 Node 负责拉起、监控和关闭推理进程；改成 `false` 则由你自己启动 `ace-server`，平台只连接它。
- 其余参数（码率、VAE 分块、语言模型上下文长度等）见 `.env.example`。

## 4. 启动与验证

```bash
npm run check:upstream   # 打印合成管线、语言模型的加载状态
npm start                # 生产模式，界面与 API 都在 http://127.0.0.1:3001
# 或 npm run dev         # 开发模式，界面 http://localhost:5173
```

平台启动后会在后台拉起 `ace-server`，加载模型大约需要 15 秒，这段时间界面显示“推理服务离线”，加载完成后自动变为在线。进程日志会带上 `source: ace-server` 字段。

## 5. 本机实测（RTX 4060 Laptop，8 GB 显存）

- 后端：Vulkan，自动选中 NVIDIA 显卡（未安装 CUDA 工具链，无需安装）。
- 配置：合成管线 + turbo DiT（Q4_K_M），**不加载语言模型**，`CPP_MAX_BATCH=1`。
- 结果：20 秒歌曲从提交到完成约 15 秒，输出 128 kbps MP3；播放、拖动、下载都正常。

8 GB 显存下的结论：

- **不要加载语言模型**。语言模型权重加 KV 缓存约占 2.5 GB，和合成管线一起加载后显存耗尽，VAE 解码会极慢或直接崩溃（进程日志出现 `ErrorOutOfDeviceMemory`）。
- DiT 用 Q4_K_M（已实测），`CPP_MAX_BATCH=1`。更高量化和语言模型在这台机器上没有验证通过，需要更大的显存。
- 写词和润色改用**云端大模型**：在 `.env` 里配置 `CLOUD_LLM_BASE_URL`、`CLOUD_LLM_API_KEY`、`CLOUD_LLM_MODEL`（OpenAI 兼容接口），平台的「扩展歌词」和「润色」就由云端模型完成，不再需要本地语言模型；没有配置云端密钥时，这两个功能退化成段落结构整理。

## 6. 工作原理

1. 创建任务时，网关校验参数、把上传的音频存到 `data/tmp/`，任务进入本地队列。
2. 队列逐个执行：需要语言模型时先调 `/lm` 生成歌曲蓝图，再调 `/synth` 合成；带源音频的任务（翻唱、重绘、叠加音轨）直接调 `/synth` 并附上音频。
3. 音频保存到 `data/audio/`，任务标记为完成。
4. 推理进程崩溃后不会立刻重启，下一次任务会自动重新拉起；失败的任务会在错误信息里附上进程最后的输出。
5. 平台重启时，上次没跑完的任务会标记为“已中断”。

## 7. 常见问题

| 现象 | 原因与处理 |
|---|---|
| 启动时报“监听地址已被其他程序占用” | 换 `CPP_SERVER_PORT` |
| 任务失败，提示 `ErrorOutOfDeviceMemory` 或进程退出 | 显存不足：去掉语言模型、DiT 换更低量化、`CPP_MAX_BATCH=1`、缩短时长 |
| 生成很慢，尤其是最后的解码阶段 | 显存不足导致显卡借用系统内存，按上一条处理 |
| 任务失败，提示“未加载所需管线” | 配置里缺模型：合成需要三个模型同时配置；润色和自动写词需要语言模型 |
| 提示“不支持在线切换” | C++ 后端的模型在启动时固定，改 `.env` 后重启平台 |
| 进程反复重启 | 看 `source: ace-server` 的日志，通常是模型文件损坏或显存不足 |
