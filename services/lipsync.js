// Thin wrapper over the Python worker's /lipsync endpoint (MuseTalk).
const { workerPost } = require("./worker");
const { log } = require("./log");

async function animate(audioUrl, opts = {}) {
  if (!audioUrl) throw new Error("lipsync: audioUrl required");
  if (!opts.sourceVideoUrl) throw new Error("lipsync: sourceVideoUrl required");

  log("lipsync: request", {
    source_video_url: opts.sourceVideoUrl,
    audio_url: audioUrl,
  });
  const out = await workerPost(
    "/lipsync",
    { audio_url: audioUrl, source_video_url: opts.sourceVideoUrl },
    180_000,
  );
  if (!out?.video_url) throw new Error("lipsync: missing video_url in worker response");
  log("lipsync: done", { video_url: out.video_url });
  return out.video_url;
}

// Combined endpoint — one round-trip instead of two. Preferred when the
// worker is on a remote host (less latency) and you don't need the
// intermediate audio URL for other purposes.
async function speak(text, opts = {}) {
  if (!text) throw new Error("speak: text required");
  if (!opts.sourceVideoUrl) throw new Error("speak: sourceVideoUrl required");
  const out = await workerPost(
    "/speak",
    {
      text,
      source_video_url: opts.sourceVideoUrl,
      ref_audio_url: opts.refAudioUrl || undefined,
      ref_text: opts.refText || undefined,
      engine: opts.engine || undefined,
      lang: opts.lang || undefined,
    },
    240_000,
  );
  if (!out?.video_url) throw new Error("speak: missing video_url in worker response");
  return out;
}

module.exports = { animate, speak };
