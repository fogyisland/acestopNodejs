"""质量评分与 LRC 时间戳的 HTTP 接口（可选补丁）。

官方 ACE-Step 1.5 的 `acestep-api` 没有把「质量评分」和「LRC 歌词时间戳」暴露成 HTTP 接口，
它们只存在于 Gradio 界面里（`acestep/ui/gradio/events/results/`）。本文件把同样的能力
以薄接口的形式暴露出来，Node 网关再代理这些接口。

安装方式：

1. 把本文件复制到 acestep-api 源码目录：

       acestep/api/http/scoring_routes.py

2. 在 `acestep/api/route_setup.py` 里注册路由（与其它路由注册函数并列）：

       from acestep.api.http.scoring_routes import register_scoring_routes
       ...
       register_scoring_routes(
           app=app,
           verify_api_key=verify_api_key,
           wrap_response=wrap_response,
       )

3. 重启 acestep-api。

接口说明：

- `POST /v1/score`
    请求：{"audio_path": "/tmp/api_audio/xxx.mp3", "caption": "...", "lyrics": "...",
           "metadata": {...}, "score_scale": 0.1, "vocal_language": "zh", "duration": 180}
    响应：{"score": 0.83, "scores": {"caption": 0.9, "lyrics": 0.8, "metadata": 0.7},
           "report": "...", "dit_score": 0.75}

    评分用官方实现 `acestep.core.scoring.lm_score.calculate_pmi_score_per_condition`
    （PMI 质量评分，需要语言模型已加载）。如果该音频还有生成时保存的对齐工件，
    会额外给出 DiT 对齐评分。

- `POST /v1/lrc`
    请求：{"audio_path": "/tmp/api_audio/xxx.mp3", "vocal_language": "zh", "duration": 180,
           "inference_steps": 8, "seed": 42}
    响应：{"lrc_text": "[00:12.00]第一句歌词", "success": true}

    LRC 由 DiT 交叉注意力对齐生成（`handler.get_lyric_timestamp`），需要该音频在生成时
    保存过对齐工件（session artifacts）。没有工件时返回 400 并说明原因。

关于工件：官方在生成结果旁保存了 `*.json` 边车文件与 `session_artifact_file` 指向的张量文件，
本补丁通过 `acestep.ui.gradio.events.results.session_artifacts` 里的现成函数读取它们。
"""

from __future__ import annotations

from typing import Any, Callable, Dict, List, Optional

from fastapi import Depends, FastAPI
from pydantic import BaseModel, Field


class ScoreRequest(BaseModel):
    """请求体：音频路径 + 生成时使用的条件。"""

    audio_path: str = Field(..., description="推理服务上生成音频的路径（音频文件或其 JSON 边车）")
    caption: str = Field(default="", description="生成时使用的音乐描述")
    lyrics: str = Field(default="", description="生成时使用的歌词")
    metadata: Dict[str, Any] = Field(default_factory=dict, description="生成时使用的元数据")
    score_scale: float = Field(default=0.1, description="PMI 归一化系数")
    vocal_language: str = Field(default="", description="人声语言")
    duration: Optional[float] = Field(default=None, description="音频时长（秒）")
    inference_steps: int = Field(default=8, description="DiT 采样步数")
    seed: int = Field(default=42, description="随机种子")


class LrcRequest(BaseModel):
    """请求体：音频路径与对齐参数。"""

    audio_path: str = Field(..., description="推理服务上生成音频的路径（音频文件或其 JSON 边车）")
    vocal_language: str = Field(default="", description="人声语言")
    duration: Optional[float] = Field(default=None, description="音频时长（秒）")
    inference_steps: int = Field(default=8, description="DiT 采样步数")
    seed: int = Field(default=42, description="随机种子")


def _load_artifact(audio_path: str) -> Optional[Dict[str, Any]]:
    """读取该音频在生成时保存的对齐工件（没有则返回 None）。"""

    try:
        from acestep.ui.gradio.events.results.session_artifacts import (
            artifact_to_alignment_tensors,
            load_session_artifacts,
        )
    except Exception:  # pragma: no cover - 上游结构变化时给出明确错误
        return None

    try:
        artifact = load_session_artifacts(audio_path)
        return artifact_to_alignment_tensors(artifact)
    except Exception:
        return None


def _load_audio_codes(audio_path: str) -> Optional[str]:
    """从 JSON 边车里取回生成时的音频语义编码（LM Codes）。"""

    try:
        from acestep.ui.gradio.events.results.session_artifacts import get_audio_codes_from_sidecar
    except Exception:  # pragma: no cover
        return None

    try:
        return get_audio_codes_from_sidecar(audio_path)
    except Exception:
        return None


def _encode_audio_to_codes(handler: Any, audio_path: str) -> Optional[str]:
    """没有边车时，用 DiT 的音频编码器现算一份 LM Codes。"""

    if handler is None:
        return None
    try:
        codes = handler.convert_src_audio_to_codes(audio_path)
    except Exception:  # pragma: no cover - 编码失败时按"没有 codes"处理
        return None
    if isinstance(codes, str) and codes.strip():
        return codes
    return None


def register_scoring_routes(
    app: FastAPI,
    verify_api_key: Callable[..., Any],
    wrap_response: Callable[..., Dict[str, Any]],
) -> None:
    """注册评分与 LRC 路由。"""

    @app.post("/v1/score")
    async def score_endpoint(request: ScoreRequest, _: None = Depends(verify_api_key)):
        """计算音乐质量评分（PMI 质量评分 + 可选的 DiT 对齐评分）。"""

        from acestep.core.scoring.lm_score import calculate_pmi_score_per_condition

        llm = getattr(app.state, "llm_handler", None)
        if llm is None or not getattr(llm, "llm_initialized", False):
            return wrap_response(None, code=400, error="语言模型未加载，无法计算 PMI 评分。")

        handler = getattr(app.state, "handler", None)

        codes = _load_audio_codes(request.audio_path)
        if codes is None:
            # 没有边车（例如旧版本生成的音频），用 DiT 编码器现算一份 codes
            codes = _encode_audio_to_codes(handler, request.audio_path)
        if codes is None:
            return wrap_response(None, code=400, error="无法获取该音频的 LM Codes，无法计算评分。")

        scores, final_score, report = calculate_pmi_score_per_condition(
            llm,
            codes,
            caption=request.caption,
            lyrics=request.lyrics,
            metadata=request.metadata or {},
            score_scale=request.score_scale,
        )

        payload: Dict[str, Any] = {
            "score": final_score,
            "scores": scores,
            "report": report,
            "audio_codes_available": True,
        }

        # 有对齐工件时，额外给出 DiT 对齐评分
        tensors = _load_artifact(request.audio_path)
        if handler is not None and tensors is not None and request.lyrics.strip():
            try:
                dit_result = handler.get_lyric_score(
                    **tensors,
                    vocal_language=request.vocal_language or "en",
                    inference_steps=request.inference_steps,
                    seed=request.seed,
                )
                if isinstance(dit_result, dict) and dit_result.get("success"):
                    payload["dit_score"] = dit_result.get("dit_score")
                    payload["dit_report"] = dit_result.get("report") or dit_result.get("alignment_report")
            except Exception as exc:  # pragma: no cover - 对齐失败不影响 PMI 评分
                payload["dit_error"] = str(exc)

        return wrap_response(payload)

    @app.post("/v1/lrc")
    async def lrc_endpoint(request: LrcRequest, _: None = Depends(verify_api_key)):
        """生成带时间轴的 LRC 歌词（需要生成时保存的对齐工件）。"""

        # 对齐要跑一遍 DiT，模型没加载时先按需初始化
        try:
            from acestep.api.job_runtime_state import ensure_models_initialized

            await ensure_models_initialized(app.state)
        except Exception as exc:  # pragma: no cover - 初始化失败时给出明确原因
            return wrap_response(None, code=503, error=f"模型初始化失败：{exc}")

        handler = getattr(app.state, "handler", None)
        if handler is None or getattr(handler, "model", None) is None:
            return wrap_response(None, code=400, error="模型未初始化。")

        tensors = _load_artifact(request.audio_path)
        if tensors is None:
            return wrap_response(
                None,
                code=400,
                error="该音频没有生成时保存的对齐工件，无法生成 LRC。请用同一个 acestep-api 重新生成该音频。",
            )

        try:
            result = handler.get_lyric_timestamp(
                **tensors,
                total_duration_seconds=float(request.duration or 0.0),
                vocal_language=request.vocal_language or "en",
                inference_steps=request.inference_steps,
                seed=request.seed,
            )
        except Exception as exc:
            return wrap_response(None, code=500, error=f"LRC 生成失败：{exc}")

        if not isinstance(result, dict):
            return wrap_response(None, code=500, error="LRC 生成失败：对齐结果格式异常。")
        if not result.get("success", False):
            return wrap_response(None, code=500, error=result.get("error") or "LRC 生成失败。")

        sentences: List[Any] = result.get("sentence_timestamps") or []
        return wrap_response(
            {
                "lrc_text": result.get("lrc_text", ""),
                "sentence_timestamps": [sentence.__dict__ if hasattr(sentence, "__dict__") else str(sentence) for sentence in sentences],
                "success": True,
            }
        )
