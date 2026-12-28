// ShiftLedger — records a real @smartspectra/node-sdk v3.5.0 useFile() run on a recorded clip.
// Usage: SMARTSPECTRA_API_KEY=... node scripts/record-live-run.mjs [clip.mp4] [out.json]
// Writes the raw decoded SDK events (metrics + validation) with no API key in the output.
// Copyright (c) 2026 John K — MIT License

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  SmartSpectraSDK,
  SmartSpectraLogLevel,
  decodeMetrics
} from "@smartspectra/node-sdk";
import { loadLocalDotEnv } from "../src/sdk-bridge.js";
import { breathingMetrics, cardioMetrics, faceMetrics } from "@smartspectra/node-sdk";
const FULL_BUNDLES = [...breathingMetrics, ...cardioMetrics, ...faceMetrics];

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
loadLocalDotEnv(ROOT);

const clip = path.resolve(process.argv[2] || path.join(ROOT, "docs/clips/coverr-man-looking-at-the-camera-30fps.mp4"));
const out = path.resolve(process.argv[3] || path.join(ROOT, "docs/live-run.json"));
const apiKey = (process.env.SMARTSPECTRA_API_KEY || "").trim();
if (!apiKey) {
  console.error("SMARTSPECTRA_API_KEY is missing.");
  process.exit(1);
}
if (!fs.existsSync(clip)) {
  console.error("Clip not found: " + clip);
  process.exit(1);
}

const jsonify = (o) => JSON.parse(JSON.stringify(o, (k, v) => (v && typeof v === "object" && typeof v.toNumber === "function")
  ? v.toNumber()
  : (typeof v === "bigint" ? Number(v) : v)));

const sdk = new SmartSpectraSDK({
  apiKey,
  requestedMetrics: [...FULL_BUNDLES],
  enableTelemetry: false,
  logLevel: SmartSpectraLogLevel.kWarning
});

const metrics = [];
const validation = [];
const status = [];
const errors = [];
const t0 = Date.now();
sdk.on("metrics", (buf, ts) => metrics.push({ wallMs: Date.now() - t0, timestampUs: Number(ts), decoded: jsonify(decodeMetrics(buf)) }));
sdk.on("validationStatus", (code, ts, hint) => validation.push({ wallMs: Date.now() - t0, timestampUs: Number(ts), code, hint }));
sdk.on("processingStatus", (s) => status.push({ wallMs: Date.now() - t0, status: s }));
sdk.on("error", (code, message, retryable) => errors.push({ wallMs: Date.now() - t0, code, message, retryable }));

sdk.useFile(clip, { interframeDelayMs: 33 });
sdk.start();

await new Promise((resolve) => {
  const iv = setInterval(() => {
    const last = status[status.length - 1];
    if (last && (last.status === 1 || last.status === 5) && Date.now() - t0 > 4000) {
      clearInterval(iv);
      resolve();
    }
    if (Date.now() - t0 > 180000) {
      clearInterval(iv);
      resolve();
    }
  }, 250);
});
try { await sdk.stopAsync(); } catch {}
try { await sdk.destroy(); } catch {}

const log = {
  description: "Raw decoded output of a real @smartspectra/node-sdk useFile() run on a recorded clip. Not scripted.",
  recordedAt: new Date().toISOString(),
  sdk: { package: "@smartspectra/node-sdk", version: SmartSpectraSDK.version },
  input: {
    mode: "useFile",
    clip: path.relative(ROOT, clip),
    sha256: crypto.createHash("sha256").update(fs.readFileSync(clip)).digest("hex"),
    interframeDelayMs: 33
  },
  requestedMetrics: [...FULL_BUNDLES],
  enableTelemetry: false,
  counts: { metrics: metrics.length, validation: validation.length, errors: errors.length },
  status,
  errors,
  validation,
  metrics
};
const text = JSON.stringify(log);
if (text.includes(apiKey)) {
  console.error("Refusing to write: output contains the API key.");
  process.exit(1);
}
fs.writeFileSync(out, text);
console.log("Wrote " + path.relative(ROOT, out) + ": " + metrics.length + " metrics packets, " + validation.length + " validation events, " + errors.length + " errors");
process.exit(0);
