// ShiftLedger — Native @smartspectra/node-sdk v3.5.0 verification script
// Copyright (c) 2026 John K — MIT License

import {
  SmartSpectraSDK,
  breathingMetrics,
  cardioMetrics,
  faceMetrics,
  decodeMetrics
} from "@smartspectra/node-sdk";
import { loadLocalDotEnv, SHIFTLEDGER_REQUESTED_METRICS } from "./sdk-bridge.js";

loadLocalDotEnv();

async function main() {
  console.log("ShiftLedger SDK Check");
  console.log("---------------------");
  console.log(`Package: @smartspectra/node-sdk v${SmartSpectraSDK.version}`);
  console.log(`Requested metrics (${SHIFTLEDGER_REQUESTED_METRICS.length}):`);
  console.log(`  breathingMetrics: [${breathingMetrics.join(", ")}]`);
  console.log(`  cardioMetrics:    [${cardioMetrics.join(", ")}]`);
  console.log(`  faceMetrics:      [${faceMetrics.join(", ")}]`);

  const emptyDecoded = decodeMetrics(Buffer.alloc(0));
  console.log(`Protobuf decoder: OK (${emptyDecoded?.constructor?.name || typeof emptyDecoded})`);

  let cameras = [];
  try {
    cameras = SmartSpectraSDK.availableCameras();
    console.log(`Cameras discovered: ${cameras.length}`);
  } catch (err) {
    console.log(`Camera discovery note: ${err.message}`);
  }

  const hasKey = Boolean(process.env.SMARTSPECTRA_API_KEY && process.env.SMARTSPECTRA_API_KEY.trim());
  console.log(`SMARTSPECTRA_API_KEY present: ${hasKey ? "yes" : "no (Offline Preview mode available)"}`);
  console.log("Default SDK telemetry: disabled (enableTelemetry: false)");

  if (hasKey) {
    const sdk = new SmartSpectraSDK({
      apiKey: process.env.SMARTSPECTRA_API_KEY.trim(),
      requestedMetrics: [...SHIFTLEDGER_REQUESTED_METRICS],
      enableTelemetry: false
    });
    try {
      const readiness = await sdk.checkDeviceReadiness();
      console.log(`Device readiness: ${readiness.verdict} — ${readiness.reason}`);
    } catch (err) {
      console.log(`Device readiness note: ${err.message}`);
    } finally {
      await sdk.destroy();
    }
  }
}

main().catch((err) => {
  console.error("SDK check failed:", err.message);
  process.exit(1);
});
