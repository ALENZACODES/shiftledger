// ShiftLedger — Personal-baseline comfort-shift & post-shift settling engine
// Copyright (c) 2026 John K — MIT License
// Strictly non-diagnostic everyday comfort habit support. All data stays in RAM.

import { ValidationCode } from "@smartspectra/node-sdk";
import { describeValidationCode } from "./metrics-adapter.js";

function mean(values) {
  if (!values.length) return null;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function round1(v) {
  return v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10) / 10;
}

export class ShiftEngine {
  constructor(options = {}) {
    this.config = {
      calibrationSeconds: options.calibrationSeconds ?? 20,
      cadenceMinutes: options.cadenceMinutes ?? 20,
      leanHoldSeconds: options.leanHoldSeconds ?? 12,
      settlingWindowSeconds: options.settlingWindowSeconds ?? 20,
      pulseDeltaNudgeBpm: options.pulseDeltaNudgeBpm ?? 6.0,
      breathingDeltaNudgeRpm: options.breathingDeltaNudgeRpm ?? 2.5,
      elevatedSustainSeconds: options.elevatedSustainSeconds ?? 15,
      landmarkShiftThresholdY: options.landmarkShiftThresholdY ?? 0.11,
      landmarkShiftThresholdX: options.landmarkShiftThresholdX ?? 0.13,
      doubleBlinkWindowMs: options.doubleBlinkWindowMs ?? 1100,
      doubleBlinkAction: options.doubleBlinkAction ?? "credit", // "credit" | "snooze"
      maxHistoryPoints: options.maxHistoryPoints ?? 120,
      maxLeanSeconds: options.maxLeanSeconds ?? 180,
      landmarkFreshMs: options.landmarkFreshMs ?? 2000,
      // Landmark lean thresholds as a fraction of the face size (real SDK landmarks are pixels).
      landmarkFaceFractionY: options.landmarkFaceFractionY ?? 0.22,
      landmarkFaceFractionX: options.landmarkFaceFractionX ?? 0.26,
      // Double-blink is experimental: off unless enabled, and only armed while a nudge is showing.
      doubleBlinkEnabled: options.doubleBlinkEnabled ?? false,
      doubleBlinkOnlyDuringNudge: options.doubleBlinkOnlyDuringNudge ?? true,
      doubleBlinkCooldownMs: options.doubleBlinkCooldownMs ?? 10000,
      signalFreshMs: options.signalFreshMs ?? 15000,
      minPulseConfidence: options.minPulseConfidence ?? 30,
      minWindowSamples: options.minWindowSamples ?? 3
    };
    this.resetAll();
  }

  resetAll() {
    this.consentGranted = false;
    this.telemetryOptIn = false;
    this.mode = "idle";
    this.phase = "AWAITING_CONSENT"; // AWAITING_CONSENT | CALIBRATING | MONITORING | SHIFTING | SETTLING
    this.startedAtMs = null;
    this.lastShiftAtMs = null;
    this.snoozedUntilMs = null;

    this.calibrationSamples = [];
    this.baseline = {
      ready: false,
      progressPct: 0,
      pulseBpm: null,
      breathingRpm: null,
      hrvRmssdMs: null,
      faceX: null,
      faceY: null,
      faceWidth: null,
      faceHeight: null,
      pulseReady: false,
      breathingReady: false,
      hrvReady: false
    };

    this.latest = {
      timestampMs: null,
      pulseBpm: null,
      pulseConfidence: null,
      breathingRpm: null,
      breathingConfidence: null,
      hrvRmssdMs: null,
      validation: describeValidationCode(ValidationCode.kOk),
      landmarkCenter: null
    };

    this.recentWindow = []; // last ~20s of metrics for pre-shift snapshot
    this.history = []; // sparkline samples in RAM

    this.elevatedSinceMs = null;
    this.nudge = {
      active: false,
      reason: null,
      message: null
    };

    this.leanStartedAtMs = null;
    this.leanTriggerSource = null;
    this.preShiftSnapshot = null;

    this.pendingSettling = null; // { id, startedAtMs, returnAtMs, holdSeconds, trigger, pre, samples }
    this.ledger = []; // RAM-only shift entries

    this.lastBlinkAtMs = null;
    this.blinkCount = 0;
    this.blinkWasDetected = false;
    this.lastBlinkActionAtMs = null;
    this.seenBlinkTimestamps = new Set();
    this.lastGestureNote = null;
    this.leanBlocked = false;
    this.signalSeenAt = { pulse: null, breathing: null, hrv: null };
  }

  updateConfig(partial = {}) {
    if (typeof partial.cadenceMinutes === "number" && partial.cadenceMinutes >= 5 && partial.cadenceMinutes <= 60) {
      this.config.cadenceMinutes = partial.cadenceMinutes;
    }
    if (typeof partial.leanHoldSeconds === "number" && partial.leanHoldSeconds >= 6 && partial.leanHoldSeconds <= 30) {
      this.config.leanHoldSeconds = partial.leanHoldSeconds;
    }
    if (partial.doubleBlinkAction === "credit" || partial.doubleBlinkAction === "snooze") {
      this.config.doubleBlinkAction = partial.doubleBlinkAction;
    }
  }

  startSession({ consentGranted, mode = "camera", telemetryOptIn = false, nowMs = Date.now(), cadenceMinutes, leanHoldSeconds } = {}) {
    if (consentGranted !== true) {
      throw new Error("Explicit camera consent is required before starting ShiftLedger.");
    }
    this.resetAll();
    this.updateConfig({ cadenceMinutes, leanHoldSeconds });
    this.consentGranted = true;
    this.telemetryOptIn = Boolean(telemetryOptIn);
    this.mode = mode;
    this.phase = "CALIBRATING";
    this.startedAtMs = nowMs;
    this.lastShiftAtMs = nowMs;
    return this.getSnapshot(nowMs);
  }

  stopSession(nowMs = Date.now()) {
    this.mode = "idle";
    if (!this.consentGranted) {
      this.phase = "AWAITING_CONSENT";
    }
    return this.getSnapshot(nowMs);
  }

  wipe(nowMs = Date.now()) {
    this.resetAll();
    return this.getSnapshot(nowMs);
  }

  snooze(minutes = 5, nowMs = Date.now()) {
    if (!this.consentGranted) return this.getSnapshot(nowMs);
    this.snoozedUntilMs = nowMs + minutes * 60_000;
    this.nudge = { active: false, reason: null, message: null };
    this.elevatedSinceMs = null;
    this.lastGestureNote = `Snoozed comfort nudge for ${minutes} min`;
    return this.getSnapshot(nowMs);
  }

  creditManualShift(trigger = "switch-key", nowMs = Date.now()) {
    if (!this.consentGranted || this.mode === "idle") return this.getSnapshot(nowMs);
    if (!this.baseline.ready) {
      this.lastGestureNote = "Shift not logged: the personal baseline is still calibrating";
      return this.getSnapshot(nowMs);
    }
    if (this.pendingSettling) this.#finalizeSettling(nowMs); // don't drop a shift that is still settling
    const pre = this.#computeWindowAverage(this.recentWindow, nowMs);
    this.lastShiftAtMs = nowMs;
    this.snoozedUntilMs = null;
    this.nudge = { active: false, reason: null, message: null };
    this.elevatedSinceMs = null;
    this.leanStartedAtMs = null;
    this.leanTriggerSource = null;

    const entryId = `shift-${this.ledger.length + 1}`;
    this.pendingSettling = {
      id: entryId,
      startedAtMs: nowMs,
      returnAtMs: nowMs,
      holdSeconds: 0,
      trigger,
      pre,
      samples: []
    };
    this.phase = "SETTLING";
    this.lastGestureNote = trigger === "double-blink"
      ? "Double-blink recognized — shift logged, observing settling window"
      : "Comfort shift logged — observing 20s post-shift settling window";
    return this.getSnapshot(nowMs);
  }

  undoLastShift(nowMs = Date.now()) {
    if (!this.consentGranted) return this.getSnapshot(nowMs);
    if (this.pendingSettling) {
      this.pendingSettling = null;
      this.phase = this.baseline.ready ? "MONITORING" : "CALIBRATING";
      this.lastGestureNote = "Undid the shift that was still being measured";
      return this.getSnapshot(nowMs);
    }
    const removed = this.ledger.shift();
    this.lastGestureNote = removed ? "Undid the most recent ledger entry" : "Nothing to undo";
    return this.getSnapshot(nowMs);
  }

  setDoubleBlinkEnabled(enabled) {
    this.config.doubleBlinkEnabled = Boolean(enabled);
  }

  ingestValidation(code, hint = "", nowMs = Date.now()) {
    if (!this.consentGranted) return this.getSnapshot(nowMs);
    this.latest.validation = describeValidationCode(code, hint);
    this.#evaluateLeanState(nowMs);
    return this.getSnapshot(nowMs);
  }

  ingestMetrics(packet, nowMs = packet?.timestampMs ?? Date.now()) {
    if (!this.consentGranted) return this.getSnapshot(nowMs);

    if (packet.pulseBpm !== null && packet.pulseBpm !== undefined) {
      this.latest.pulseBpm = packet.pulseBpm;
      this.latest.pulseConfidence = packet.pulseConfidence ?? null;
    }
    if (packet.breathingRpm !== null && packet.breathingRpm !== undefined) {
      this.latest.breathingRpm = packet.breathingRpm;
      this.latest.breathingConfidence = packet.breathingConfidence ?? null;
    }
    if (packet.hrvRmssdMs !== null && packet.hrvRmssdMs !== undefined) {
      this.latest.hrvRmssdMs = packet.hrvRmssdMs;
    }
    if (packet.landmarkCenter) {
      this.latest.landmarkCenter = packet.landmarkCenter;
      this.latest.landmarkAtMs = nowMs;
    }
    this.latest.timestampMs = nowMs;

    // Readiness: remember when each signal last produced a usable value.
    if (typeof packet.pulseBpm === "number" && Number.isFinite(packet.pulseBpm)) {
      const confOk = packet.pulseConfidence === null || packet.pulseConfidence === undefined
        || packet.pulseConfidence >= this.config.minPulseConfidence;
      if (confOk) this.signalSeenAt.pulse = nowMs;
    }
    if (typeof packet.breathingRpm === "number" && Number.isFinite(packet.breathingRpm)) {
      this.signalSeenAt.breathing = nowMs;
    }
    if (typeof packet.hrvRmssdMs === "number" && Number.isFinite(packet.hrvRmssdMs)) {
      this.signalSeenAt.hrv = nowMs;
    }

    // Window samples come from this packet only, so a signal that stops reporting
    // drops out of the averages instead of repeating a stale value.
    const flagged = this.#isFlaggedValidation();
    const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    const sample = {
      t: nowMs,
      pulseBpm: flagged ? null : num(packet.pulseBpm),
      breathingRpm: flagged ? null : num(packet.breathingRpm),
      hrvRmssdMs: flagged ? null : num(packet.hrvRmssdMs),
      faceX: packet.landmarkCenter ? packet.landmarkCenter.x : null,
      faceY: packet.landmarkCenter ? packet.landmarkCenter.y : null,
      faceWidth: packet.landmarkCenter ? packet.landmarkCenter.faceWidth ?? null : null,
      faceHeight: packet.landmarkCenter ? packet.landmarkCenter.faceHeight ?? null : null,
      flagged
    };

    // Keep rolling ~20s pre-shift window when not actively leaning
    if (this.phase !== "SHIFTING") {
      this.recentWindow.push(sample);
      const cutoff = nowMs - 20_000;
      while (this.recentWindow.length > 0 && this.recentWindow[0].t < cutoff) {
        this.recentWindow.shift();
      }
    }

    // Sparkline history in RAM
    this.history.push({
      t: nowMs,
      pulseBpm: round1(this.latest.pulseBpm),
      breathingRpm: round1(this.latest.breathingRpm),
      hrvRmssdMs: round1(this.latest.hrvRmssdMs)
    });
    if (this.history.length > this.config.maxHistoryPoints) {
      this.history.shift();
    }

    // Double-blink hands-free gesture (experimental, off by default).
    for (const blinkAt of this.#newBlinkEvents(packet)) {
      this.#handleBlink(blinkAt, nowMs);
    }

    // Phase 1: 20-second personal baseline calibration
    if (this.phase === "CALIBRATING") {
      this.calibrationSamples.push(sample);
      const elapsedSec = (nowMs - this.startedAtMs) / 1000;
      this.baseline.progressPct = Math.min(100, Math.round((elapsedSec / this.config.calibrationSeconds) * 100));
      if (elapsedSec >= this.config.calibrationSeconds && this.calibrationSamples.length >= 3) {
        const avg = this.#computeWindowAverage(this.calibrationSamples, nowMs);
        const minN = this.config.minWindowSamples;
        this.baseline = {
          ready: true,
          progressPct: 100,
          pulseBpm: round1(avg.pulseBpm),
          breathingRpm: round1(avg.breathingRpm),
          hrvRmssdMs: round1(avg.hrvRmssdMs),
          faceX: avg.faceX,
          faceY: avg.faceY,
          faceWidth: avg.faceWidth,
          faceHeight: avg.faceHeight,
          // Per-signal readiness: a signal needs enough calibration samples of its own.
          pulseReady: avg.counts.pulse >= minN,
          breathingReady: avg.counts.breathing >= minN,
          hrvReady: avg.counts.hrv >= minN
        };
        this.phase = "MONITORING";
      }
      return this.getSnapshot(nowMs);
    }

    // Phase 2: Post-shift settling observation
    if (this.phase === "SETTLING" && this.pendingSettling) {
      this.pendingSettling.samples.push(sample);
      const settleElapsed = (nowMs - this.pendingSettling.returnAtMs) / 1000;
      if (settleElapsed >= this.config.settlingWindowSeconds) {
        this.#finalizeSettling(nowMs);
      }
    }

    // Phase 3: Evaluate lean posture & adaptive comfort nudge
    this.#evaluateLeanState(nowMs);
    if (this.phase === "MONITORING") {
      this.#evaluateAdaptiveNudge(nowMs);
    }

    return this.getSnapshot(nowMs);
  }

  #isFlaggedValidation() {
    const code = this.latest.validation?.code;
    return code === ValidationCode.kNoFaceFound
      || code === ValidationCode.kMultipleFacesFound
      || code === ValidationCode.kExcessiveMotion;
  }

  #signalReady(name, nowMs) {
    const seen = this.signalSeenAt[name];
    return seen !== null && seen !== undefined && (nowMs - seen) <= this.config.signalFreshMs;
  }

  // Returns timestamps (or null) for blinks not seen in earlier packets.
  #newBlinkEvents(packet) {
    const events = [];
    if (Array.isArray(packet.blinkEvents) && packet.blinkEvents.length > 0) {
      for (const ts of packet.blinkEvents) {
        if (ts === null) continue;
        if (!this.seenBlinkTimestamps.has(ts)) {
          this.seenBlinkTimestamps.add(ts);
          events.push(ts);
        }
      }
      if (this.seenBlinkTimestamps.size > 200) {
        this.seenBlinkTimestamps = new Set([...this.seenBlinkTimestamps].slice(-50));
      }
      return events;
    }
    // Packets without blink timestamps: count only the rising edge.
    const detected = Boolean(packet.blinkDetected);
    if (detected && !this.blinkWasDetected) events.push(null);
    this.blinkWasDetected = detected;
    return events;
  }

  #handleBlink(_blinkAt, nowMs) {
    this.blinkCount += 1;
    if (!this.config.doubleBlinkEnabled) return;
    if (this.config.doubleBlinkOnlyDuringNudge && !this.nudge.active) {
      this.lastBlinkAtMs = null;
      return;
    }
    if (this.lastBlinkActionAtMs !== null && (nowMs - this.lastBlinkActionAtMs) < this.config.doubleBlinkCooldownMs) return;
    if (this.lastBlinkAtMs !== null && (nowMs - this.lastBlinkAtMs) <= this.config.doubleBlinkWindowMs) {
      this.lastBlinkAtMs = null;
      this.lastBlinkActionAtMs = nowMs;
      if (this.config.doubleBlinkAction === "snooze") {
        this.snooze(5, nowMs);
        this.lastGestureNote = "Double-blink recognized — nudges snoozed 5 min";
      } else {
        this.creditManualShift("double-blink", nowMs);
      }
    } else {
      this.lastBlinkAtMs = nowMs;
    }
  }

  #isCurrentlyLeaning(nowMs) {
    const v = this.latest.validation;
    // No face, several faces, heavy motion, or a flagged frame: position unknown.
    // Neither a lean nor a return upright.
    if (v?.code === ValidationCode.kNoFaceFound
      || v?.code === ValidationCode.kMultipleFacesFound
      || v?.code === ValidationCode.kExcessiveMotion) {
      return { leaning: false, source: null, unknown: true };
    }
    if (v?.isLeanCue) return { leaning: true, source: v.key };
    const lm = this.latest.landmarkCenter;
    const fresh = this.latest.landmarkAtMs !== null && this.latest.landmarkAtMs !== undefined
      && (nowMs - this.latest.landmarkAtMs) <= this.config.landmarkFreshMs;
    if (!fresh && this.leanStartedAtMs !== null && String(this.leanTriggerSource).startsWith("landmarks")) {
      return { leaning: false, source: null, unknown: true };
    }
    if (lm?.reset) {
      // Landmark set not associated with the previous one: skip the position comparison.
      return { leaning: false, source: null, unknown: this.leanStartedAtMs !== null };
    }
    if (fresh && this.baseline.ready && this.baseline.faceX !== null && this.baseline.faceY !== null && lm) {
      const dx = Math.abs(lm.x - this.baseline.faceX);
      const dy = Math.abs(lm.y - this.baseline.faceY);
      const fw = this.baseline.faceWidth;
      const fh = this.baseline.faceHeight;
      if (fw && fh && fw > 0 && fh > 0) {
        // Scale the centroid shift by face size, so pixel and normalized landmarks behave alike.
        if (dy / fh >= this.config.landmarkFaceFractionY) return { leaning: true, source: "landmarks-forward" };
        if (dx / fw >= this.config.landmarkFaceFractionX) return { leaning: true, source: "landmarks-lateral" };
      } else {
        if (dy >= this.config.landmarkShiftThresholdY) return { leaning: true, source: "landmarks-forward" };
        if (dx >= this.config.landmarkShiftThresholdX) return { leaning: true, source: "landmarks-lateral" };
      }
    }
    return { leaning: false, source: null };
  }

  #evaluateLeanState(nowMs) {
    if (!this.baseline.ready) return;
    const { leaning, source, unknown } = this.#isCurrentlyLeaning(nowMs);

    if (this.leanStartedAtMs !== null && (nowMs - this.leanStartedAtMs) / 1000 > this.config.maxLeanSeconds) {
      this.leanStartedAtMs = null;
      this.leanTriggerSource = null;
      this.preShiftSnapshot = null;
      this.leanBlocked = true; // wait for a real upright before timing a new lean
      this.phase = this.pendingSettling ? "SETTLING" : "MONITORING";
      this.lastGestureNote = "Lean not credited: no return upright within the time limit";
    }
    if (unknown) return;

    if (leaning) {
      if (this.leanBlocked) return;
      if (this.leanStartedAtMs === null) {
        this.leanStartedAtMs = nowMs;
        this.leanTriggerSource = source;
        this.preShiftSnapshot = this.#computeWindowAverage(this.recentWindow, nowMs);
        this.phase = "SHIFTING";
      }
      return;
    }

    // Returned upright
    this.leanBlocked = false;
    if (this.leanStartedAtMs !== null) {
      const heldSec = (nowMs - this.leanStartedAtMs) / 1000;
      const trigger = this.leanTriggerSource || "auto-lean";
      const pre = this.preShiftSnapshot || this.#computeWindowAverage(this.recentWindow, nowMs);

      this.leanStartedAtMs = null;
      this.leanTriggerSource = null;
      this.preShiftSnapshot = null;

      if (heldSec >= this.config.leanHoldSeconds) {
        if (this.pendingSettling) this.#finalizeSettling(nowMs);
        this.lastShiftAtMs = nowMs;
        this.snoozedUntilMs = null;
        this.nudge = { active: false, reason: null, message: null };
        this.elevatedSinceMs = null;
        this.pendingSettling = {
          id: `shift-${this.ledger.length + 1}`,
          startedAtMs: nowMs - Math.round(heldSec * 1000),
          returnAtMs: nowMs,
          holdSeconds: round1(heldSec),
          trigger: `auto-lean (${trigger})`,
          pre,
          samples: []
        };
        this.phase = "SETTLING";
        this.lastGestureNote = `Auto-credited ${round1(heldSec)}s comfort shift — measuring the 20s post-shift window`;
      } else {
        this.phase = this.pendingSettling ? "SETTLING" : "MONITORING";
      }
    }
  }

  #evaluateAdaptiveNudge(nowMs) {
    if (this.snoozedUntilMs && nowMs < this.snoozedUntilMs) {
      this.nudge = { active: false, reason: null, message: null };
      return;
    }

    const minutesSinceShift = this.lastShiftAtMs ? (nowMs - this.lastShiftAtMs) / 60_000 : 0;
    if (minutesSinceShift >= this.config.cadenceMinutes) {
      this.nudge = {
        active: true,
        reason: "cadence",
        message: `It has been ${Math.floor(minutesSinceShift)} min since your last shift — lean forward or sideways for ${this.config.leanHoldSeconds}s to auto-credit.`
      };
      return;
    }

    const pulseReady = this.baseline.pulseReady !== false && this.#signalReady("pulse", nowMs);
    const breathReady = this.baseline.breathingReady !== false && this.#signalReady("breathing", nowMs);
    const pulseDelta = (pulseReady && this.baseline.pulseBpm !== null && this.latest.pulseBpm !== null)
      ? this.latest.pulseBpm - this.baseline.pulseBpm
      : 0;
    const breathDelta = (breathReady && this.baseline.breathingRpm !== null && this.latest.breathingRpm !== null)
      ? this.latest.breathingRpm - this.baseline.breathingRpm
      : 0;

    const isElevated = pulseDelta >= this.config.pulseDeltaNudgeBpm || breathDelta >= this.config.breathingDeltaNudgeRpm;
    if (isElevated) {
      if (this.elevatedSinceMs === null) {
        this.elevatedSinceMs = nowMs;
      } else if ((nowMs - this.elevatedSinceMs) / 1000 >= this.config.elevatedSustainSeconds) {
        this.nudge = {
          active: true,
          reason: "personal-baseline",
          message: `Pulse (+${round1(pulseDelta)} bpm) or breathing (+${round1(breathDelta)} /min) is running above your session baseline — good time for an early comfort shift?`
        };
      }
    } else {
      this.elevatedSinceMs = null;
      if (this.nudge.reason === "personal-baseline") {
        this.nudge = { active: false, reason: null, message: null };
      }
    }
  }

  #finalizeSettling(nowMs) {
    const p = this.pendingSettling;
    if (!p) return;
    const post = this.#computeWindowAverage(p.samples, nowMs);
    const minN = this.config.minWindowSamples;
    // Short windows (too few samples of that signal) and signals that were not ready
    // at baseline show n/a instead of a delta.
    const usable = (name, readyKey) => p.pre.counts[name] >= minN && post.counts[name] >= minN
      && this.baseline[readyKey] !== false;
    const deltaPulse = (usable("pulse", "pulseReady") && p.pre.pulseBpm !== null && post.pulseBpm !== null) ? round1(post.pulseBpm - p.pre.pulseBpm) : null;
    const deltaBreathing = (usable("breathing", "breathingReady") && p.pre.breathingRpm !== null && post.breathingRpm !== null) ? round1(post.breathingRpm - p.pre.breathingRpm) : null;
    const deltaHrv = (usable("hrv", "hrvReady") && p.pre.hrvRmssdMs !== null && post.hrvRmssdMs !== null) ? round1(post.hrvRmssdMs - p.pre.hrvRmssdMs) : null;

    let settlingSummary = "Logged";
    if (deltaPulse === null && deltaBreathing === null && deltaHrv === null) {
      settlingSummary = "n/a (not enough ready samples)";
    } else if (deltaPulse !== null && deltaPulse <= -2) {
      settlingSummary = "Pulse lower after shift";
    } else if (deltaBreathing !== null && deltaBreathing <= -1) {
      settlingSummary = "Breathing lower after shift";
    } else if (deltaHrv !== null && deltaHrv >= 3) {
      settlingSummary = "HRV higher after shift";
    } else {
      settlingSummary = "Little change after shift";
    }

    this.ledger.unshift({
      id: p.id,
      timestampMs: nowMs,
      trigger: p.trigger,
      holdSeconds: p.holdSeconds,
      pre: {
        pulseBpm: round1(p.pre.pulseBpm),
        breathingRpm: round1(p.pre.breathingRpm),
        hrvRmssdMs: round1(p.pre.hrvRmssdMs)
      },
      post: {
        pulseBpm: round1(post.pulseBpm),
        breathingRpm: round1(post.breathingRpm),
        hrvRmssdMs: round1(post.hrvRmssdMs)
      },
      delta: {
        pulseBpm: deltaPulse,
        breathingRpm: deltaBreathing,
        hrvRmssdMs: deltaHrv
      },
      settlingSummary
    });

    this.pendingSettling = null;
    this.phase = "MONITORING";
    this.lastGestureNote = `Shift recorded in RAM ledger: ${settlingSummary}`;
  }

  #computeWindowAverage(samples) {
    const clean = samples.filter(s => !s.flagged);
    const vals = (key) => clean.map(s => s[key]).filter(v => typeof v === "number" && Number.isFinite(v));
    const pulses = vals("pulseBpm");
    const breaths = vals("breathingRpm");
    const hrvs = vals("hrvRmssdMs");
    const xs = vals("faceX");
    const ys = vals("faceY");
    const fws = vals("faceWidth");
    const fhs = vals("faceHeight");
    return {
      pulseBpm: mean(pulses),
      breathingRpm: mean(breaths),
      hrvRmssdMs: mean(hrvs),
      faceX: mean(xs),
      faceY: mean(ys),
      faceWidth: mean(fws),
      faceHeight: mean(fhs),
      counts: { pulse: pulses.length, breathing: breaths.length, hrv: hrvs.length }
    };
  }

  getSnapshot(nowMs = Date.now()) {
    const leanHoldElapsedSec = this.leanStartedAtMs !== null
      ? round1((nowMs - this.leanStartedAtMs) / 1000)
      : 0;
    const settlingElapsedSec = this.pendingSettling
      ? round1((nowMs - this.pendingSettling.returnAtMs) / 1000)
      : 0;
    const minutesSinceShift = this.lastShiftAtMs !== null
      ? round1((nowMs - this.lastShiftAtMs) / 60_000)
      : 0;

    return {
      consentGranted: this.consentGranted,
      telemetryOptIn: this.telemetryOptIn,
      mode: this.mode,
      phase: this.phase,
      config: { ...this.config },
      baseline: { ...this.baseline },
      latest: {
        timestampMs: this.latest.timestampMs,
        pulseBpm: round1(this.latest.pulseBpm),
        pulseConfidence: round1(this.latest.pulseConfidence),
        breathingRpm: round1(this.latest.breathingRpm),
        breathingConfidence: round1(this.latest.breathingConfidence),
        hrvRmssdMs: round1(this.latest.hrvRmssdMs),
        validation: this.latest.validation,
        landmarkCenter: this.latest.landmarkCenter
      },
      cadence: {
        minutesSinceShift,
        cadenceMinutes: this.config.cadenceMinutes,
        progressPct: Math.min(100, Math.round((minutesSinceShift / this.config.cadenceMinutes) * 100)),
        snoozedUntilMs: this.snoozedUntilMs
      },
      lean: {
        active: this.leanStartedAtMs !== null,
        elapsedSec: leanHoldElapsedSec,
        targetSec: this.config.leanHoldSeconds,
        source: this.leanTriggerSource
      },
      settling: {
        active: this.pendingSettling !== null,
        elapsedSec: settlingElapsedSec,
        targetSec: this.config.settlingWindowSeconds
      },
      nudge: { ...this.nudge },
      lastGestureNote: this.lastGestureNote,
      doubleBlinkEnabled: this.config.doubleBlinkEnabled,
      signals: {
        pulse: { ready: Boolean(this.baseline.ready && this.baseline.pulseReady && this.#signalReady("pulse", nowMs)) },
        breathing: { ready: Boolean(this.baseline.ready && this.baseline.breathingReady && this.#signalReady("breathing", nowMs)) },
        hrv: { ready: Boolean(this.baseline.ready && this.baseline.hrvReady && this.#signalReady("hrv", nowMs)) }
      },
      ledgerCount: this.ledger.length,
      ledger: this.ledger,
      history: this.history.slice(-60)
    };
  }
}
