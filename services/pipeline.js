// Avatar speech pipeline: text -> TTS -> lipsync -> broadcast.
//
// Enforces sequential processing so the avatar never "talks over itself":
// each job waits for the previous one to finish generating before it
// starts synthesis.  Sentences are processed one at a time; the overlay
// plays them back-to-back.
const tts = require("./tts");
const lipsync = require("./lipsync");
const { log } = require("./log");

let activeAvatarVideoUrl = null;
let activeVoiceRefUrl = null;
let activeVoiceRefText = null;

function setAvatarVideoUrl(url) {
  activeAvatarVideoUrl = url || null;
  log("pipeline: avatar video set", { url: activeAvatarVideoUrl });
}

function setVoiceRef(url, text) {
  activeVoiceRefUrl = url || null;
  activeVoiceRefText = text || null;
  log("pipeline: voice ref set", { url: activeVoiceRefUrl });
}

function getAvatarVideoUrl() {
  return activeAvatarVideoUrl;
}
function getVoiceRefUrl() {
  return activeVoiceRefUrl;
}

function splitSentences(text) {
  // Split by sentence terminators but keep short chunks together.
  // Goal: ~1 sentence per chunk, but never below ~20 chars.
  const raw = String(text || "").trim();
  if (!raw) return [];
  const parts = raw
    .split(/(?<=[.!?…])\s+/u)
    .map((s) => s.trim())
    .filter(Boolean);
  const merged = [];
  for (const p of parts) {
    if (merged.length && merged[merged.length - 1].length < 20) {
      merged[merged.length - 1] += " " + p;
    } else {
      merged.push(p);
    }
  }
  return merged;
}

// Queue: at most one job runs at a time.
const queue = [];
let running = false;

/**
 * Schedule a spoken response. `broadcast` is a function
 * (type, payload) => void that pushes WebSocket events to the overlay.
 */
function speak(text, broadcast) {
  const sentences = splitSentences(text);
  if (!sentences.length) return 0;

  for (const s of sentences) {
    queue.push({ text: s, broadcast });
  }
  drain();
  return sentences.length;
}

async function drain() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const job = queue.shift();
      try {
        job.broadcast("speakStart", { text: job.text });

        const audioUrl = await tts.synthesize(job.text, {
          refAudioUrl: activeVoiceRefUrl || undefined,
          refText: activeVoiceRefText || undefined,
        });
        const videoUrl = await lipsync.animate(audioUrl, {
          sourceVideoUrl: activeAvatarVideoUrl || undefined,
        });

        job.broadcast("speak", { text: job.text, videoUrl, audioUrl });
      } catch (e) {
        log("pipeline: job failed", { message: e.message, text: job.text });
        job.broadcast("speakError", { text: job.text, error: e.message });
      }
    }
  } finally {
    running = false;
    // emit idle after queue fully drains
    // (broadcast function is attached to each job, reuse last one if any)
  }
}

function queueSize() {
  return queue.length + (running ? 1 : 0);
}

module.exports = {
  speak,
  setAvatarVideoUrl,
  setVoiceRef,
  getAvatarVideoUrl,
  getVoiceRefUrl,
  queueSize,
  splitSentences,
};
