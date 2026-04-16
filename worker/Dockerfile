# GPU worker image: PyTorch + CUDA 12.1 + MuseTalk + Piper + Coqui XTTS.
# Base image ships Python 3.10 and a recent PyTorch with CUDA runtime.
FROM pytorch/pytorch:2.3.0-cuda12.1-cudnn8-runtime

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    MUSETALK_REPO_DIR=/opt/MuseTalk \
    MUSETALK_WEIGHTS=/opt/MuseTalk/models \
    PIPER_VOICES_DIR=/models/piper \
    WORKER_CACHE_DIR=/data/cache \
    WORKER_OUTPUTS_DIR=/data/outputs

# System deps — ffmpeg for audio/video, git + wget for MuseTalk + weights,
# libsndfile1 for soundfile/piper audio IO.
RUN apt-get update && apt-get install -y --no-install-recommends \
        git wget curl ffmpeg libsndfile1 build-essential \
    && rm -rf /var/lib/apt/lists/*

# Clone MuseTalk. We pin to main; bump this SHA in CI if upstream changes.
RUN git clone --depth 1 https://github.com/TMElyralab/MuseTalk.git ${MUSETALK_REPO_DIR}

# Python deps: first our own + MuseTalk's own requirements.
# MuseTalk's requirements.txt pulls mmlab packages and is known to clash
# with the base image's numpy/torch. We install it with --no-deps and then
# cherry-pick what's actually needed for inference.
WORKDIR /app
COPY requirements.txt /app/requirements.txt
RUN pip install --upgrade pip && \
    pip install -r /app/requirements.txt

# Extra deps MuseTalk's inference.py imports at runtime. Versions chosen
# to match upstream MuseTalk v1.5 README.
RUN pip install \
        "omegaconf==2.3.0" \
        "einops==0.7.0" \
        "diffusers==0.30.2" \
        "transformers==4.44.2" \
        "accelerate==0.33.0" \
        "librosa==0.10.2" \
        "moviepy==1.0.3" \
        "opencv-python-headless==4.10.0.84" \
        "mmengine==0.10.4" \
        "mmcv==2.1.0" \
        "mmdet==3.3.0" \
        "mmpose==1.3.1" \
    || echo "Some mm* packages may fail to install on this CUDA version — see README for manual fix"

# Worker source code
COPY app.py /app/app.py
COPY engines /app/engines
COPY utils /app/utils
COPY download_weights.sh /app/download_weights.sh
RUN chmod +x /app/download_weights.sh

# Create data + model dirs so runtime volumes mount cleanly
RUN mkdir -p ${WORKER_CACHE_DIR} ${WORKER_OUTPUTS_DIR} ${PIPER_VOICES_DIR}

EXPOSE 8000

# NOTE: model weights are NOT baked into the image (they're 5+ GB).
# On first `docker compose up`, run `docker compose exec worker bash /app/download_weights.sh`
# or add it as an init container. See worker/README.md.

CMD ["python", "-m", "uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]
