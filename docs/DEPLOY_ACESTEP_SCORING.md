# 质量评分与 LRC 时间戳（需要给 acestep-api 打补丁）

官方 ACE-Step 1.5 的 **质量评分** 和 **LRC 歌词时间戳** 只存在于 Gradio 界面里
（`acestep/ui/gradio/events/results/`），`acestep-api` 没有对应的 HTTP 接口。
本目录提供一个可选补丁，把这两个能力暴露成接口，Node 网关再代理它们。

- 补丁文件：[`patches/acestep-api-scoring-routes.py`](../patches/acestep-api-scoring-routes.py)
- 网关侧接口：`POST /api/score`、`POST /api/lrc`（见 README 的网关 API 表）

## 原理

| 能力 | 官方实现 | 需要的输入 | 额外要求 |
|---|---|---|---|
| 质量评分 | `acestep.core.scoring.lm_score.calculate_pmi_score_per_condition` | 音频的 LM Codes、描述、歌词、元数据 | 语言模型已加载 |
| DiT 对齐评分 | `handler.get_lyric_score` | 生成时保存的对齐工件 | 生成时保存了工件 |
| LRC | `handler.get_lyric_timestamp` | 生成时保存的对齐工件 | 生成时保存了工件 |

官方在生成结果旁保存了 `*.json` 边车文件和 `session_artifact_file` 指向的张量文件
（`acestep.ui.gradio.events.results.session_artifacts`），补丁直接复用这些现成函数读取，
不需要改动生成流程。

## 安装

1. 找到 acestep-api 的源码目录（通常是 `ACE-Step-1.5/acestep-api`），把补丁文件复制进去：

   ```bash
   cp patches/acestep-api-scoring-routes.py <acestep-api>/acestep/api/http/scoring_routes.py
   ```

2. 在 `<acestep-api>/acestep/api/route_setup.py` 里注册路由。找到其它路由注册调用的位置，
   加上：

   ```python
   from acestep.api.http.scoring_routes import register_scoring_routes
   ```

   ```python
   register_scoring_routes(
       app=app,
       verify_api_key=verify_api_key,
       wrap_response=wrap_response,
   )
   ```

3. 重启 acestep-api，用下面的命令确认接口已就位：

   ```bash
   curl -X POST http://127.0.0.1:8001/v1/score \
     -H 'Content-Type: application/json' \
     -d '{"audio_path":"/tmp/api_audio/xxx.mp3","lyrics":"[Verse]\nhello"}'
   ```

4. 平台侧无需改动，重启 Node 网关即可。

## 注意事项

- 补丁按官方 `main` 分支的接口编写（`acestep/core/scoring`、`session_artifacts`、`handler.get_lyric_*`）。
  如果你的 acestep-api 版本较旧，函数名可能有出入，需要按报错调整。
- 评分需要**语言模型已加载**；没有加载时接口返回 400 并说明原因。
- LRC 需要该音频在生成时保存过对齐工件。用同一个 acestep-api 生成的音频才有；
  否则返回 400，提示重新生成。
- 本补丁未经本机完整验证（开发机是 C++ 后端，没有部署 Python 推理服务），
  首次接入时请先用上面的 curl 验证接口可用，再在界面上使用。
- C++ 后端（ace-server）没有这些能力：网关会直接返回 501 并提示切换后端。
