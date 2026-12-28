// ShiftLedger — SmartSpectra SDK v3.5.0 protobuf & validation adapter
// Copyright (c) 2026 John K — MIT License

import { decodeMetrics, ValidationCode } from "@smartspectra/node-sdk";

export const VALIDATION_LABELS = Object.freeze({
  [ValidationCode.kOk]: { code: ValidationCode.kOk, key: "kOk", label: "Centered & ready", isLeanCue: false },
  [ValidationCode.kNoFaceFound]: { code: ValidationCode.kNoFaceFound, key: "kNoFaceFound", label: "No face in frame", isLeanCue: false },
  [ValidationCode.kMultipleFacesFound]: { code: ValidationCode.kMultipleFacesFound, key: "kMultipleFacesFound", label: "Multiple faces in frame", isLeanCue: false },
  [ValidationCode.kFaceNotCentered]: { code: ValidationCode.kFaceNotCentered, key: "kFaceNotCentered", label: "Sideways lean / off-center", isLeanCue: true },
  [ValidationCode.kFaceSizeOutOfRange]: { code: ValidationCode.kFaceSizeOutOfRange, key: "kFaceSizeOutOfRange", label: "Adjust camera distance", isLeanCue: false },
  [ValidationCode.kTooDark]: { code: ValidationCode.kTooDark, key: "kTooDark", label: "Lighting too dark", isLeanCue: false },
  [ValidationCode.kTooBright]: { code: ValidationCode.kTooBright, key: "kTooBright", label: "Lighting too bright", isLeanCue: false },
  [ValidationCode.kChestNotVisible]: { code: ValidationCode.kChestNotVisible, key: "kChestNotVisible", label: "Upper torso not visible", isLeanCue: false },
  [ValidationCode.kCameraTuning]: { code: ValidationCode.kCameraTuning, key: "kCameraTuning", label: "Camera auto-exposing", isLeanCue: false },
  [ValidationCode.kFrameRateTooLow]: { code: ValidationCode.kFrameRateTooLow, key: "kFrameRateTooLow", label: "Frame rate low", isLeanCue: false },
  [ValidationCode.kExcessiveMotion]: { code: ValidationCode.kExcessiveMotion, key: "kExcessiveMotion", label: "Movement detected", isLeanCue: false },
  [ValidationCode.kFaceTooClose]: { code: ValidationCode.kFaceTooClose, key: "kFaceTooClose", label: "Forward lean / close to lens", isLeanCue: true },
  [ValidationCode.kFaceTooFar]: { code: ValidationCode.kFaceTooFar, key: "kFaceTooFar", label: "Back from lens", isLeanCue: false },
  [ValidationCode.kFaceTooHigh]: { code: ValidationCode.kFaceTooHigh, key: "kFaceTooHigh", label: "Face high in frame", isLeanCue: false },
  [ValidationCode.kFaceTooLow]: { code: ValidationCode.kFaceTooLow, key: "kFaceTooLow", label: "Forward lean (kFaceTooLow)", isLeanCue: true },
  [ValidationCode.kFaceNotForward]: { code: ValidationCode.kFaceNotForward, key: "kFaceNotForward", label: "Turned / lateral lean", isLeanCue: true }
});

export function describeValidationCode(code, hint = "") {
  const entry = VALIDATION_LABELS[code] || {
    code,
    key: `code_${code}`,
    label: hint || `Validation code ${code}`,
    isLeanCue: false
  };
  return { ...entry, hint: hint || entry.label };
}

function latestMeasurement(list) {
  if (!Array.isArray(list) || list.length === 0) return null;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const item = list[i];
    if (item && typeof item.value === "number" && Number.isFinite(item.value)) {
      return {
        value: item.value,
        stable: Boolean(item.stable),
        confidence: typeof item.confidence === "number" ? item.confidence : null,
        timestampUs: item.timestamp ? Number(item.timestamp) : null
      };
    }
  }
  return null;
}

function latestHrv(list) {
  if (!Array.isArray(list) || list.length === 0) return null;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const item = list[i];
    if (item && typeof item.rmssd === "number" && Number.isFinite(item.rmssd)) {
      return {
        rmssd: item.rmssd,
        sdnn: typeof item.sdnn === "number" ? item.sdnn : null,
        meanNn: typeof item.meanNn === "number" ? item.meanNn : null,
        stable: Boolean(item.stable),
        confidence: typeof item.confidence === "number" ? item.confidence : null
      };
    }
  }
  return null;
}

function computeLandmarkCentroid(landmarksList) {
  if (!Array.isArray(landmarksList) || landmarksList.length === 0) return null;
  const latest = landmarksList[landmarksList.length - 1];
  const pts = latest && Array.isArray(latest.value) ? latest.value : null;
  if (!pts || pts.length === 0) return null;

  let sx = 0;
  let sy = 0;
  let count = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const pt of pts) {
    if (pt && typeof pt.x === "number" && typeof pt.y === "number" && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
      sx += pt.x;
      sy += pt.y;
      count += 1;
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
  }
  if (count === 0) return null;
  return {
    x: sx / count,
    y: sy / count,
    stable: Boolean(latest.stable),
    pointCount: count,
    // Face bounding box in the same units as x/y (pixels on real SDK payloads).
    faceWidth: count >= 3 ? maxX - minX : null,
    faceHeight: count >= 3 ? maxY - minY : null,
    // SDK marks reset: true when a landmark set cannot be associated with the previous one.
    reset: Boolean(latest.reset)
  };
}

function latestBlink(blinkingList) {
  if (!Array.isArray(blinkingList) || blinkingList.length === 0) return false;
  for (let i = blinkingList.length - 1; i >= 0; i -= 1) {
    const b = blinkingList[i];
    if (b && b.detected === true) return true;
  }
  return false;
}

// Blink events with their SDK timestamps, so the engine can count each blink once
// even though consecutive packets repeat recent blink entries.
function blinkEvents(blinkingList) {
  if (!Array.isArray(blinkingList)) return [];
  return blinkingList
    .filter((b) => b && b.detected === true)
    .map((b) => (b.timestamp !== undefined && b.timestamp !== null ? Number(b.timestamp) : null));
}

/**
 * Normalize a raw protobuf Buffer from SmartSpectraSDK 'metrics' event
 * (or an already-decoded Metrics object) into a compact ShiftLedger packet.
 */
export function normalizeSmartSpectraMetrics(rawOrDecoded, timestampMs = Date.now()) {
  const decoded = Buffer.isBuffer(rawOrDecoded) || rawOrDecoded instanceof Uint8Array
    ? decodeMetrics(rawOrDecoded)
    : rawOrDecoded || {};

  const pulse = latestMeasurement(decoded?.cardio?.pulseRate);
  const breathing = latestMeasurement(decoded?.breathing?.rate);
  const hrv = latestHrv(decoded?.cardio?.hrv);
  const landmarkCenter = computeLandmarkCentroid(decoded?.face?.landmarks);
  const blinkDetected = latestBlink(decoded?.face?.blinking);

  return {
    timestampMs,
    pulseBpm: pulse ? pulse.value : null,
    pulseConfidence: pulse ? pulse.confidence : null,
    pulseStable: pulse ? pulse.stable : false,
    breathingRpm: breathing ? breathing.value : null,
    breathingConfidence: breathing ? breathing.confidence : null,
    breathingStable: breathing ? breathing.stable : false,
    hrvRmssdMs: hrv ? hrv.rmssd : null,
    hrvStable: hrv ? hrv.stable : false,
    landmarkCenter,
    blinkDetected,
    blinkEvents: blinkEvents(decoded?.face?.blinking),
    hrvConfidence: hrv ? hrv.confidence : null,
    hrvStable: hrv ? hrv.stable : false
  };
}
