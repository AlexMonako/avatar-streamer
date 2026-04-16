"""Piper TTS engine (CPU, fast, free).

Piper is a neural TTS that runs in real-time on CPU. We use it as the
default engine because it needs zero GPU budget and starts in <1s.

Voice models are downloaded once at container start via
`download_weights.sh`. The per-voice .onnx + .onnx.json files must live
in PIPER_VOICES_DIR (default /models/piper).

Russian (`ru_RU-irina-medium`) and English (`en_US-lessac-medium`) are
pre-downloaded by default. Pass `lang="ru"` / `lang="en"` to pick.
"""
from __future__ import annotations

import os
import subprocess
import wave
from pathlib import Path

PIPER_VOICES_DIR = Path(os.environ.get("PIPER_VOICES_DIR", "/models/piper"))
PIPER_BINARY = os.environ.get("PIPER_BINARY", "piper")
DEFAULT_LANG = os.environ.get("PIPER_DEFAULT_LANG", "ru")

# Map language code -> voice model filename prefix. Expand as needed.
LANG_MODELS = {
    "ru": os.environ.get("PIPER_VOICE_RU", "ru_RU-irina-medium"),
    "en": os.environ.get("PIPER_VOICE_EN", "en_US-lessac-medium"),
}


def _model_path(lang: str) -> Path:
    model_name = LANG_MODELS.get(lang, LANG_MODELS[DEFAULT_LANG])
    path = PIPER_VOICES_DIR / f"{model_name}.onnx"
    if not path.exists():
        raise FileNotFoundError(
            f"Piper voice model not found at {path}. "
            f"Run worker/download_weights.sh or set PIPER_VOICES_DIR."
        )
    return path


def synthesize(text: str, output_path: Path, lang: str | None = None) -> Path:
    """Synthesize `text` to a 22050 Hz mono WAV file at output_path."""
    lang = (lang or DEFAULT_LANG).lower()
    model = _model_path(lang)
    config = Path(str(model) + ".json")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    # piper CLI: reads text from stdin, writes WAV to --output_file
    proc = subprocess.run(
        [
            PIPER_BINARY,
            "--model",
            str(model),
            "--config",
            str(config),
            "--output_file",
            str(output_path),
        ],
        input=text.encode("utf-8"),
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"piper failed: {proc.stderr.decode('utf-8', errors='replace')[:500]}")
    if not output_path.exists() or output_path.stat().st_size == 0:
        raise RuntimeError("piper produced empty output")
    _validate_wav(output_path)
    return output_path


def _validate_wav(path: Path) -> None:
    with wave.open(str(path), "rb") as wf:
        frames = wf.getnframes()
        if frames == 0:
            raise RuntimeError("piper output has zero frames")
