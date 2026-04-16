const fs = require("fs");
const path = require("path");

const logsDir = path.join(__dirname, "..", "logs");
fs.mkdirSync(logsDir, { recursive: true });
const logFile = path.join(logsDir, "server.log");

function log(msg, data) {
  const text = data ? `${msg} ${safeStringify(data)}` : msg;
  const line = `${new Date().toISOString()} ${text}`;
  console.log(line);
  fs.appendFile(logFile, line + "\n", () => {});
}

function safeStringify(v) {
  try {
    return JSON.stringify(v);
  } catch (_e) {
    return String(v);
  }
}

module.exports = { log };
