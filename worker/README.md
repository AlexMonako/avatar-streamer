# Avatar Worker — GPU inference service

This is the Python FastAPI service that does the heavy lifting:

- **TTS** — Piper (CPU, default) or Coqui XTTS v2 (GPU, voice cloning)
- **Lipsync** — MuseTalk v1.5

The Node.js control server (`../server.js`) calls this over HTTP.

## Requirements

- NVIDIA GPU with ≥ 8 GB VRAM (RTX 3060 and up work fine; RTX 4070+
  recommended for real-time pace).
- CUDA 12.x driver on host
- Docker with [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html)

## First-time setup

```bash
# Build the image (includes MuseTalk source + python deps)
docker compose build worker

# Start it
docker compose up -d worker

# Download model weights (≈ 5 GB, runs once, persists in the named volume)
docker compose exec worker bash /app/download_weights.sh
```

## Endpoints

| Method | Path        | Purpose                                             |
|--------|-------------|-----------------------------------------------------|
| POST   | `/tts`      | text → audio (wav)                                  |
| POST   | `/lipsync`  | audio + source video → lipsynced mp4                |
| POST   | `/speak`    | text + source video → lipsynced mp4 (combined)      |
| GET    | `/health`   | status, engines, GPU info                           |
| GET    | `/outputs/*`| static file serving for generated artifacts         |

Request/response shapes: see `app.py`.

## Env vars

| Var                       | Default                                   | Purpose                                      |
|---------------------------|-------------------------------------------|----------------------------------------------|
| `WORKER_TOKEN`            | (none)                                    | Bearer token required on every request      |
| `TTS_ENGINE`              | `piper`                                   | Default engine: `piper` or `xtts`           |
| `PIPER_DEFAULT_LANG`      | `ru`                                      | `ru` or `en`                                 |
| `MUSETALK_REPO_DIR`       | `/opt/MuseTalk`                           | Path to cloned MuseTalk repo                |
| `MUSETALK_WEIGHTS`        | `/opt/MuseTalk/models`                    | Path to weights                              |
| `MUSETALK_VERSION`        | `v15`                                     | MuseTalk variant (`v1` or `v15`)            |
| `MUSETALK_FPS`            | `25`                                      | Output fps                                   |
| `MUSETALK_BBOX_SHIFT`     | `0`                                       | Pixel shift to tune face bbox               |
| `WORKER_PUBLIC_BASE_URL`  | `http://worker:8000`                      | Base URL returned in `*_url` responses      |

## Known gotchas

- The `mm*` packages (mmcv, mmdet, mmpose) in the Dockerfile occasionally
  need a matching `torch` build. If `pip install` fails there, comment
  them out and follow the MuseTalk README's manual install steps.
- On first `/lipsync` call MuseTalk initializes face parsing models and
  takes ~15s extra. Subsequent calls are fast.
- Output URLs from `/outputs` are only reachable from the same docker
  network unless you publish the worker's port to the host.
