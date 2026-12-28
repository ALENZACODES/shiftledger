// ShiftLedger — Local-only HTTP & SSE server (strictly bound to 127.0.0.1)
// Copyright (c) 2026 John K — MIT License

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ShiftEngine } from "./shift-engine.js";
import { SmartSpectraBridge, loadLocalDotEnv, LIVE_RUN_CLIP_PATH } from "./sdk-bridge.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "..", "public");
const HOST = "127.0.0.1";
const PORT = Number(process.env.SHIFTLEDGER_PORT || 4173);

loadLocalDotEnv(path.resolve(__dirname, ".."));

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8"
};

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 64 * 1024) {
        reject(new Error("Payload too large"));
      }
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(data));
}

export function createShiftLedgerServer() {
  const engine = new ShiftEngine();
  const bridge = new SmartSpectraBridge(engine);
  const sseClients = new Set();

  const broadcast = (snapshot) => {
    const payload = `data: ${JSON.stringify(snapshot)}\n\n`;
    for (const res of sseClients) {
      res.write(payload);
    }
  };

  bridge.on("state", broadcast);
  bridge.on("error", (msg) => {
    const payload = `event: sdkError\ndata: ${JSON.stringify({ message: msg })}\n\n`;
    for (const res of sseClients) {
      res.write(payload);
    }
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);

    // Only the local ShiftLedger page may talk to the server. Blocks cross-site POSTs
    // (for example a text/plain form from another website sending consentGranted: true).
    const port = req.socket.localPort;
    const hostOk = [`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host || "");
    const origin = req.headers.origin;
    const originOk = !origin || origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
    if (!hostOk || !originOk) {
      return sendJson(res, 403, { error: "Request refused: not from the local ShiftLedger page." });
    }

    try {
      if (req.method === "GET" && url.pathname === "/api/live-run") {
        const logPath = path.resolve(__dirname, "..", "docs", "live-run.json");
        if (!fs.existsSync(logPath)) return sendJson(res, 404, { error: "No recorded live SDK run" });
        const log = JSON.parse(fs.readFileSync(logPath, "utf8"));
        return sendJson(res, 200, {
          sdk: log.sdk, input: log.input, counts: log.counts, errors: log.errors,
          requestedMetrics: log.requestedMetrics, enableTelemetry: log.enableTelemetry
        });
      }

      if (req.method === "GET" && url.pathname === "/clips/live-run.mp4") {
        if (!fs.existsSync(LIVE_RUN_CLIP_PATH)) {
          res.writeHead(404);
          return res.end("Clip not found");
        }
        res.writeHead(200, { "Content-Type": "video/mp4", "Cache-Control": "no-store" });
        return fs.createReadStream(LIVE_RUN_CLIP_PATH).pipe(res);
      }

      if (req.method === "GET" && url.pathname === "/api/status") {
        return sendJson(res, 200, {
          host: HOST,
          ramOnly: true,
          runtime: bridge.getRuntimeInfo(),
          snapshot: engine.getSnapshot()
        });
      }

      if (req.method === "GET" && url.pathname === "/api/stream") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive"
        });
        res.write(`data: ${JSON.stringify(engine.getSnapshot())}\n\n`);
        sseClients.add(res);
        req.on("close", () => sseClients.delete(res));
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/session/start") {
        const body = await readJsonBody(req);
        if (body.consentGranted !== true) {
          return sendJson(res, 400, {
            error: "Explicit camera consent is required before starting a session."
          });
        }
        const snap = await bridge.start({
          mode: body.mode || "preview",
          consentGranted: true,
          telemetryOptIn: Boolean(body.telemetryOptIn),
          videoPath: typeof body.videoPath === "string" ? body.videoPath : "",
          cadenceMinutes: body.cadenceMinutes,
          leanHoldSeconds: body.leanHoldSeconds
        });
        return sendJson(res, 200, { ok: true, snapshot: snap });
      }

      if (req.method === "POST" && url.pathname === "/api/session/stop") {
        await bridge.stop();
        return sendJson(res, 200, { ok: true, snapshot: engine.getSnapshot() });
      }

      if (req.method === "POST" && url.pathname === "/api/session/manual-shift") {
        const snap = engine.creditManualShift("switch-key");
        broadcast(snap);
        return sendJson(res, 200, { ok: true, snapshot: snap });
      }

      if (req.method === "POST" && url.pathname === "/api/session/undo") {
        const snap = engine.undoLastShift();
        broadcast(snap);
        return sendJson(res, 200, { ok: true, snapshot: snap });
      }

      if (req.method === "POST" && url.pathname === "/api/session/double-blink") {
        const body = await readJsonBody(req);
        engine.setDoubleBlinkEnabled(body.enabled === true);
        const snap = engine.getSnapshot();
        broadcast(snap);
        return sendJson(res, 200, { ok: true, snapshot: snap });
      }

      if (req.method === "POST" && url.pathname === "/api/session/snooze") {
        const body = await readJsonBody(req);
        const snap = engine.snooze(Number(body.minutes) || 5);
        broadcast(snap);
        return sendJson(res, 200, { ok: true, snapshot: snap });
      }

      if (req.method === "POST" && url.pathname === "/api/session/wipe") {
        await bridge.stop();
        const snap = engine.wipe();
        broadcast(snap);
        return sendJson(res, 200, { ok: true, snapshot: snap });
      }

      if (req.method === "POST" && url.pathname === "/api/preview/trigger-lean") {
        const ok = bridge.triggerPreviewLean(13);
        return sendJson(res, ok ? 200 : 400, { ok });
      }

      if (req.method === "POST" && url.pathname === "/api/preview/trigger-blink") {
        const ok = bridge.triggerPreviewDoubleBlink();
        return sendJson(res, ok ? 200 : 400, { ok });
      }

      // Static files from public/
      if (req.method === "GET") {
        const reqPath = url.pathname === "/" ? "/index.html" : url.pathname;
        const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, "");
        const fullPath = path.join(PUBLIC_DIR, safePath);
        if (fullPath.startsWith(PUBLIC_DIR) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
          const ext = path.extname(fullPath);
          res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
          return fs.createReadStream(fullPath).pipe(res);
        }
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || "Request failed" });
    }
  });

  return { server, engine, bridge };
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const { server } = createShiftLedgerServer();
  server.listen(PORT, HOST, () => {
    console.log(`ShiftLedger listening locally at http://${HOST}:${PORT}`);
    console.log("Privacy: bound strictly to 127.0.0.1 | RAM-only ledger | SDK telemetry OFF by default.");
  });
}
