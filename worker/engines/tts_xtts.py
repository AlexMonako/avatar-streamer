"""Coqui XTTS v2 TTS engine (GPU, voice cloning).

XTTS produces natural-sounding speech and can clone a reference voice
from a 6-20 second sample. Use this when you want the avatar to sound
like a specific person.

Model is loaded lazily on first call so that workers that only ever
use Piper never pay the ~2 GB model load cost.
"""
from __future__ import annotations

import logging
import os
import threading
from pathlib import Path

LOG = logging.getLogger("tts_xtts")

XTTS_MODEL_NAME = os.environ.get("XTTS_MODEL", "tts_models/multilingual/multi-dataset/xtts_v2")
XTTS_USE_GPU = os.environ.get("XTTS_USE_GPU", "1") == "1"

_lock = threading.Lock()
_tts = None  # lazy TTS() instance


def _get_tts():
    global _tts
    if _tts is not None:
        return _tts
    with _lock:
        if _tts is None:
            # Import inside lock to avoid loading torch unless needed.
            from TTS.api import TTS  # type: ignore

            LOG.info("Loading XTTS v2 (gpu=%s) — this may take ~30s", XTTS_USE_GPU)
            _tts = TTS(XTTS_MODEL_NAME, gpu=XTTS_USE_GPU)
    return _tts


def synthesize(
    text: str,
    output_path: Path,
    ref_audio_path: Path | None = None,
    lang: str = "ru",
) -> Path:
    """Generate speech at `output_path`. Clones `ref_audio_path` if given."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tts = _get_tts()

    kwargs = {
        "text": text,
        "language": lang,
        "file_path": str(output_path),
    }
    if ref_audio_path is not None:
        kwargs["speaker_wav"] = str(ref_audio_path)

    tts.tts_to_file(**kwargs)

    if not output_path.exists() or output_path.stat().st_size == 0:
        raise RuntimeError("xtts produced empty output")
    return output_path
