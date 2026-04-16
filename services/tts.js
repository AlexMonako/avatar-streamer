// Thin wrapper over the Python worker's /tts endpoint.
// The worker picks the actual TTS engine (Piper / Coqui XTTS v2)
// based on its own config; we just pass text + optional voice clone refs.
const { workerPost } = require("./worker");
const { log } = require("./log");

async function synthesize(text, opts = {}) {
  const trimmed = String(text || "").trim().slice(0, 1000);
  if (!trimmed) throw new Error("tts: empty text");

  const body = {
    text: trimmed,
    ref_audio_url: opts.refAudioUrl || undefined,
    ref_text: opts.refText || undefined,
    engine: opts.engine || undefined, // "piper" | "xtts"
    lang: opts.lang || undefined, // e.g. "ru", "en"
  };

  log("tts: request", { chars: trimmed.length, engine: body.engine || "default" });
  const out = await workerPost("/tts", body, 60_000);
  if (!out?.audio_url) throw new Error("tts: missing audio_url in worker response");
  log("tts: done", { audio_url: out.audio_url });
  return out.audio_url;
}

module.exports = { synthesize };
