"""MuseTalk lipsync engine (self-hosted on GPU).

This wraps the upstream MuseTalk repository (TMElyralab/MuseTalk). We
don't try to re-implement inference — instead we drive MuseTalk's own
`scripts/inference.py` via subprocess using a temp YAML config, the
same workflow their README recommends for batch dubbing.

Environment variables
---------------------
MUSETALK_REPO_DIR   path to a cloned MuseTalk repo (default /opt/MuseTalk)
MUSETALK_WEIGHTS    path to the models/ dir inside the repo
MUSETALK_VERSION    "v1" or "v15" (default "v15")
MUSETALK_FPS        output fps (default 25)
MUSETALK_BBOX_SHIFT integer pixel shift for bbox tuning (default 0)
"""
from __future__ import annotations

import json
import logging
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

LOG = logging.getLogger("lipsync_musetalk")

MUSETALK_REPO_DIR = Path(os.environ.get("MUSETALK_REPO_DIR", "/opt/MuseTalk"))
MUSETALK_WEIGHTS = Path(
    os.environ.get("MUSETALK_WEIGHTS", str(MUSETALK_REPO_DIR / "models"))
)
MUSETALK_VERSION = os.environ.get("MUSETALK_VERSION", "v15")
MUSETALK_FPS = int(os.environ.get("MUSETALK_FPS", "25"))
MUSETALK_BBOX_SHIFT = int(os.environ.get("MUSETALK_BBOX_SHIFT", "0"))


def gpu_info() -> dict:
    """Best-effort GPU presence check — used by /health."""
    try:
        import torch  # type: ignore

        return {
            "torch": torch.__version__,
            "cuda_available": bool(torch.cuda.is_available()),
            "device_name": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
        }
    except Exception as e:  # pragma: no cover — worker may not have torch yet
        return {"error": str(e)}


def _write_task_yaml(source_video: Path, audio: Path, task_dir: Path) -> Path:
    """MuseTalk's inference script reads a YAML with per-task inputs."""
    # Upstream config format (v1.5): a dict of task_name -> {video_path, audio_path, bbox_shift}
    cfg = {
        "task_0": {
            "video_path": str(source_video),
            "audio_path": str(audio),
            "bbox_shift": MUSETALK_BBOX_SHIFT,
        }
    }
    yaml_path = task_dir / "task.yaml"
    # Minimal YAML writer — avoid adding PyYAML as a runtime dep just for this.
    with open(yaml_path, "w", encoding="utf-8") as f:
        for task_name, fields in cfg.items():
            f.write(f"{task_name}:\n")
            for k, v in fields.items():
                if isinstance(v, str):
                    f.write(f"  {k}: '{v}'\n")
                else:
                    f.write(f"  {k}: {v}\n")
    return yaml_path


def animate(
    source_video_path: Path,
    audio_path: Path,
    output_path: Path,
) -> Path:
    if not MUSETALK_REPO_DIR.exists():
        raise FileNotFoundError(
            f"MuseTalk repo not found at {MUSETALK_REPO_DIR}. "
            f"The Dockerfile should clone it to /opt/MuseTalk."
        )
    if not MUSETALK_WEIGHTS.exists():
        raise FileNotFoundError(
            f"MuseTalk weights not found at {MUSETALK_WEIGHTS}. "
            f"Run `bash download_weights.sh` in the repo."
        )

    with tempfile.TemporaryDirectory(prefix="musetalk-") as tmp:
        task_dir = Path(tmp)
        yaml_path = _write_task_yaml(source_video_path, audio_path, task_dir)
        result_dir = task_dir / "result"
        result_dir.mkdir(exist_ok=True)

        cmd = [
            "python",
            "-m",
            "scripts.inference",
            "--inference_config",
            str(yaml_path),
            "--result_dir",
            str(result_dir),
            "--unet_model_path",
            str(MUSETALK_WEIGHTS / "musetalkV15" / "unet.pth"),
            "--unet_config",
            str(MUSETALK_WEIGHTS / "musetalkV15" / "musetalk.json"),
            "--version",
            MUSETALK_VERSION,
            "--fps",
            str(MUSETALK_FPS),
        ]
        LOG.info("musetalk: %s", " ".join(cmd))
        proc = subprocess.run(
            cmd,
            cwd=str(MUSETALK_REPO_DIR),
            capture_output=True,
            env={**os.environ, "PYTHONPATH": str(MUSETALK_REPO_DIR)},
        )
        if proc.returncode != 0:
            stderr = proc.stderr.decode("utf-8", errors="replace")[-1500:]
            raise RuntimeError(f"musetalk inference failed: {stderr}")

        # Upstream writes "<task_name>.mp4" into result_dir.
        generated = list(result_dir.glob("*.mp4"))
        if not generated:
            raise RuntimeError(
                f"musetalk did not produce an mp4 in {result_dir}. "
                f"stdout: {proc.stdout.decode('utf-8', errors='replace')[-500:]}"
            )
        # If multiple, pick the newest.
        generated.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        shutil.move(str(generated[0]), str(output_path))

    return output_path


# expose config for /health
def config_snapshot() -> dict:
    return {
        "repo_dir": str(MUSETALK_REPO_DIR),
        "weights_dir": str(MUSETALK_WEIGHTS),
        "version": MUSETALK_VERSION,
        "fps": MUSETALK_FPS,
        "bbox_shift": MUSETALK_BBOX_SHIFT,
    }


# Re-export for app.py /health lookup
_ = json  # silence unused import if json helper is removed later
