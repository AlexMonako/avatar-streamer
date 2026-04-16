const https = require("https");
const { log } = require("./log");

const GROQ_API_KEY = process.env.GROQ_API_KEY || "";

function callGroq(messages, tools) {
  return new Promise((resolve) => {
    if (!GROQ_API_KEY) {
      log("GROQ_API_KEY not set — skipping LLM call");
      return resolve(null);
    }
    const body = JSON.stringify({
      model: "llama-3.3-70b-versatile",
      messages,
      tools,
      tool_choice: "auto",
      max_tokens: 300,
      temperature: 0.8,
    });
    const req = https.request(
      {
        hostname: "api.groq.com",
        path: "/openai/v1/chat/completions",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${GROQ_API_KEY}`,
          "Content-Length": Buffer.byteLength(body),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          try {
            resolve(JSON.parse(data));
          } catch (_e) {
            log("Groq parse error", { data: data.slice(0, 200) });
            resolve(null);
          }
        });
      },
    );
    req.on("error", (e) => {
      log("Groq error", { message: e.message });
      resolve(null);
    });
    req.write(body);
    req.end();
  });
}

module.exports = { callGroq };
