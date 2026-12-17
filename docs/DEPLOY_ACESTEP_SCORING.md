# 质量评分与 LRC 时间戳（给 acestep-api 打补丁）

官方 ACE-Step 1.5 的 **质量评分** 和 **LRC 歌词时间戳** 只存在于 Gradio 界面里
（`acestep/ui/gradio/events/results/`），`acestep-api` 没有对应的 HTTP 接口。
本目录提供两个补丁把它们暴露成接口，Node 网关再代理。

- 补丁一：[`patches/acestep-api-scoring-routes.py`](../patches/acestep-api-scoring-routes.py) —— 新增 `/v1/score`、`/v1/lrc`
- 补丁二：[`patches/acestep-api-session-artifacts.patch`](../patches/acestep-api-session-artifacts.patch) —— 让 API 在保存音频时同时保存对齐工件与 JSON 边车

对应网关接口：`POST /api/score`、`POST /api/lrc`（见 README 的网关 API 表）。

## 原理

| 能力 | 官方实现 | 需要的输入 | 额外要求 |
|---|---|---|---|
| 质量评分（PMI） | `acestep.core.scoring.lm_score.calculate_pmi_score_per_condition` | 音频的 LM Codes、描述、歌词、元数据 | 语言模型已加载 |
| DiT 对齐评分 | `handler.get_lyric_score` | 生成时保存的对齐工件 | 补丁二已生效 |
| LRC | `handler.get_lyric_timestamp` | 生成时保存的对齐工件 | 补丁二已生效 |

Gradio 流程本来就会把对齐工件（`pred_latents`、`encoder_hidden_states`、`encoder_attention_mask`、
`context_latents`、`lyric_token_ids`）存成 `.session.npz`，并写一个同名 `.json` 边车；
但 API 流程只保存音频文件，所以补丁二把同样的动作补到 API 侧。

## 安装

### 1. 复制路由模块

```bash
cp patches/acestep-api-scoring-routes.py <acestep-api>/acestep/api/http/scoring_routes.py
```

### 2. 注册路由

在 `<acestep-api>/acestep/api/route_setup.py` 里加一行导入：

```python
from acestep.api.http.scoring_routes import register_scoring_routes
```

并在 `register_lora_routes(...)` 旁边调用：

```python
register_scoring_routes(app=app, verify_api_key=verify_api_key, wrap_response=wrap_response)
```

### 3. 打上工件保存补丁

```bash
cd <acestep-api>
git apply /path/to/patches/acestep-api-session-artifacts.patch
```

这个补丁改的是 `acestep/inference.py`：保存音频后，把对齐工件写成同名的 `.session.npz`，
并写一个同名 `.json` 边车（里面带 `audio_codes` 和 `session_artifact_file`）。

### 4. 重启 acestep-api

```bash
uv run --no-sync acestep-api
```

## 验证

```bash
# 1. 先生成一首歌（工件和边车在保存音频时一起落盘）
curl -X POST http://127.0.0.1:8001/release_task \
  -H 'Content-Type: application/json' \
  -d '{"caption":"gentle fingerpicked acoustic folk","lyrics":"[Verse 1]\nThe rain has stopped","audio_duration":15,"vocal_language":"en"}'

# 2. 评分
curl -X POST http://127.0.0.1:8001/v1/score \
  -H 'Content-Type: application/json' \
  -d '{"audio_path":"/tmp/api_audio/xxx.mp3","lyrics":"[Verse 1]\nThe rain has stopped"}'

# 3. LRC
curl -X POST http://127.0.0.1:8001/v1/lrc \
  -H 'Content-Type: application/json' \
  -d '{"audio_path":"/tmp/api_audio/xxx.mp3","vocal_language":"en","duration":15}'
```

## 本机实测结果

Windows + RTX 4060 8GB + `acestep-5Hz-lm-0.6B`（`pt` 后端）：

| 接口 | 结果 |
|---|---|
| `POST /v1/score` | `score=0.6178`，分项 `caption=0.9876`、`lyrics=0.0014`，附官方 PMI 报告文本 |
| `POST /v1/lrc` | `[00:00.00][Verse 1]`、`[00:07.18]The rain has stopped`、`[00:07.58]Streetlights glow like warm honey` |

网关侧同样验证通过：`POST /api/score` 与 `POST /api/lrc` 能拿到上面的结果。

## 注意事项

- 评分需要**语言模型已加载**；没加载时接口返回 400 并说明原因。
- LRC 需要该音频在生成时保存过对齐工件。没有工件时返回 400，提示重新生成；
  老音频可以用 `extract_codes_only` 重新编码一次，但那样仍然没有对齐工件。
- 音频边车里的 `audio_codes` 缺失时，补丁会用 DiT 的音频编码器现算一份 codes 再评分。
- 补丁按官方 `main` 分支的接口编写，函数名变动时需要按报错调整。
- C++ 后端（ace-server）没有这些能力：网关会直接返回 501 并提示切换后端。
