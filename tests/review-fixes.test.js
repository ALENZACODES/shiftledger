import test from "node:test";
import http from "node:http";
import assert from "node:assert/strict";
import fs from "node:fs";
import msgs from "@smartspectra/node-sdk/messages";
import { ValidationCode } from "@smartspectra/node-sdk";
import { ShiftEngine } from "../src/shift-engine.js";
import { normalizeSmartSpectraMetrics } from "../src/metrics-adapter.js";
import { createShiftLedgerServer } from "../src/server.js";

function pkt(pulseBpm, breathingRpm, hrvRmssdMs, x = 0.5, y = 0.5, blinkDetected = false) {
  return {
    pulseBpm, pulseConfidence: 85, breathingRpm, breathingConfidence: 82, hrvRmssdMs,
    landmarkCenter: { x, y, stable: true, pointCount: 2 },
    blinkDetected
  };
}

function calibrated(opts = {}) {
  const engine = new ShiftEngine({ calibrationSeconds: 5, leanHoldSeconds: 12, settlingWindowSeconds: 5, ...opts });
  engine.startSession({ consentGranted: true, mode: "camera", nowMs: 0 });
  for (let s = 1; s <= 5; s += 1) engine.ingestMetrics(pkt(70, 14, 46), s * 1000);
  engine.ingestValidation(ValidationCode.kOk, "Centered", 5_000);
  return engine;
}

async function withServer(fn) {
  const { server, bridge } = createShiftLedgerServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    await fn(`http://127.0.0.1:${port}`, port, bridge);
  } finally {
    await bridge.stop();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("C01 adapter reads protobuf bytes built with the SDK's own Metrics class", () => {
  const { Metrics } = msgs;
  const bytes = Metrics.encode(Metrics.create({
    cardio: { pulseRate: [{ value: 74.2, stable: true, confidence: 88 }], hrv: [{ rmssd: 51.4, stable: true }] },
    breathing: { rate: [{ value: 13.6, stable: false, confidence: 30 }] },
    face: { blinking: [{ detected: true }], landmarks: [{ value: [{ x: 0.4, y: 0.5 }, { x: 0.6, y: 0.7 }] }] }
  })).finish();
  const n = normalizeSmartSpectraMetrics(Buffer.from(bytes), 5000);
  assert.ok(Math.abs(n.pulseBpm - 74.2) < 0.01);
  assert.ok(Math.abs(n.landmarkCenter.y - 0.6) < 0.01);
  assert.equal(n.breathingStable, false);
});

test("adapter reports face size in pixels and passes the landmark reset flag", () => {
  const n = normalizeSmartSpectraMetrics({
    face: { landmarks: [{ reset: true, value: [{ x: 800, y: 300 }, { x: 1100, y: 320 }, { x: 950, y: 700 }] }] }
  }, 1);
  assert.equal(n.landmarkCenter.faceWidth, 300);
  assert.equal(n.landmarkCenter.faceHeight, 400);
  assert.equal(n.landmarkCenter.reset, true);
});

test("C05 server refuses cross-site and non-local Host requests", async () => {
  await withServer(async (base, port) => {
    const cross = await fetch(`${base}/api/session/start`, {
      method: "POST",
      headers: { "Content-Type": "text/plain", Origin: "https://evil.example" },
      body: JSON.stringify({ consentGranted: true, mode: "preview" })
    });
    assert.equal(cross.status, 403);
    // fetch() will not send a custom Host header, so use a raw HTTP request.
    const rebindStatus = await new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/api/status", headers: { Host: `evil.example:${port}` } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(rebindStatus, 403);
    const local = await fetch(`${base}/api/status`, { headers: { Origin: `http://127.0.0.1:${port}` } });
    assert.equal(local.status, 200);
  });
});

test("manual shift is blocked during calibration", () => {
  const engine = new ShiftEngine({ calibrationSeconds: 20 });
  engine.startSession({ consentGranted: true, mode: "camera", nowMs: 0 });
  engine.ingestMetrics(pkt(70, 14, 46), 1000);
  const snap = engine.creditManualShift("switch-key", 2000);
  assert.equal(snap.phase, "CALIBRATING");
  assert.equal(snap.settling.active, false);
});

test("leaving the frame during a lean does not credit the lean", () => {
  const engine = calibrated();
  engine.ingestValidation(ValidationCode.kFaceTooLow, "lean", 6_000);
  engine.ingestMetrics(pkt(72, 14, 45), 7_000);
  engine.ingestValidation(ValidationCode.kNoFaceFound, "No face", 19_000);
  engine.ingestMetrics(pkt(72, 14, 45), 19_500);
  const snap = engine.getSnapshot(19_500);
  assert.notEqual(snap.phase, "SETTLING");
  assert.equal(snap.ledgerCount, 0);
  assert.equal(snap.lean.active, true);
});

test("a lean longer than the time limit is not credited, and needs an upright before the next lean", () => {
  const engine = calibrated({ maxLeanSeconds: 60 });
  engine.ingestValidation(ValidationCode.kFaceTooLow, "lean", 6_000);
  engine.ingestMetrics(pkt(72, 14, 45), 70_000);
  let snap = engine.getSnapshot(70_000);
  assert.equal(snap.lean.active, false);
  engine.ingestValidation(ValidationCode.kOk, "upright", 71_000);
  engine.ingestMetrics(pkt(72, 14, 45), 71_000);
  snap = engine.getSnapshot(71_000);
  assert.equal(snap.phase, "MONITORING");
  assert.equal(snap.ledgerCount, 0);
});

test("landmark lean detection scales pixel landmarks by face size", () => {
  const engine = new ShiftEngine({ calibrationSeconds: 5, leanHoldSeconds: 12 });
  engine.startSession({ consentGranted: true, mode: "file", nowMs: 0 });
  const px = (cx, cy) => ({
    pulseBpm: 70, breathingRpm: 14, hrvRmssdMs: null,
    landmarkCenter: { x: cx, y: cy, stable: true, pointCount: 478, faceWidth: 400, faceHeight: 500, reset: false },
    blinkDetected: false
  });
  for (let s = 1; s <= 5; s += 1) engine.ingestMetrics(px(1000, 500), s * 1000);
  // Small drift (20 px = 4% of face height) is not a lean.
  engine.ingestMetrics(px(1000, 520), 6_000);
  assert.equal(engine.getSnapshot(6_000).phase, "MONITORING");
  // 150 px down = 30% of face height: forward lean.
  engine.ingestMetrics(px(1000, 650), 7_000);
  const snap = engine.getSnapshot(7_000);
  assert.equal(snap.phase, "SHIFTING");
  assert.equal(snap.lean.source, "landmarks-forward");
});

test("double-blink is off by default", () => {
  const engine = calibrated();
  engine.ingestMetrics(pkt(72, 14, 45, 0.5, 0.5, true), 6_000);
  engine.ingestMetrics(pkt(72, 14, 45, 0.5, 0.5, false), 6_300);
  engine.ingestMetrics(pkt(72, 14, 45, 0.5, 0.5, true), 6_600);
  assert.equal(engine.getSnapshot(6_600).phase, "MONITORING");
});

test("repeated blink-positive packets for one blink count as one blink", () => {
  const engine = calibrated({ doubleBlinkEnabled: true, doubleBlinkOnlyDuringNudge: false });
  const withBlink = (ts) => ({ ...pkt(72, 14, 45), blinkEvents: [ts] });
  engine.ingestMetrics(withBlink(6_000_000), 6_000);
  engine.ingestMetrics(withBlink(6_000_000), 6_033);
  engine.ingestMetrics(withBlink(6_000_000), 6_066);
  assert.equal(engine.getSnapshot(6_066).phase, "MONITORING");
  engine.ingestMetrics(withBlink(6_600_000), 6_600);
  assert.equal(engine.getSnapshot(6_600).phase, "SETTLING");
});

test("undo removes the most recent ledger entry", () => {
  const engine = calibrated();
  engine.creditManualShift("switch-key", 6_000);
  for (let s = 7; s <= 12; s += 1) engine.ingestMetrics(pkt(70, 14, 46), s * 1000);
  assert.equal(engine.getSnapshot(12_000).ledgerCount, 1);
  const snap = engine.undoLastShift(12_500);
  assert.equal(snap.ledgerCount, 0);
});

test("short post-shift windows show n/a instead of a delta", () => {
  const engine = calibrated({ settlingWindowSeconds: 20 });
  engine.creditManualShift("switch-key", 6_000);
  engine.ingestMetrics(pkt(60, 10, 60), 7_000);
  const snap = engine.getSnapshot(27_000);
  engine.ingestMetrics(pkt(60, 10, 60), 27_000);
  const done = engine.getSnapshot(27_000);
  assert.equal(done.ledgerCount, 1);
  assert.equal(done.ledger[0].delta.pulseBpm, null);
  assert.match(done.ledger[0].settlingSummary, /n\/a/);
  assert.ok(snap);
});

test("window samples use the packet, so a signal that stops reporting drops out", () => {
  const engine = calibrated({ settlingWindowSeconds: 5 });
  engine.creditManualShift("switch-key", 6_000);
  // Only breathing reported after the shift; pulse must not reuse the old value.
  for (let s = 7; s <= 12; s += 1) {
    engine.ingestMetrics({ pulseBpm: null, breathingRpm: 13, hrvRmssdMs: null, landmarkCenter: null, blinkDetected: false }, s * 1000);
  }
  const snap = engine.getSnapshot(12_000);
  assert.equal(snap.ledgerCount, 1);
  assert.equal(snap.ledger[0].post.pulseBpm, null);
  assert.equal(snap.ledger[0].delta.pulseBpm, null);
});

test("wipe stops the session and clears engine state; recorded live-run log has no API key", async () => {
  await withServer(async (base) => {
    await fetch(`${base}/api/session/start`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ consentGranted: true, mode: "preview" })
    });
    const wiped = await fetch(`${base}/api/session/wipe`, { method: "POST" });
    const json = await wiped.json();
    assert.equal(json.snapshot.mode, "idle");
    assert.equal(json.snapshot.consentGranted, false);
    assert.equal(json.snapshot.history.length, 0);
  });
  const log = JSON.parse(fs.readFileSync(new URL("../docs/live-run.json", import.meta.url), "utf8"));
  assert.equal(log.input.mode, "useFile");
  assert.ok(log.metrics.length > 100);
  assert.equal(log.errors.length, 0);
  assert.ok(!/apiKey|api_key/i.test(JSON.stringify(Object.keys(log))));
});

test("recorded live SDK run mode replays captured readings through the engine", async () => {
  await withServer(async (base) => {
    const started = await fetch(`${base}/api/session/start`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ consentGranted: true, mode: "recorded" })
    });
    assert.equal(started.status, 200);
    const json = await started.json();
    assert.equal(json.snapshot.mode, "recorded");
    await new Promise((r) => setTimeout(r, 2500));
    const status = await (await fetch(`${base}/api/status`)).json();
    assert.ok(status.snapshot.latest.landmarkCenter, "landmarks from the recorded SDK run should appear");
  });
});
