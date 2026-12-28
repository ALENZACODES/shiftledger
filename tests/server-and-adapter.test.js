import test from "node:test";
import assert from "node:assert/strict";
import { SmartSpectraSDK, ValidationCode } from "@smartspectra/node-sdk";
import { normalizeSmartSpectraMetrics, describeValidationCode } from "../src/metrics-adapter.js";
import { createShiftLedgerServer } from "../src/server.js";

test("normalizes SmartSpectra v3.5.0 protobuf-shaped metrics & empty Buffer cleanly", () => {
  assert.equal(typeof SmartSpectraSDK.version, "string");
  const fromBuf = normalizeSmartSpectraMetrics(Buffer.alloc(0), 12345);
  assert.equal(fromBuf.timestampMs, 12345);
  assert.equal(fromBuf.pulseBpm, null);

  const fromObj = normalizeSmartSpectraMetrics({
    cardio: {
      pulseRate: [{ value: 74.2, stable: true, confidence: 88 }],
      hrv: [{ rmssd: 51.4, sdnn: 60.1, meanNn: 810, stable: true, confidence: 80 }]
    },
    breathing: {
      rate: [{ value: 13.6, stable: true, confidence: 84 }]
    },
    face: {
      blinking: [{ detected: true, stable: true }],
      landmarks: [{ stable: true, value: [{ x: 0.4, y: 0.5 }, { x: 0.6, y: 0.7 }] }]
    }
  }, 5000);

  assert.equal(fromObj.pulseBpm, 74.2);
  assert.equal(fromObj.breathingRpm, 13.6);
  assert.equal(fromObj.hrvRmssdMs, 51.4);
  assert.equal(fromObj.blinkDetected, true);
  assert.equal(fromObj.landmarkCenter.x, 0.5);
  assert.equal(fromObj.landmarkCenter.y, 0.6);

  const cue = describeValidationCode(ValidationCode.kFaceTooLow);
  assert.equal(cue.isLeanCue, true);
});

test("HTTP server enforces consent gate on /api/session/start and supports preview + wipe", async () => {
  const { server, bridge } = createShiftLedgerServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Rejects start without explicit consent
    const denied = await fetch(`${baseUrl}/api/session/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ consentGranted: false, mode: "preview" })
    });
    assert.equal(denied.status, 400);

    // Accepts start with explicit consent in preview mode (telemetry OFF by default)
    const started = await fetch(`${baseUrl}/api/session/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ consentGranted: true, mode: "preview" })
    });
    assert.equal(started.status, 200);
    const startJson = await started.json();
    assert.equal(startJson.snapshot.consentGranted, true);
    assert.equal(startJson.snapshot.telemetryOptIn, false);

    // Wipe resets everything
    const wiped = await fetch(`${baseUrl}/api/session/wipe`, { method: "POST" });
    assert.equal(wiped.status, 200);
    const wipeJson = await wiped.json();
    assert.equal(wipeJson.snapshot.phase, "AWAITING_CONSENT");
    assert.equal(wipeJson.snapshot.ledgerCount, 0);
  } finally {
    await bridge.stop();
    await new Promise((resolve) => server.close(resolve));
  }
});
