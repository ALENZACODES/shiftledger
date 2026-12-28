import test from "node:test";
import assert from "node:assert/strict";
import { ValidationCode } from "@smartspectra/node-sdk";
import { ShiftEngine } from "../src/shift-engine.js";

function pkt(pulseBpm, breathingRpm, hrvRmssdMs, x = 0.5, y = 0.5, blinkDetected = false) {
  return {
    pulseBpm,
    pulseConfidence: 85,
    breathingRpm,
    breathingConfidence: 82,
    hrvRmssdMs,
    landmarkCenter: { x, y, stable: true, pointCount: 2 },
    blinkDetected
  };
}

test("enforces explicit camera consent before starting", () => {
  const engine = new ShiftEngine();
  assert.equal(engine.getSnapshot().phase, "AWAITING_CONSENT");
  assert.throws(() => engine.startSession({ consentGranted: false }), /consent/i);
  const snap = engine.startSession({ consentGranted: true, mode: "camera", nowMs: 1_000 });
  assert.equal(snap.phase, "CALIBRATING");
  assert.equal(snap.telemetryOptIn, false);
});

test("calibrates a 20s personal baseline and surfaces adaptive early-shift nudge", () => {
  const engine = new ShiftEngine({ calibrationSeconds: 20, elevatedSustainSeconds: 10 });
  engine.startSession({ consentGranted: true, mode: "preview", nowMs: 0 });

  for (let s = 1; s <= 20; s += 1) {
    engine.ingestMetrics(pkt(70, 14, 48), s * 1000);
  }
  let snap = engine.getSnapshot(20_000);
  assert.equal(snap.baseline.ready, true);
  assert.equal(snap.baseline.pulseBpm, 70);
  assert.equal(snap.phase, "MONITORING");
  assert.equal(snap.nudge.active, false);

  // Sustained pulse +8 bpm and breathing +3.5 /min above personal baseline
  for (let s = 21; s <= 35; s += 1) {
    engine.ingestMetrics(pkt(78, 17.5, 40), s * 1000);
  }
  snap = engine.getSnapshot(35_000);
  assert.equal(snap.nudge.active, true);
  assert.equal(snap.nudge.reason, "personal-baseline");
});

test("auto-credits 12s+ comfort lean via kFaceTooLow and computes Post-Shift Settling Delta", () => {
  const engine = new ShiftEngine({ calibrationSeconds: 20, leanHoldSeconds: 12, settlingWindowSeconds: 20 });
  engine.startSession({ consentGranted: true, mode: "camera", nowMs: 0 });

  for (let s = 1; s <= 20; s += 1) {
    engine.ingestMetrics(pkt(72, 14, 45), s * 1000);
  }
  // Pre-shift strain window (21..30s)
  for (let s = 21; s <= 30; s += 1) {
    engine.ingestMetrics(pkt(79, 17.2, 38), s * 1000);
  }
  // Lean forward for 13 seconds (kFaceTooLow + shifted landmarks)
  engine.ingestValidation(ValidationCode.kFaceTooLow, "Forward lean", 31_000);
  for (let s = 31; s <= 43; s += 1) {
    engine.ingestMetrics(pkt(78, 16.5, 39, 0.5, 0.68), s * 1000);
  }
  assert.equal(engine.getSnapshot(43_000).phase, "SHIFTING");

  // Return upright (kOk + upright landmarks) -> auto-credits shift and enters 20s SETTLING window
  engine.ingestValidation(ValidationCode.kOk, "Centered", 44_000);
  engine.ingestMetrics(pkt(74, 15.0, 44, 0.5, 0.5), 44_000);
  assert.equal(engine.getSnapshot(44_000).phase, "SETTLING");

  // Post-shift calmer physiology for 20s
  for (let s = 45; s <= 65; s += 1) {
    engine.ingestMetrics(pkt(71, 13.8, 49, 0.5, 0.5), s * 1000);
  }
  const snap = engine.getSnapshot(65_000);
  assert.equal(snap.phase, "MONITORING");
  assert.equal(snap.ledgerCount, 1);
  assert.ok(snap.ledger[0].delta.pulseBpm <= -4, `expected pulse drop, got ${snap.ledger[0].delta.pulseBpm}`);
  assert.ok(snap.ledger[0].delta.breathingRpm <= -1.5, `expected breathing drop, got ${snap.ledger[0].delta.breathingRpm}`);
  assert.ok(snap.ledger[0].delta.hrvRmssdMs >= 6, `expected HRV rebound, got ${snap.ledger[0].delta.hrvRmssdMs}`);
  assert.equal(snap.ledger[0].settlingSummary, "Pulse lower after shift");
});

test("auto-credits 12s+ lateral lean via facial landmarks even while validation stays kOk", () => {
  const engine = new ShiftEngine({ calibrationSeconds: 5, leanHoldSeconds: 12, settlingWindowSeconds: 5 });
  engine.startSession({ consentGranted: true, mode: "camera", nowMs: 0 });
  for (let s = 1; s <= 5; s += 1) {
    engine.ingestMetrics(pkt(70, 14, 46, 0.5, 0.5), s * 1000);
  }
  // Lean sideways (dx = +0.18) for 13s
  for (let s = 6; s <= 18; s += 1) {
    engine.ingestMetrics(pkt(73, 14.8, 44, 0.68, 0.5), s * 1000);
  }
  assert.equal(engine.getSnapshot(18_000).phase, "SHIFTING");
  assert.equal(engine.getSnapshot(18_000).lean.source, "landmarks-lateral");

  // Return upright
  engine.ingestMetrics(pkt(69, 13.5, 49, 0.5, 0.5), 19_000);
  assert.equal(engine.getSnapshot(19_000).phase, "SETTLING");
});

test("recognizes hands-free double-blink and wipes all RAM data cleanly", () => {
  const engine = new ShiftEngine({ calibrationSeconds: 5, settlingWindowSeconds: 5, doubleBlinkEnabled: true, doubleBlinkOnlyDuringNudge: false });
  engine.startSession({ consentGranted: true, mode: "camera", nowMs: 0 });
  for (let s = 1; s <= 5; s += 1) {
    engine.ingestMetrics(pkt(70, 14, 46), s * 1000);
  }
  // Two blinks 600ms apart -> double-blink shift credit
  engine.ingestMetrics(pkt(72, 14.5, 45, 0.5, 0.5, true), 6_000);
  engine.ingestMetrics(pkt(72, 14.5, 45, 0.5, 0.5, false), 6_300); // blink released
  engine.ingestMetrics(pkt(72, 14.5, 45, 0.5, 0.5, true), 6_600);
  assert.equal(engine.getSnapshot(6_600).phase, "SETTLING");

  for (let s = 7; s <= 12; s += 1) {
    engine.ingestMetrics(pkt(69, 13.5, 48), s * 1000);
  }
  assert.equal(engine.getSnapshot(12_000).ledgerCount, 1);

  // One-click RAM wipe
  const wiped = engine.wipe(13_000);
  assert.equal(wiped.consentGranted, false);
  assert.equal(wiped.phase, "AWAITING_CONSENT");
  assert.equal(wiped.ledgerCount, 0);
  assert.equal(wiped.history.length, 0);
});
