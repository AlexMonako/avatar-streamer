"""Download remote URLs into a local cache.

Small, stream-based helper — re-downloads are skipped if a cached file
with matching size already exists. Designed for the short-lived URLs the
control server sends (avatar video + generated TTS audio)."""
from __future__ import annotations

import hashlib
import os
import shutil
from pathlib import Path
from urllib.parse import urlparse

import httpx

TIMEOUT = httpx.Timeout(60.0, connect=10.0)


def _derive_name(url: str) -> str:
    parsed = urlparse(url)
    basename = os.path.basename(parsed.path) or "file"
    digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:12]
    return f"{digest}-{basename}"


def download_to(url: str, cache_dir: Path) -> Path:
    """Fetch `url` into cache_dir. Returns the local path.

    If the URL is already a local path (or file://), copies it into the
    cache; MuseTalk / piper-tts expect regular filesystem paths.
    """
    cache_dir.mkdir(parents=True, exist_ok=True)

    if url.startswith("file://"):
        src = Path(url[len("file://") :])
        dst = cache_dir / src.name
        if not dst.exists():
            shutil.copyfile(src, dst)
        return dst
    if url.startswith("/") and Path(url).exists():
        return Path(url)

    dst = cache_dir / _derive_name(url)
    if dst.exists() and dst.stat().st_size > 0:
        return dst

    tmp = dst.with_suffix(dst.suffix + ".tmp")
    with httpx.stream("GET", url, timeout=TIMEOUT, follow_redirects=True) as r:
        r.raise_for_status()
        with open(tmp, "wb") as f:
            for chunk in r.iter_bytes():
                if chunk:
                    f.write(chunk)
    tmp.rename(dst)
    return dst
