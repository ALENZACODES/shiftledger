// ShiftLedger frontend controller — switch-accessible SSE client
// Copyright (c) 2026 John K — MIT License

const el = (id) => document.getElementById(id);

const consentCheckbox = el("consent-checkbox");
const telemetryCheckbox = el("telemetry-checkbox");
const modeSelect = el("mode-select");
const videoPathWrap = el("video-path-wrap");
const videoPathInput = el("video-path");
const cadenceInput = el("cadence-input");
const holdInput = el("hold-input");

const btnStart = el("btn-start");
const btnStop = el("btn-stop");
const btnWipe = el("btn-wipe");
const btnLogShift = el("btn-log-shift");
const btnManualShift = el("btn-manual-shift");
const btnSnooze = el("btn-snooze");
const btnSnoozeBar = el("btn-snooze-bar");
const btnPreviewLean = el("btn-preview-lean");
const btnPreviewBlink = el("btn-preview-blink");
const errorBanner = el("error-banner");

function fmtSigned(v, unit = "") {
  if (v === null || v === undefined) return "--";
  const sign = v > 0 ? "+" : "";
  return `${sign}${v}${unit}`;
}

function fmtTime(ms) {
  const d = new Date(ms);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function updateSparkline(history) {
  const pulseEl = el("spark-pulse");
  const breathEl = el("spark-breath");
  if (!Array.isArray(history) || history.length < 2) {
    pulseEl.setAttribute("points", "");
    breathEl.setAttribute("points", "");
    return;
  }

  const W = 560;
  const H = 110;
  const step = W / Math.max(1, history.length - 1);

  const pulsePts = [];
  const breathPts = [];
  history.forEach((pt, idx) => {
    const x = Math.round(idx * step);
    if (typeof pt.pulseBpm === "number") {
      const clamped = Math.max(50, Math.min(115, pt.pulseBpm));
      const y = Math.round(H - ((clamped - 50) / 65) * (H - 16) - 8);
      pulsePts.push(`${x},${y}`);
    }
    if (typeof pt.breathingRpm === "number") {
      const clamped = Math.max(6, Math.min(28, pt.breathingRpm));
      const y = Math.round(H - ((clamped - 6) / 22) * (H - 16) - 8);
      breathPts.push(`${x},${y}`);
    }
  });
  pulseEl.setAttribute("points", pulsePts.join(" "));
  breathEl.setAttribute("points", breathPts.join(" "));
}

let lastSnapshot = null;
function renderSnapshot(snap) {
  if (!snap) return;
  lastSnapshot = snap;

  el("phase-pill").textContent = snap.phase.replace(/_/g, " ");
  el("badge-telemetry").textContent = snap.telemetryOptIn ? "SDK Telemetry: OPTED IN" : "SDK Telemetry: OFF";

  const active = snap.mode !== "idle";
  btnStop.disabled = !active;
  btnStart.disabled = !consentCheckbox.checked;

  const modeLabels = {
    idle: "IDLE",
    camera: "LIVE CAMERA (useCamera)",
    file: "VIDEO FILE (useFile)",
    preview: "OFFLINE PREVIEW REPLAY: SCRIPTED DATA",
    recorded: "LIVE SDK RUN (RECORDED CLIP)"
  };
  const shownMode = snap.mode === "idle" ? modeSelect.value : snap.mode;
  const badge = el("source-badge");
  const badgeText = {
    preview: "Offline Preview Replay: scripted data — not a Presage measurement",
    recorded: "Live SDK run (recorded clip): real @smartspectra/node-sdk v3.5.0 useFile() readings from docs/live-run.json",
    camera: "Live Camera (useCamera): Presage SDK session",
    file: "Recorded Video File (useFile): Presage SDK session"
  };
  badge.textContent = badgeText[shownMode] || "Choose an input source.";
  badge.classList.toggle("preview", shownMode === "preview");
  const clipCard = el("clip-card");
  clipCard.hidden = shownMode !== "recorded";
  const clipVideo = el("clip-video");
  if (snap.mode === "recorded" && clipVideo.paused && !clipVideo.dataset.started) {
    clipVideo.dataset.started = "1";
    clipVideo.currentTime = 0;
    clipVideo.play().catch(() => {});
  }
  if (snap.mode !== "recorded" && clipVideo.dataset.started) {
    delete clipVideo.dataset.started;
    clipVideo.pause();
  }
  el("mode-tag").textContent = modeLabels[snap.mode] || snap.mode.toUpperCase();
  btnPreviewLean.hidden = snap.mode !== "preview";
  btnPreviewBlink.hidden = snap.mode !== "preview";

  // Metric cards
  el("val-pulse").innerHTML = snap.latest.pulseBpm !== null
    ? `${snap.latest.pulseBpm} <small>bpm</small>`
    : `-- <small>bpm</small>`;
  const readyTag = (name) => snap.signals && snap.baseline.ready ? (snap.signals[name].ready ? " · ready" : " · not ready") : "";
  el("meta-pulse").textContent = snap.baseline.ready
    ? `Personal baseline: ${snap.baseline.pulseBpm ?? "--"} bpm${readyTag("pulse")}`
    : `Calibrating personal baseline (${snap.baseline.progressPct}%)`;

  el("val-breathing").innerHTML = snap.latest.breathingRpm !== null
    ? `${snap.latest.breathingRpm} <small>/min</small>`
    : `-- <small>/min</small>`;
  el("meta-breathing").textContent = snap.baseline.ready
    ? `Personal baseline: ${snap.baseline.breathingRpm ?? "--"} /min${readyTag("breathing")}`
    : `Calibrating personal baseline (${snap.baseline.progressPct}%)`;

  el("val-hrv").innerHTML = snap.latest.hrvRmssdMs !== null
    ? `${snap.latest.hrvRmssdMs} <small>ms</small>`
    : `-- <small>ms</small>`;
  el("meta-hrv").textContent = snap.baseline.ready
    ? `Personal baseline: ${snap.baseline.hrvRmssdMs ?? "--"} ms${readyTag("hrv")}`
    : `Calibrating personal baseline (${snap.baseline.progressPct}%)`;

  el("val-posture").textContent = snap.latest.validation?.label || "Waiting";
  el("meta-posture").textContent = snap.lean.active
    ? `Holding comfort lean: ${snap.lean.elapsedSec}s / ${snap.lean.targetSec}s (${snap.lean.source})`
    : `Auto-credits ${snap.config.leanHoldSeconds}s+ forward or sideways lean`;

  // Progress bar
  let label = "Waiting for explicit camera consent";
  let pct = 0;
  if (snap.phase === "CALIBRATING") {
    label = "Calibrating 20s personal session baseline...";
    pct = snap.baseline.progressPct;
  } else if (snap.phase === "SHIFTING") {
    label = `Auto-crediting comfort lean (${snap.lean.elapsedSec}s / ${snap.lean.targetSec}s)`;
    pct = Math.min(100, Math.round((snap.lean.elapsedSec / snap.lean.targetSec) * 100));
  } else if (snap.phase === "SETTLING") {
    label = `Measuring post-shift settling delta (${snap.settling.elapsedSec}s / ${snap.settling.targetSec}s)`;
    pct = Math.min(100, Math.round((snap.settling.elapsedSec / snap.settling.targetSec) * 100));
  } else if (snap.phase === "MONITORING") {
    label = `Cadence timer: ${snap.cadence.minutesSinceShift} / ${snap.cadence.cadenceMinutes} min since last shift`;
    pct = snap.cadence.progressPct;
  }
  el("loop-status-label").textContent = label;
  el("loop-status-pct").textContent = `${pct}%`;
  el("loop-progress-fill").style.width = `${pct}%`;
  el("loop-progress-bar").setAttribute("aria-valuenow", String(pct));

  // Nudge banner
  const nudgeBanner = el("nudge-banner");
  if (snap.nudge && snap.nudge.active) {
    nudgeBanner.hidden = false;
    el("nudge-message").textContent = snap.nudge.message;
  } else {
    nudgeBanner.hidden = true;
  }

  el("gesture-note").textContent = snap.lastGestureNote || "";
  updateSparkline(snap.history);

  // Ledger table
  el("ledger-count").textContent = `${snap.ledgerCount} ${snap.ledgerCount === 1 ? "Shift" : "Shifts"}`;
  const tbody = el("ledger-body");
  if (!snap.ledger || snap.ledger.length === 0) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="7">No shifts logged yet. Lean forward/sideways for ${snap.config.leanHoldSeconds}s+, double-blink, or press Space.</td></tr>`;
  } else {
    tbody.innerHTML = snap.ledger.map((row) => {
      const pGood = false;
      const bGood = row.delta.breathingRpm !== null && row.delta.breathingRpm <= -1;
      const hGood = row.delta.hrvRmssdMs !== null && row.delta.hrvRmssdMs >= 3;
      return `<tr>
        <td>${fmtTime(row.timestampMs)}</td>
        <td>${row.trigger}</td>
        <td>${row.holdSeconds}s</td>
        <td>${row.delta.pulseBpm === null ? "n/a" : fmtSigned(row.delta.pulseBpm, " bpm")}</td>
        <td>${row.delta.breathingRpm === null ? "n/a" : fmtSigned(row.delta.breathingRpm, " /m")}</td>
        <td>${row.delta.hrvRmssdMs === null ? "n/a" : fmtSigned(row.delta.hrvRmssdMs, " ms")}</td>
        <td><strong>${row.settlingSummary}</strong></td>
      </tr>`;
    }).join("");
  }
}

async function apiPost(path, body = {}) {
  errorBanner.textContent = "";
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  if (!res.ok) {
    errorBanner.textContent = data.error || "Request failed";
    return null;
  }
  if (data.snapshot) renderSnapshot(data.snapshot);
  return data;
}

consentCheckbox.addEventListener("change", () => {
  btnStart.disabled = !consentCheckbox.checked;
});

modeSelect.addEventListener("change", () => {
  videoPathWrap.hidden = modeSelect.value !== "file";
  renderSnapshot(lastSnapshot);
});

btnStart.addEventListener("click", async () => {
  const data = await apiPost("/api/session/start", {
    consentGranted: consentCheckbox.checked,
    mode: modeSelect.value,
    telemetryOptIn: telemetryCheckbox.checked,
    videoPath: videoPathInput.value.trim(),
    cadenceMinutes: Number(cadenceInput.value) || 20,
    leanHoldSeconds: Number(holdInput.value) || 12
  });
  if (data) {
    const blinkBox = el("blink-checkbox");
    if (blinkBox) await apiPost("/api/session/double-blink", { enabled: blinkBox.checked });
    btnManualShift.focus();
  }
});

btnStop.addEventListener("click", () => apiPost("/api/session/stop"));
function wipeSession() {
  consentCheckbox.checked = false;
  telemetryCheckbox.checked = false;
  const blinkBox = el("blink-checkbox");
  if (blinkBox) blinkBox.checked = false;
  btnStart.disabled = true;
  // Clear browser-side buffers and the clip view.
  el("spark-pulse").setAttribute("points", "");
  el("spark-breath").setAttribute("points", "");
  const clipVideo = el("clip-video");
  clipVideo.pause();
  delete clipVideo.dataset.started;
  errorBanner.textContent = "";
  apiPost("/api/session/wipe");
}

btnWipe.addEventListener("click", () => wipeSession());
el("btn-undo").addEventListener("click", () => apiPost("/api/session/undo"));

btnLogShift.addEventListener("click", () => apiPost("/api/session/manual-shift"));
btnManualShift.addEventListener("click", () => apiPost("/api/session/manual-shift"));
btnSnooze.addEventListener("click", () => apiPost("/api/session/snooze", { minutes: 5 }));
btnSnoozeBar.addEventListener("click", () => apiPost("/api/session/snooze", { minutes: 5 }));
btnPreviewLean.addEventListener("click", () => apiPost("/api/preview/trigger-lean"));
btnPreviewBlink.addEventListener("click", () => apiPost("/api/preview/trigger-blink"));

// Single-key shortcuts: Space (log shift), S (snooze 5m), U (undo), X (wipe, with confirmation).
// Ignored while a button, link, field or menu has focus, while a modifier is held, and on key repeat.
window.addEventListener("keydown", (ev) => {
  if (ev.repeat || ev.ctrlKey || ev.metaKey || ev.altKey) return;
  const t = ev.target;
  if (t && t.closest && t.closest("input, textarea, select, button, a, video, [contenteditable]")) return;
  if (ev.code === "Space") {
    ev.preventDefault();
    apiPost("/api/session/manual-shift");
  } else if (ev.key === "s" || ev.key === "S") {
    ev.preventDefault();
    apiPost("/api/session/snooze", { minutes: 5 });
  } else if (ev.key === "u" || ev.key === "U") {
    ev.preventDefault();
    apiPost("/api/session/undo");
  } else if (ev.key === "x" || ev.key === "X") {
    ev.preventDefault();
    if (window.confirm("Wipe this session? This stops the SDK session and clears all in-memory data.")) {
      wipeSession();
    }
  }
});

// Initial status + live SSE stream
fetch("/api/status").then(r => r.json()).then((data) => {
  if (data.runtime?.sdkVersion) {
    el("badge-sdk").textContent = `@smartspectra/node-sdk v${data.runtime.sdkVersion}`;
  }
  if (data.snapshot) renderSnapshot(data.snapshot);
}).catch(() => {});

const es = new EventSource("/api/stream");
es.onmessage = (ev) => {
  try {
    renderSnapshot(JSON.parse(ev.data));
  } catch {}
};
es.addEventListener("sdkError", (ev) => {
  try {
    const parsed = JSON.parse(ev.data);
    errorBanner.textContent = parsed.message || "SmartSpectra SDK error";
  } catch {}
});
