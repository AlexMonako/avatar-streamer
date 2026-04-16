const fs = require("fs");
const path = require("path");
const http = require("http");
const express = require("express");
const WebSocket = require("ws");
require("dotenv").config();

const { log } = require("./services/log");
const { callGroq } = require("./services/groq");
const pipeline = require("./services/pipeline");

const PORT = Number(process.env.PORT || 3000);
const STREAMER_NAME = process.env.STREAMER_NAME || "Alina";
const UPLOAD_PASSWORD = process.env.UPLOAD_PASSWORD || "change_me";

// ─── Assets on disk (idle video + reference voice) ────────────────────────────
// In Railway, mount a volume at /app/assets so uploads persist across deploys.
const rootDir = __dirname;
const config = JSON.parse(fs.readFileSync(path.join(rootDir, "config.json"), "utf8"));
const assetDir = path.resolve(rootDir, config.assetDirectory || "assets");
fs.mkdirSync(assetDir, { recursive: true });
log(`Asset directory: ${assetDir}`);

// ─── Express ──────────────────────────────────────────────────────────────────
const app = express();
app.use(express.json({ limit: "1mb" }));
app.use("/assets", express.static(assetDir, { index: false, fallthrough: true }));
app.use(express.static(path.join(rootDir, "public")));

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const chatHistory = [];
const MAX_CHAT = 50;

function broadcast(type, payload = {}) {
  const msg = JSON.stringify({ type, ...payload });
  wss.clients.forEach((c) => {
    if (c.readyState === WebSocket.OPEN) c.send(msg);
  });
}

wss.on("connection", (ws, req) => {
  log("WS connected", { ip: req.socket.remoteAddress });
  if (chatHistory.length) {
    ws.send(JSON.stringify({ type: "chatHistory", messages: chatHistory }));
  }
  ws.send(
    JSON.stringify({
      type: "avatarState",
      avatarVideoUrl: pipeline.getAvatarVideoUrl(),
      voiceRefUrl: pipeline.getVoiceRefUrl(),
    }),
  );
  ws.on("close", () => log("WS disconnected"));
  ws.on("error", (err) => log("WS error", { message: err.message }));
});

// ─── Asset uploads (idle video, reference voice) ──────────────────────────────
function requirePassword(req, res) {
  const { password } = req.query;
  if (!password || password !== UPLOAD_PASSWORD) {
    res.status(401).json({ ok: false, error: "Invalid password" });
    return false;
  }
  return true;
}

function absAssetUrl(req, filename) {
  const proto = req.headers["x-forwarded-proto"] || req.protocol || "http";
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return `${proto}://${host}/assets/${encodeURIComponent(filename)}`;
}

function streamUpload(req, res, destFilename, maxBytes, onComplete) {
  const destPath = path.resolve(assetDir, destFilename);
  if (!destPath.startsWith(assetDir)) {
    return res.status(400).json({ ok: false, error: "Invalid path" });
  }
  const ws = fs.createWriteStream(destPath);
  let size = 0;
  let aborted = false;
  req.on("data", (chunk) => {
    if (aborted) return;
    size += chunk.length;
    if (size > maxBytes) {
      aborted = true;
      ws.destroy();
      fs.unlink(destPath, () => {});
      if (!res.headersSent) {
        res.status(413).json({
          ok: false,
          error: `File too large (max ${Math.floor(maxBytes / 1024 / 1024)} MB)`,
        });
      }
      return;
    }
    ws.write(chunk);
  });
  req.on("end", () => {
    if (aborted) return;
    ws.end(() => {
      const sizeMb = (size / 1024 / 1024).toFixed(1);
      const url = absAssetUrl(req, destFilename);
      log("Asset uploaded", { destFilename, sizeMb, url });
      if (typeof onComplete === "function") {
        try {
          onComplete(url);
        } catch (e) {
          log("onComplete error", { message: e.message });
        }
      }
      res.json({ ok: true, filename: destFilename, url, size: `${sizeMb} MB` });
    });
  });
  req.on("error", (err) => {
    aborted = true;
    ws.destroy();
    fs.unlink(destPath, () => {});
    log("Upload error", { message: err.message });
    if (!res.headersSent) res.status(500).json({ ok: false, error: err.message });
  });
}

// POST /api/upload/avatar?password=...&ext=mp4
app.post("/api/upload/avatar", (req, res) => {
  if (!requirePassword(req, res)) return;
  const ext = /^(mp4|mov|webm)$/i.test(req.query.ext || "") ? req.query.ext.toLowerCase() : "mp4";
  const filename = `avatar.${ext}`;
  streamUpload(req, res, filename, 200 * 1024 * 1024, (url) => {
    pipeline.setAvatarVideoUrl(url);
    broadcast("avatarState", { avatarVideoUrl: url });
  });
});

// POST /api/upload/voice?password=...&ext=wav&refText=...
app.post("/api/upload/voice", (req, res) => {
  if (!requirePassword(req, res)) return;
  const ext = /^(wav|mp3|m4a|ogg)$/i.test(req.query.ext || "") ? req.query.ext.toLowerCase() : "wav";
  const filename = `voice-ref.${ext}`;
  const refText = String(req.query.refText || "").slice(0, 500);
  streamUpload(req, res, filename, 25 * 1024 * 1024, (url) => {
    pipeline.setVoiceRef(url, refText || null);
    broadcast("avatarState", { voiceRefUrl: url });
  });
});

// Manual override: point pipeline at an arbitrary URL (e.g. fal storage).
app.post("/api/avatar/use", (req, res) => {
  if (!requirePassword(req, res)) return;
  const { avatarVideoUrl, voiceRefUrl, voiceRefText } = req.body || {};
  if (avatarVideoUrl) {
    pipeline.setAvatarVideoUrl(String(avatarVideoUrl));
    broadcast("avatarState", { avatarVideoUrl: String(avatarVideoUrl) });
  }
  if (voiceRefUrl) pipeline.setVoiceRef(String(voiceRefUrl), voiceRefText || null);
  res.json({
    ok: true,
    avatarVideoUrl: pipeline.getAvatarVideoUrl(),
    voiceRefUrl: pipeline.getVoiceRefUrl(),
  });
});

// ─── Agent tools ──────────────────────────────────────────────────────────────

function tool_sendChat(name, text) {
  const msg = {
    id: Date.now() + Math.random(),
    name: String(name).slice(0, 40),
    text: String(text).slice(0, 300),
    isAI: true,
    ts: Date.now(),
  };
  chatHistory.push(msg);
  if (chatHistory.length > MAX_CHAT) chatHistory.shift();
  broadcast("chat", { message: msg });
  log("Agent → chat", { name, text });
  return "ok";
}

function tool_speak(text) {
  const count = pipeline.speak(text, broadcast);
  log("Agent → speak", { text, sentences: count });
  return `queued ${count} sentence(s)`;
}

function tool_giftAlert(fromName, giftName) {
  broadcast("gift", {
    name: String(fromName).slice(0, 40),
    giftName: String(giftName || "").slice(0, 40),
  });
  log("Agent → giftAlert", { fromName, giftName });
  return "ok";
}

const TOOLS = [
  {
    type: "function",
    function: {
      name: "sendChat",
      description: `Send a message in the stream chat as streamer ${STREAMER_NAME}.`,
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "Chat message (1-2 short sentences)" },
        },
        required: ["text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "speak",
      description:
        "Say a phrase out loud through the avatar — triggers TTS + lipsynced video. Use sparingly: only for greetings, thanks, or strong reactions.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "Phrase to speak (short, 1-2 sentences)" },
        },
        required: ["text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "giftAlert",
      description: "Show a gift animation on the overlay. Only when a viewer sends a gift.",
      parameters: {
        type: "object",
        properties: {
          fromName: { type: "string", description: "Name of the gifter" },
          giftName: { type: "string", description: "Name of the gift" },
        },
        required: ["fromName"],
      },
    },
  },
];

// ─── Groq agent loop ──────────────────────────────────────────────────────────
const agentMemory = [];
const MAX_MEMORY = 30;

const SYSTEM_PROMPT = `You are ${STREAMER_NAME}, a live-streamer on Tango Live.
You interact with viewers through chat messages and voice (via the avatar).

Rules:
- Keep replies short (1-2 sentences), lively and friendly.
- On every viewer message, always respond in the chat via sendChat.
- On gifts, call giftAlert AND sendChat AND speak a short thank-you.
- Use speak() only for special moments (greetings, gifts, strong reactions). Chat-only is the default.
- Respond in the viewer's language.
- Emojis in chat are fine but do not put emojis in speak() — TTS will pronounce them literally.`;

async function runAgent(eventDescription) {
  agentMemory.push({ role: "user", content: eventDescription });
  while (agentMemory.length > MAX_MEMORY) agentMemory.shift();

  const messages = [{ role: "system", content: SYSTEM_PROMPT }, ...agentMemory];

  let iteration = 0;
  while (iteration < 5) {
    iteration++;
    const responseData = await callGroq(messages, TOOLS);
    if (!responseData) break;
    const choice = responseData.choices?.[0];
    if (!choice) break;

    const assistantMsg = choice.message;
    messages.push(assistantMsg);
    const toolCalls = assistantMsg.tool_calls;

    if (!toolCalls || toolCalls.length === 0) {
      if (assistantMsg.content?.trim()) {
        tool_sendChat(STREAMER_NAME, assistantMsg.content.trim());
        agentMemory.push({ role: "assistant", content: assistantMsg.content });
      }
      break;
    }

    for (const tc of toolCalls) {
      const fnName = tc.function?.name;
      let args = {};
      try {
        args = JSON.parse(tc.function?.arguments || "{}");
      } catch (_e) {
        /* ignore */
      }
      log("Agent tool call", { fnName, args });

      let result = "ok";
      if (fnName === "sendChat") {
        result = tool_sendChat(STREAMER_NAME, args.text || "");
        agentMemory.push({ role: "assistant", content: args.text || "" });
      } else if (fnName === "speak") {
        result = tool_speak(args.text || "");
      } else if (fnName === "giftAlert") {
        result = tool_giftAlert(args.fromName || "", args.giftName || "");
      }
      messages.push({ role: "tool", tool_call_id: tc.id, content: result });
    }
    if (choice.finish_reason !== "tool_calls") break;
  }
}

// ─── Chat / gift / join ingest ────────────────────────────────────────────────
app.post("/api/chat", async (req, res) => {
  const { name = "Viewer", text = "" } = req.body || {};
  if (!String(text).trim()) return res.status(400).json({ ok: false, error: "empty" });

  const cleanName = String(name).trim().slice(0, 40);
  const cleanText = String(text).trim().slice(0, 200);
  const msg = {
    id: Date.now() + Math.random(),
    name: cleanName,
    text: cleanText,
    isAI: false,
    ts: Date.now(),
  };
  chatHistory.push(msg);
  if (chatHistory.length > MAX_CHAT) chatHistory.shift();
  broadcast("chat", { message: msg });
  log("Viewer message", { name: cleanName, text: cleanText });
  res.json({ ok: true });
  runAgent(`Viewer ${cleanName} wrote in chat: "${cleanText}"`);
});

app.post("/api/gift", async (req, res) => {
  const { name = "viewer", giftName = "" } = req.body || {};
  const cleanName = String(name).trim().slice(0, 40);
  const cleanGift = String(giftName).trim().slice(0, 40);
  log("Gift event", { name: cleanName, giftName: cleanGift });
  res.json({ ok: true });
  const desc = cleanGift
    ? `Viewer ${cleanName} sent a gift "${cleanGift}"`
    : `Viewer ${cleanName} sent a gift`;
  runAgent(desc);
});

app.post("/api/join", async (req, res) => {
  const { name = "New viewer" } = req.body || {};
  const cleanName = String(name).trim().slice(0, 40);
  log("Viewer joined", { name: cleanName });
  res.json({ ok: true });
  runAgent(`Viewer ${cleanName} joined the stream`);
});

app.post("/api/chat/clear", (_req, res) => {
  chatHistory.length = 0;
  agentMemory.length = 0;
  broadcast("chatClear");
  log("Chat + memory cleared");
  res.json({ ok: true });
});

// Directly trigger avatar speech (bypass agent). Useful for testing.
app.post("/api/speak", async (req, res) => {
  const { text = "" } = req.body || {};
  const clean = String(text).trim().slice(0, 500);
  if (!clean) return res.status(400).json({ ok: false, error: "empty" });
  const n = pipeline.speak(clean, broadcast);
  res.json({ ok: true, sentences: n, queueSize: pipeline.queueSize() });
});

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    groqConfigured: !!process.env.GROQ_API_KEY,
    workerUrl: process.env.WORKER_URL || "http://worker:8000",
    streamerName: STREAMER_NAME,
    chatMessages: chatHistory.length,
    agentMemory: agentMemory.length,
    avatarVideoUrl: pipeline.getAvatarVideoUrl(),
    voiceRefUrl: pipeline.getVoiceRefUrl(),
    queueSize: pipeline.queueSize(),
  });
});

// ─── Init defaults ────────────────────────────────────────────────────────────
// On boot, look for previously-uploaded assets in assetDir and set them
// as the active pipeline inputs. We can't build absolute URLs without a
// request, so we store relative `/assets/<file>` paths; the worker
// container resolves them against CONTROL_PUBLIC_URL (the control server
// hostname reachable from the worker's docker network).
function initDefaults() {
  const internalBase = (process.env.CONTROL_PUBLIC_URL || "http://control:3000").replace(/\/+$/, "");

  const avatarLocal = ["avatar.mp4", "avatar.mov", "avatar.webm"].find((f) =>
    fs.existsSync(path.join(assetDir, f)),
  );
  const voiceLocal = ["voice-ref.wav", "voice-ref.mp3", "voice-ref.m4a", "voice-ref.ogg"].find(
    (f) => fs.existsSync(path.join(assetDir, f)),
  );

  if (avatarLocal) {
    const url = `${internalBase}/assets/${encodeURIComponent(avatarLocal)}`;
    pipeline.setAvatarVideoUrl(url);
    log("initDefaults: avatar found", { url });
  } else if (process.env.DEFAULT_AVATAR_VIDEO_URL) {
    pipeline.setAvatarVideoUrl(process.env.DEFAULT_AVATAR_VIDEO_URL);
  } else {
    log("initDefaults: no avatar video yet — upload one via /admin.html");
  }

  if (voiceLocal) {
    const url = `${internalBase}/assets/${encodeURIComponent(voiceLocal)}`;
    pipeline.setVoiceRef(url, process.env.DEFAULT_VOICE_REF_TEXT || null);
    log("initDefaults: voice ref found", { url });
  } else if (process.env.DEFAULT_VOICE_REF_URL) {
    pipeline.setVoiceRef(process.env.DEFAULT_VOICE_REF_URL, process.env.DEFAULT_VOICE_REF_TEXT || null);
  }
}

server.listen(PORT, "0.0.0.0", () => {
  initDefaults();
  log(`Server listening on http://0.0.0.0:${PORT}`);
  if (!process.env.GROQ_API_KEY) log("WARN: GROQ_API_KEY not set — LLM disabled");
  log(`Worker URL: ${process.env.WORKER_URL || "http://worker:8000"}`);
  log(`Streamer: ${STREAMER_NAME}`);
});
