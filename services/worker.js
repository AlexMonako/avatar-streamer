// HTTP client for the self-hosted Python GPU worker.
// The worker lives in ./worker/ and exposes:
//   POST /tts       { text, ref_audio_url?, ref_text?, engine? } → { audio_url }
//   POST /lipsync   { audio_url, source_video_url } → { video_url }
//   POST /speak     { text, ... }                   → { audio_url, video_url }
//   GET  /health    → { ok, engines }
//
// The worker URL is read from WORKER_URL env. Default assumes
// docker-compose setup where the worker is reachable at `worker:8000`.
const { log } = require("./log");

const WORKER_URL = (process.env.WORKER_URL || "http://worker:8000").replace(/\/+$/, "");
const WORKER_TOKEN = process.env.WORKER_TOKEN || "";

async function workerPost(path, body, timeoutMs = 120_000) {
  const url = `${WORKER_URL}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(WORKER_TOKEN ? { Authorization: `Bearer ${WORKER_TOKEN}` } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      log("worker: http error", { path, status: res.status, body: text.slice(0, 300) });
      throw new Error(`worker ${path} ${res.status}: ${text.slice(0, 200)}`);
    }
    try {
      return JSON.parse(text);
    } catch (_e) {
      throw new Error(`worker ${path}: invalid JSON response`);
    }
  } catch (e) {
    if (e.name === "AbortError") {
      throw new Error(`worker ${path} timed out after ${timeoutMs}ms`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function workerGet(path, timeoutMs = 10_000) {
  const url = `${WORKER_URL}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: WORKER_TOKEN ? { Authorization: `Bearer ${WORKER_TOKEN}` } : {},
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`worker ${path} ${res.status}: ${text.slice(0, 200)}`);
    try {
      return JSON.parse(text);
    } catch (_e) {
      return { ok: false, raw: text };
    }
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { workerPost, workerGet, WORKER_URL };
