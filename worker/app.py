"""FastAPI GPU worker: TTS + MuseTalk lipsync.

Exposes three endpoints that the Node.js control server calls:

    POST /tts       { text, ref_audio_url?, ref_text?, engine?, lang? }
                    -> { audio_url }
    POST /lipsync   { audio_url, source_video_url }
                    -> { video_url }
    POST /speak     { text, source_video_url, ... }   (combined path)
                    -> { audio_url, video_url }
    GET  /health    -> { ok, engines, gpu }

Inputs are URLs. The worker downloads them to a local cache, runs
inference, and returns a URL that points at the generated file served
by this same FastAPI app under /outputs.
"""
from __future__ import annotations

import logging
import os
import time
import uuid
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from engines import lipsync_musetalk, tts_piper, tts_xtts
from utils.download import download_to

# ─── Config ───────────────────────────────────────────────────────────────────
LOG = logging.getLogger("worker")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

CACHE_DIR = Path(os.environ.get("WORKER_CACHE_DIR", "/data/cache"))
OUTPUTS_DIR = Path(os.environ.get("WORKER_OUTPUTS_DIR", "/data/outputs"))
CACHE_DIR.mkdir(parents=True, exist_ok=True)
OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)

PUBLIC_BASE_URL = os.environ.get("WORKER_PUBLIC_BASE_URL", "http://worker:8000").rstrip("/")
AUTH_TOKEN = os.environ.get("WORKER_TOKEN", "")
DEFAULT_TTS_ENGINE = os.environ.get("TTS_ENGINE", "piper").lower()


# ─── Schemas ──────────────────────────────────────────────────────────────────
class TTSRequest(BaseModel):
    text: str
    ref_audio_url: str | None = None
    ref_text: str | None = None
    engine: str | None = None
    lang: str | None = None


class LipsyncRequest(BaseModel):
    audio_url: str
    source_video_url: str


class SpeakRequest(BaseModel):
    text: str
    source_video_url: str
    ref_audio_url: str | None = None
    ref_text: str | None = None
    engine: str | None = None
    lang: str | None = None


# ─── App ──────────────────────────────────────────────────────────────────────
app = FastAPI(title="Avatar Worker", version="0.1.0")
app.mount("/outputs", StaticFiles(directory=str(OUTPUTS_DIR)), name="outputs")


@app.middleware("http")
async def auth_middleware(request: Request, call_next):
    if AUTH_TOKEN and not request.url.path.startswith("/outputs"):
        header = request.headers.get("authorization", "")
        if header != f"Bearer {AUTH_TOKEN}":
            return JSONResponse({"error": "unauthorized"}, status_code=401)
    return await call_next(request)


def _output_url(filename: str) -> str:
    return f"{PUBLIC_BASE_URL}/outputs/{filename}"


def _pick_tts_engine(requested: str | None) -> str:
    engine = (requested or DEFAULT_TTS_ENGINE or "piper").lower()
    if engine not in {"piper", "xtts"}:
        raise HTTPException(400, f"unknown tts engine: {engine}")
    return engine


# ─── Endpoints ────────────────────────────────────────────────────────────────
@app.get("/health")
def health():
    return {
        "ok": True,
        "engines": {
            "tts_default": DEFAULT_TTS_ENGINE,
            "tts_available": ["piper", "xtts"],
            "lipsync": "musetalk",
        },
        "gpu": lipsync_musetalk.gpu_info(),
        "paths": {
            "cache": str(CACHE_DIR),
            "outputs": str(OUTPUTS_DIR),
            "public_base_url": PUBLIC_BASE_URL,
        },
    }


@app.post("/tts")
def tts(req: TTSRequest):
    if not req.text.strip():
        raise HTTPException(400, "text is empty")
    engine = _pick_tts_engine(req.engine)

    t0 = time.time()
    ref_audio_path = None
    if req.ref_audio_url:
        ref_audio_path = download_to(req.ref_audio_url, CACHE_DIR)

    out_filename = f"tts-{uuid.uuid4().hex}.wav"
    out_path = OUTPUTS_DIR / out_filename

    if engine == "piper":
        tts_piper.synthesize(req.text, out_path, lang=req.lang)
    else:  # xtts
        tts_xtts.synthesize(
            req.text,
            out_path,
            ref_audio_path=ref_audio_path,
            lang=req.lang or "ru",
        )

    LOG.info("tts done engine=%s t=%.2fs file=%s", engine, time.time() - t0, out_filename)
    return {"audio_url": _output_url(out_filename), "engine": engine}


@app.post("/lipsync")
def lipsync(req: LipsyncRequest):
    t0 = time.time()
    audio_path = download_to(req.audio_url, CACHE_DIR)
    video_path = download_to(req.source_video_url, CACHE_DIR)

    out_filename = f"ls-{uuid.uuid4().hex}.mp4"
    out_path = OUTPUTS_DIR / out_filename
    lipsync_musetalk.animate(
        source_video_path=video_path,
        audio_path=audio_path,
        output_path=out_path,
    )

    LOG.info("lipsync done t=%.2fs file=%s", time.time() - t0, out_filename)
    return {"video_url": _output_url(out_filename)}


@app.post("/speak")
def speak(req: SpeakRequest):
    t0 = time.time()
    engine = _pick_tts_engine(req.engine)

    ref_audio_path = None
    if req.ref_audio_url:
        ref_audio_path = download_to(req.ref_audio_url, CACHE_DIR)
    video_path = download_to(req.source_video_url, CACHE_DIR)

    audio_filename = f"tts-{uuid.uuid4().hex}.wav"
    audio_path = OUTPUTS_DIR / audio_filename
    if engine == "piper":
        tts_piper.synthesize(req.text, audio_path, lang=req.lang)
    else:
        tts_xtts.synthesize(
            req.text,
            audio_path,
            ref_audio_path=ref_audio_path,
            lang=req.lang or "ru",
        )

    video_filename = f"ls-{uuid.uuid4().hex}.mp4"
    video_out = OUTPUTS_DIR / video_filename
    lipsync_musetalk.animate(
        source_video_path=video_path,
        audio_path=audio_path,
        output_path=video_out,
    )

    LOG.info("speak done t=%.2fs audio=%s video=%s", time.time() - t0, audio_filename, video_filename)
    return {
        "audio_url": _output_url(audio_filename),
        "video_url": _output_url(video_filename),
        "engine": engine,
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "8000")))
