// ShiftLedger — @smartspectra/node-sdk v3.5.0 session bridge
// Supports Live Camera (useCamera), Recorded Video File (useFile), and Offline Preview Replay.
// Copyright (c) 2026 John K — MIT License

import path from "node:path";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import {
  SmartSpectraSDK,
  CameraSelection,
  ValidationCode,
  SmartSpectraLogLevel,
  breathingMetrics,
  cardioMetrics,
  faceMetrics
} from "@smartspectra/node-sdk";
import { normalizeSmartSpectraMetrics } from "./metrics-adapter.js";

export const SHIFTLEDGER_REQUESTED_METRICS = Object.freeze([
  ...breathingMetrics,
  ...cardioMetrics,
  ...faceMetrics
]);

// The native SDK needs a Vulkan device for some models. On machines without a GPU
// (no /dev/dri) and no configured Vulkan driver, fall back to Chrome's bundled
// SwiftShader software Vulkan driver when it is installed.
export function configureSoftwareVulkanIfNeeded() {
  if (process.env.VK_ICD_FILENAMES || process.env.VK_DRIVER_FILES) return null;
  if (process.platform !== "linux" || fs.existsSync("/dev/dri")) return null;
  for (const icd of ["/opt/google/chrome/vk_swiftshader_icd.json", "/usr/share/vulkan/icd.d/lvp_icd.json"]) {
    if (fs.existsSync(icd)) {
      process.env.VK_ICD_FILENAMES = icd;
      process.env.VK_DRIVER_FILES = icd;
      return icd;
    }
  }
  return null;
}

export const LIVE_RUN_LOG_PATH = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "docs", "live-run.json");
export const LIVE_RUN_CLIP_PATH = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "docs", "clips", "coverr-man-looking-at-the-camera-30fps.mp4");

export function loadLocalDotEnv(rootDir = process.cwd()) {
  const envPath = path.join(rootDir, ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

export class SmartSpectraBridge extends EventEmitter {
  constructor(engine) {
    super();
    this.engine = engine;
    this.sdk = null;
    this.previewTimer = null;
    this.previewTick = 0;
    this.previewLeanTicksRemaining = 0;
    this.previewBlinkQueued = 0;
    this.lastError = null;
    this.recordedFinished = false;
    this.recordedInfo = null;
    this.sdkVersion = SmartSpectraSDK.version;
  }

  getRuntimeInfo() {
    let cameras = [];
    try {
      cameras = SmartSpectraSDK.availableCameras();
    } catch {
      cameras = [];
    }
    return {
      sdkVersion: this.sdkVersion,
      hasApiKey: Boolean(process.env.SMARTSPECTRA_API_KEY && process.env.SMARTSPECTRA_API_KEY.trim().length > 0),
      camerasCount: cameras.length,
      cameras: cameras.map(c => ({ id: c.id, name: c.name, facing: c.facing })),
      requestedMetricsCount: SHIFTLEDGER_REQUESTED_METRICS.length,
      lastError: this.lastError
    };
  }

  async start({ mode = "camera", consentGranted = false, telemetryOptIn = false, videoPath = "", cadenceMinutes, leanHoldSeconds } = {}) {
    if (consentGranted !== true) {
      throw new Error("Explicit camera consent is required.");
    }
    await this.stop();
    this.lastError = null;

    // Validate key, file and recorded log BEFORE the engine session starts, so a failed
    // start does not leave the engine in CALIBRATING with consent set.
    const apiKey = (process.env.SMARTSPECTRA_API_KEY || "").trim();
    if ((mode === "camera" || mode === "file") && !apiKey) {
      throw new Error(
        "SMARTSPECTRA_API_KEY is missing. Add it to .env (register at https://physiology.presagetech.com/auth/register with promo PRESAGEDEV26) or launch Offline Preview mode."
      );
    }
    if (mode === "file" && (!videoPath || !fs.existsSync(videoPath))) {
      throw new Error(`Video file not found: ${videoPath || "(empty path)"}`);
    }
    let recordedLog = null;
    if (mode === "recorded") {
      if (!fs.existsSync(LIVE_RUN_LOG_PATH)) {
        throw new Error("Recorded live SDK run log not found: docs/live-run.json");
      }
      recordedLog = JSON.parse(fs.readFileSync(LIVE_RUN_LOG_PATH, "utf8"));
    }

    // File and recorded-clip runs use the SDK's media timestamps as the engine clock,
    // so hold durations follow the clip even if playback is faster or slower than real time.
    const mediaClock = mode === "file" || mode === "recorded";
    this.mediaClock = mediaClock;
    this.mediaAnchorUs = null;
    this.engine.startSession({
      consentGranted: true,
      mode,
      telemetryOptIn: Boolean(telemetryOptIn),
      cadenceMinutes,
      leanHoldSeconds,
      nowMs: mediaClock ? 0 : Date.now()
    });

    if (mode === "preview") {
      this.#startPreviewReplay();
      this.emit("state", this.engine.getSnapshot());
      return this.engine.getSnapshot();
    }

    if (mode === "recorded") {
      this.#startRecordedReplay(recordedLog);
      this.emit("state", this.engine.getSnapshot(0));
      return this.engine.getSnapshot(0);
    }

    configureSoftwareVulkanIfNeeded();

    // Real @smartspectra/node-sdk v3.5.0 integration
    // enableTelemetry is strictly FALSE by default unless the user opts in explicitly.
    const sdk = new SmartSpectraSDK({
      apiKey,
      requestedMetrics: [...SHIFTLEDGER_REQUESTED_METRICS],
      enableTelemetry: Boolean(telemetryOptIn),
      logLevel: SmartSpectraLogLevel.kWarning
    });
    this.sdk = sdk;

    sdk.on("metrics", (buf, timestampUs) => {
      const clockMs = this.#clockMs(timestampUs);
      const packet = normalizeSmartSpectraMetrics(buf, clockMs);
      const snap = this.engine.ingestMetrics(packet, clockMs);
      this.emit("state", snap);
    });

    sdk.on("validationStatus", (code, tsUs, hint) => {
      const snap = this.engine.ingestValidation(code, hint, this.#clockMs(tsUs));
      this.emit("state", snap);
    });

    sdk.on("processingStatus", (status) => {
      this.emit("processingStatus", status);
    });

    sdk.on("error", (code, message) => {
      this.lastError = `SDK error (${code}): ${message}`;
      this.emit("error", this.lastError);
    });

    if (mode === "file") {
      sdk.useFile(videoPath, { interframeDelayMs: 33 });
    } else {
      sdk.useCamera(CameraSelection.default);
    }

    sdk.start();
    this.emit("state", this.engine.getSnapshot());
    return this.engine.getSnapshot();
  }

  #clockMs(timestampUs) {
    if (!this.mediaClock) return Date.now();
    const us = Number(timestampUs);
    if (!Number.isFinite(us)) return this.mediaAnchorUs === null ? 0 : 0;
    if (this.mediaAnchorUs === null) this.mediaAnchorUs = us;
    return Math.max(0, Math.round((us - this.mediaAnchorUs) / 1000));
  }

  // Replays the raw readings captured from a real SDK useFile() run (docs/live-run.json)
  // through the same adapter and engine path, paced by the SDK media timestamps.
  #startRecordedReplay(log) {
    const events = [];
    for (const m of log.metrics || []) events.push({ t: Number(m.timestampUs), kind: "metrics", decoded: m.decoded });
    for (const v of log.validation || []) events.push({ t: Number(v.timestampUs), kind: "validation", code: v.code, hint: v.hint });
    events.sort((a, b) => a.t - b.t || (a.kind === "validation" ? -1 : 1));
    this.recordedInfo = {
      clip: log.input?.clip || null,
      sdkVersion: log.sdk?.version || null,
      metricsPackets: (log.metrics || []).length,
      validationEvents: (log.validation || []).length,
      errors: (log.errors || []).length
    };
    let idx = 0;
    const wallStart = Date.now();
    const firstT = events.length ? events[0].t : 0;
    this.previewTimer = setInterval(() => {
      const elapsedUs = (Date.now() - wallStart) * 1000;
      let snap = null;
      while (idx < events.length && events[idx].t - firstT <= elapsedUs) {
        const ev = events[idx++];
        const clockMs = this.#clockMs(ev.t);
        if (ev.kind === "validation") {
          snap = this.engine.ingestValidation(ev.code, ev.hint || "", clockMs);
        } else {
          const packet = normalizeSmartSpectraMetrics(ev.decoded, clockMs);
          snap = this.engine.ingestMetrics(packet, clockMs);
        }
      }
      if (snap) this.emit("state", snap);
      if (idx >= events.length) {
        clearInterval(this.previewTimer);
        this.previewTimer = null;
        this.recordedFinished = true;
        this.engine.lastGestureNote = "Recorded live SDK run finished (end of clip)";
        this.emit("state", this.engine.getSnapshot(this.#clockMs(events.length ? events[events.length - 1].t : 0)));
      }
    }, 100);
  }

  triggerPreviewLean(seconds = 13) {
    if (this.engine.mode !== "preview") return false;
    this.previewLeanTicksRemaining = Math.max(13, Math.round(seconds));
    return true;
  }

  triggerPreviewDoubleBlink() {
    if (this.engine.mode !== "preview") return false;
    this.previewBlinkQueued = 2;
    return true;
  }

  async stop() {
    if (this.previewTimer) {
      clearInterval(this.previewTimer);
      this.previewTimer = null;
    }
    if (this.sdk) {
      const activeSdk = this.sdk;
      this.sdk = null;
      try {
        await activeSdk.stopAsync();
      } catch {
        // ignore if already stopped
      }
      try {
        await activeSdk.destroy();
      } catch {
        // ignore teardown errors
      }
    }
    this.engine.stopSession();
    this.emit("state", this.engine.getSnapshot());
  }

  #startPreviewReplay() {
    // Deterministic 1 Hz preview stream exercising the exact same ShiftEngine + adapter path.
    // Clearly flagged as OFFLINE PREVIEW MODE in the UI.
    this.previewTick = 0;
    this.previewLeanTicksRemaining = 0;
    this.previewBlinkQueued = 0;

    // Speed up preview calibration slightly if user wants quick walkthrough:
    // keep honest 20s calibration on real data, and emit 1Hz ticks with smooth physiology.
    this.previewTimer = setInterval(() => {
      this.previewTick += 1;
      const t = this.previewTick;
      const nowMs = Date.now();

      // Automatic demo arc:
      // 1-20s: calm upright baseline (~71 bpm, ~14.2 br/min, HRV ~46 ms)
      // 21-38s: gradual seated strain above personal baseline -> triggers adaptive early nudge
      // 39-52s: 13s forward comfort lean (kFaceTooLow + shifted landmarks) -> auto-credits shift!
      // 53-73s: post-shift settling window (~65 bpm, ~11.8 br/min, HRV ~54 ms) -> records Settling Delta!
      // 74+: steady monitoring (or interactive trigger-lean / trigger-blink)
      const autoLean = t >= 39 && t <= 51;
      const manualLean = this.previewLeanTicksRemaining > 0;
      if (manualLean) this.previewLeanTicksRemaining -= 1;
      const isLeaning = autoLean || manualLean;

      let pulse = 71.2 + Math.sin(t * 0.35) * 0.8;
      let breathing = 14.2 + Math.cos(t * 0.25) * 0.3;
      let hrv = 46.5 + Math.sin(t * 0.2) * 1.2;

      if (t >= 21 && t < 39) {
        const ramp = Math.min(1, (t - 20) / 8);
        pulse = 71.2 + ramp * 8.4 + Math.sin(t * 0.4) * 0.5;
        breathing = 14.2 + ramp * 3.4 + Math.cos(t * 0.3) * 0.2;
        hrv = 46.5 - ramp * 8.5;
      } else if (isLeaning) {
        pulse = 77.5;
        breathing = 16.0;
        hrv = 40.0;
      } else if (t >= 52 && t <= 75) {
        const settle = Math.min(1, (t - 51) / 10);
        pulse = 75.0 - settle * 9.8 + Math.sin(t * 0.3) * 0.4;
        breathing = 16.0 - settle * 4.0 + Math.cos(t * 0.25) * 0.2;
        hrv = 41.0 + settle * 13.5;
      } else if (t > 75) {
        pulse = 67.8 + Math.sin(t * 0.3) * 0.7;
        breathing = 12.9 + Math.cos(t * 0.25) * 0.25;
        hrv = 51.5 + Math.sin(t * 0.2) * 1.0;
      }

      let blinkDetected = false;
      if (this.previewBlinkQueued > 0) {
        blinkDetected = true;
        this.previewBlinkQueued -= 1;
      }

      const decodedShape = {
        cardio: {
          pulseRate: [{ value: pulse, stable: true, confidence: 86 }],
          hrv: [{ rmssd: hrv, sdnn: hrv + 8, meanNn: Math.round(60000 / pulse), stable: true, confidence: 82 }]
        },
        breathing: {
          rate: [{ value: breathing, stable: true, confidence: 84 }]
        },
        face: {
          blinking: blinkDetected ? [{ detected: true, stable: true }] : [],
          landmarks: [{
            stable: true,
            value: isLeaning
              ? [{ x: 0.51, y: 0.67 }, { x: 0.49, y: 0.69 }]
              : [{ x: 0.50, y: 0.48 }, { x: 0.50, y: 0.50 }]
          }]
        }
      };

      this.engine.ingestValidation(
        isLeaning ? ValidationCode.kFaceTooLow : ValidationCode.kOk,
        isLeaning ? "Forward comfort lean detected" : "Face centered",
        nowMs
      );
      const packet = normalizeSmartSpectraMetrics(decodedShape, nowMs);
      const snap = this.engine.ingestMetrics(packet, nowMs);
      this.emit("state", snap);
    }, 1000);
  }
}
