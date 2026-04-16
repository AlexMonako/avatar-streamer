# avatar-streamer

Self-hosted real-time talking-avatar for Tango Live (HeyGen LiveAvatar alternative).

- **LLM**: [Groq](https://console.groq.com/) llama-3.3-70b-versatile (free tier)
- **TTS**: [Piper](https://github.com/rhasspy/piper) (CPU, default) or [Coqui XTTS v2](https://github.com/coqui-ai/TTS) (GPU, voice cloning)
- **Lipsync**: [MuseTalk v1.5](https://github.com/TMElyralab/MuseTalk) (self-hosted, GPU)
- **Transport**: Node.js Express + WebSocket, browser overlay for OBS
- **Deploy**: `docker compose up` on a machine with an NVIDIA GPU

## How it works

```
  Tango chat (or admin simulator)
            │
            ▼
 ┌──────────────────────┐      HTTP      ┌────────────────────────┐
 │  Node.js control     │ ───────────▶   │  Python GPU worker     │
 │  - Express/WS        │                │  - FastAPI             │
 │  - Groq tool-calling │                │  - Piper / XTTS v2     │
 │  - Speech queue      │  ◀─ video URL  │  - MuseTalk inference  │
 └──────────────────────┘                └────────────────────────┘
            │
            ▼
   Browser overlay (OBS Browser Source)
   - idle video loop
   - crossfade to lipsynced clip when avatar speaks
```

The control server never touches the GPU. The worker does TTS + MuseTalk
and streams the result back as an mp4 URL. The overlay plays clips
sequentially over a looping idle video — so as clips queue up, the
avatar keeps talking without gaps.

## Requirements

| Component | Minimum                          | Recommended       |
|-----------|----------------------------------|-------------------|
| GPU       | NVIDIA 8 GB VRAM (RTX 3060)      | RTX 4070 / 4080   |
| RAM       | 16 GB                            | 32 GB             |
| Disk      | 25 GB (MuseTalk + XTTS weights)  | 50 GB             |
| OS        | Ubuntu 22.04 + Docker            | same              |
| Driver    | NVIDIA ≥ 535 with CUDA 12.x      | same              |

You also need the
[NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html)
so Docker can see the GPU.

## Quick start

```bash
git clone https://github.com/AlexMonako/avatar-streamer.git
cd avatar-streamer

cp .env.example .env
# edit .env: set GROQ_API_KEY, UPLOAD_PASSWORD, WORKER_TOKEN

docker compose build
docker compose up -d

# One-time: download model weights (~5 GB)
docker compose exec worker bash /app/download_weights.sh
```

Open http://localhost:3000/admin.html to:

1. Upload your idle avatar video (short loop, facing camera).
2. (XTTS only) Upload a 10–20 s voice reference + transcript.
3. Click **Speak** to smoke-test the pipeline end-to-end.

Use http://localhost:3000/ as the OBS Browser Source (1920×1080).

## Wiring up Tango Live chat

`server.js` exposes three ingest endpoints:

| Endpoint      | Body                                   | Purpose               |
|---------------|----------------------------------------|-----------------------|
| `POST /api/chat` | `{ name, text }`                    | Viewer chat message   |
| `POST /api/gift` | `{ name, giftName }`                | Viewer gift           |
| `POST /api/join` | `{ name }`                          | Viewer joined stream  |

Point your Tango scraper / extension at these URLs and the avatar will
react. The admin page simulates them so you can develop without a live
stream.

## TTS engine choice

Set `TTS_ENGINE` in `.env` (or per-request via the worker body).

- **`piper`** (default) — CPU-only, starts in < 1 s, natural sounding
  Russian + English voices. Use it to keep latency low.
- **`xtts`** — Coqui XTTS v2. GPU-only, ~3 s warm-up on first call,
  supports cloning a reference voice. Pick this when you want the
  avatar to sound like a specific person.

Both engines ship in the worker image; switching is a one-line env change.

## Project layout

```
.
├── server.js                 # Node.js control server (Express + WS + Groq)
├── services/
│   ├── groq.js               # Groq chat completions
│   ├── pipeline.js           # Per-sentence speech queue
│   ├── tts.js                # Thin wrapper over worker /tts
│   ├── lipsync.js            # Thin wrapper over worker /lipsync
│   ├── worker.js             # HTTP client shared by tts.js + lipsync.js
│   └── log.js
├── public/
│   ├── index.html            # OBS overlay (idle ↔ speaking video)
│   └── admin.html            # Chat simulator + asset uploads
├── Dockerfile.control        # Node.js image
├── docker-compose.yml        # control + worker + volumes + GPU
├── worker/                   # Python GPU service
│   ├── app.py                # FastAPI: /tts /lipsync /speak /health
│   ├── engines/
│   │   ├── tts_piper.py
│   │   ├── tts_xtts.py
│   │   └── lipsync_musetalk.py
│   ├── utils/download.py
│   ├── download_weights.sh   # fetch MuseTalk + Piper weights
│   ├── requirements.txt
│   ├── Dockerfile
│   └── README.md             # worker-specific notes
└── .env.example
```

## Latency

- Piper TTS: **0.2–0.5 s** per sentence on CPU
- XTTS v2: **1–3 s** warm (first call slower)
- MuseTalk v1.5 on RTX 4070: **0.8–2 s** for a 5 s clip
- Overlay crossfade: **< 0.2 s**

End-to-end from Tango chat to avatar lip-moving: typically **2–5 s**,
compared to ~1 s for hosted HeyGen LiveAvatar. The gap narrows if you
use Piper + a smaller idle loop and a beefier GPU.

## Licensing

- MuseTalk: see upstream MIT with additions
  https://github.com/TMElyralab/MuseTalk/blob/main/LICENSE.md
- Coqui XTTS v2: [Coqui Public Model License](https://coqui.ai/cpml)
  (non-commercial by default; contact Coqui for commercial use).
- Piper: MIT
- This project's own code: MIT
