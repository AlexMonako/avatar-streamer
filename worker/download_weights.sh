#!/usr/bin/env bash
# Download MuseTalk v1.5 weights + default Piper voices.
# Run this once after building the Docker image, or inside the container:
#   docker compose exec worker bash /app/download_weights.sh
set -euo pipefail

MUSETALK_REPO_DIR="${MUSETALK_REPO_DIR:-/opt/MuseTalk}"
PIPER_VOICES_DIR="${PIPER_VOICES_DIR:-/models/piper}"
PIPER_VOICE_RU="${PIPER_VOICE_RU:-ru_RU-irina-medium}"
PIPER_VOICE_EN="${PIPER_VOICE_EN:-en_US-lessac-medium}"

mkdir -p "${MUSETALK_REPO_DIR}/models" "${PIPER_VOICES_DIR}"

echo "=== MuseTalk weights ==="
# Upstream provides a prepared script at download_weights.sh — we defer to it.
if [ -f "${MUSETALK_REPO_DIR}/download_weights.sh" ]; then
    (cd "${MUSETALK_REPO_DIR}" && bash ./download_weights.sh)
else
    echo "MuseTalk repo at ${MUSETALK_REPO_DIR} is missing download_weights.sh."
    echo "See https://github.com/TMElyralab/MuseTalk/blob/main/README.md#download-weights"
    exit 1
fi

echo "=== Piper voices ==="
download_piper_voice() {
    local voice="$1"
    local url_base="https://huggingface.co/rhasspy/piper-voices/resolve/main"
    # voice name looks like ru_RU-irina-medium → lang=ru_RU speaker=irina quality=medium
    local lang_full="${voice%%-*}"        # ru_RU
    local rest="${voice#*-}"              # irina-medium
    local speaker="${rest%%-*}"           # irina
    local quality="${rest##*-}"           # medium
    local lang_short="${lang_full%_*}"    # ru

    for ext in onnx onnx.json; do
        local target="${PIPER_VOICES_DIR}/${voice}.${ext}"
        if [ -f "$target" ]; then
            echo "  skip ${target} (exists)"
            continue
        fi
        local url="${url_base}/${lang_short}/${lang_full}/${speaker}/${quality}/${voice}.${ext}"
        echo "  fetch ${url}"
        wget -q --show-progress -O "$target" "$url"
    done
}

download_piper_voice "${PIPER_VOICE_RU}"
download_piper_voice "${PIPER_VOICE_EN}"

echo "=== done ==="
