# ShiftLedger

![ShiftLedger Banner](https://raw.githubusercontent.com/ALENZACODES/shiftledger/main/docs/images/cover.png)

**Contactless Seated Comfort-Shift Companion & Post-Shift Settling Ledger** powered by **Presage SmartSpectra (`@smartspectra/node-sdk` v3.5.0)**.

Built in Toronto, Ontario, Canada by **John K**, shaped by lived experience with a T12/L1 spinal cord injury and long seated workdays in a mobility device. Targeting **Best Accessibility or Wellbeing Use** in the [Presage SmartSpectra SDK Challenge: Round Two](https://dev.to/challenges/presage-2026-12-09).

> **Strictly Non-Diagnostic Wellbeing Notice:** ShiftLedger is an everyday comfort-habit awareness companion. It does **not** diagnose, treat, cure, or prevent any medical condition and never replaces clinical advice.

---

## Why ShiftLedger Exists

When you spend long hours seated at a desk in a mobility device — especially during long Canadian winter workdays indoors — regular weight shifts are an everyday comfort habit. Kitchen timers and phone reminders are easy to silence mid-task without actually shifting, and wearables add one more strap to charge and put on.

ShiftLedger replaces nagging timers with a **zero-touch, camera-driven comfort loop**:

1. **Explicit Camera Consent Gate:** Nothing starts on page load. The session stays locked until you check the explicit consent box.
2. **20-Second Personal Baseline:** Calibrates against *your* own calm seated pulse, breathing rate, HRV, and upright facial landmarks each session — never against clinical or population cutoffs.
3. **Adaptive Early-Shift Nudge:** Surfaces a calm, non-alarming visual suggestion if pulse or breathing stays elevated above your personal baseline, or when your chosen cadence timer elapses.
4. **Zero-Touch Auto-Credit Lean Detection:** Hold a forward or sideways comfort lean for 12+ seconds (configurable 6–30s). SmartSpectra validation cues (`kFaceTooLow`, `kFaceNotCentered`, `kFaceNotForward`) and facial landmark centroid shifts track your hold and automatically credit the shift when you return upright — zero keyboard, mouse, or phone tap required.
5. **Hands-Free & Switch Access:** An experimental double-blink gesture via `face.blinking`, off by default and only active while a nudge is showing, alongside single-key shortcuts (`Space` log shift, `S` snooze 5 min, `U` undo last shift, `X` wipe RAM after confirmation). Shortcuts are ignored while a button or field has focus.
6. **Post-Shift Settling Ledger (RAM-Only):** Compares a 20-second pre-shift physiological snapshot against a 20-second post-shift settling window and logs the `Pulse Δ`, `Breath Δ`, and `HRV Δ` in volatile memory, or `n/a` when a window is too short or a signal was not ready.

---

## Screenshots

| Explicit Consent Gate & Telemetry OFF | Auto-Crediting a 12s+ Comfort Lean | Post-Shift Settling Ledger (RAM-Only) |
| :---: | :---: | :---: |
| ![Consent Gate](https://raw.githubusercontent.com/ALENZACODES/shiftledger/main/docs/images/ui-consent-gate.png) | ![Auto-Credit Lean](https://raw.githubusercontent.com/ALENZACODES/shiftledger/main/docs/images/ui-adaptive-nudge.png) | ![Settling Ledger](https://raw.githubusercontent.com/ALENZACODES/shiftledger/main/docs/images/ui-settling-ledger.png) |

*(UI screenshots captured from ShiftLedger's deterministic Offline Preview Replay mode running locally at `http://127.0.0.1:4173`.)*

---

## Quick Start

### Prerequisites
- **Node.js >= 20** (tested on Node v24.24.0, Linux x64)
- Optional for Live Camera (`useCamera`) or Recorded Video (`useFile`): a Presage SmartSpectra API key from [physiology.presagetech.com/auth/register](https://physiology.presagetech.com/auth/register) (DEV challenge participants can redeem promo code `PRESAGEDEV26` for two free months of SmartSpectra Premium).

### Install & Run

```bash
git clone https://github.com/ALENZACODES/shiftledger.git
cd shiftledger
npm install
cp .env.example .env
# Optional: add SMARTSPECTRA_API_KEY=... to .env for Live Camera or Recorded Video mode
npm start
```

Open **`http://127.0.0.1:4173`** in your browser.

- **Without an API key or webcam:** Choose **Offline Preview Replay (No API Key Needed)**, check the explicit consent box, and click **Start Session** to experience the full 20s calibration, rising-baseline nudge, 12s+ auto-credited lean, double-blink gesture, and 20s post-shift settling ledger end to end.
- **With an API key:** Choose **Live Camera (`useCamera`)** or **Recorded Video File (`useFile`)** with a local `.mp4`/`.mov` path.

### Verify SDK & Run Tests

```bash
npm run check:sdk   # Verifies @smartspectra/node-sdk v3.5.0 native FFI runtime & protobuf decoder
npm test            # Runs 7 unit & HTTP integration tests via node --test
```

---

## Consent & Data Handling Summary

- **No covert capture:** Camera never starts on load; `POST /api/session/start` rejects requests with HTTP 400 unless `consentGranted === true`.
- **Local-only server:** Strictly bound to `127.0.0.1`. Raw video frames are never saved to disk or transmitted by ShiftLedger.
- **Volatile RAM only:** Baselines, trends, and the Shift Ledger live only in process memory and clear immediately when you click **Wipe Session Data (`X`)** or stop the server.
- **SDK Telemetry OFF by default:** `SmartSpectraSDK` is initialized with `enableTelemetry: false` unless you explicitly check the optional telemetry toggle in the UI.
- **SDK Insights (live modes):** Live Camera and Recorded Video File modes are for adults 18 and over, use a Presage API key and need internet access. Per Presage's SDK privacy policy, during SDK sessions the SDK automatically sends derived measurements (pulse, breathing, HRV) to Presage, where Anthropic generates AI "Insights" from them. This cannot currently be turned off, and turning SDK telemetry off does not stop it. Offline Preview Replay sends nothing. "Live SDK run (recorded clip)" replays readings already captured in `docs/live-run.json` and starts no new SDK session.

---

## Project Structure

```text
shiftledger/
├── src/
│   ├── server.js           # Local-only 127.0.0.1 HTTP + SSE server
│   ├── sdk-bridge.js       # @smartspectra/node-sdk v3.5.0 bridge (useCamera / useFile / preview)
│   ├── metrics-adapter.js  # Protobuf decodeMetrics() & ValidationCode normalizer
│   ├── shift-engine.js     # Personal baseline, lean auto-credit, double-blink & settling ledger
│   └── check-sdk.js        # Native SDK runtime & readiness verification CLI
├── public/
│   ├── index.html          # WCAG-focused collegiate UI with consent gate & ARIA live regions
│   ├── styles.css          # High-contrast Deep Navy (#011F5B) & Crimson (#990000) on white
│   └── app.js              # Switch-accessible SSE client (Space / S / X)
├── tests/
│   ├── shift-engine.test.js
│   └── server-and-adapter.test.js
└── docs/images/            # Cover banner & live UI captures
```

## License

MIT License — Copyright (c) 2026 John K. See [LICENSE](./LICENSE).


## Live SDK Run on a Recorded Clip

`docs/live-run.json` holds the raw decoded output of a real `@smartspectra/node-sdk` v3.5.0 `useFile()` run on `docs/clips/coverr-man-looking-at-the-camera-30fps.mp4` (no API key is included). In the app, choose **Live SDK run (recorded clip)** to replay those readings through the same adapter and engine, paced by the SDK media timestamps. The clip credit and license are in [docs/CREDITS.md](docs/CREDITS.md).

To record a new run (needs an API key and, on a Linux machine without a GPU, a Vulkan driver; ShiftLedger falls back to Chrome's SwiftShader driver when it is installed):

```bash
SMARTSPECTRA_API_KEY=... node scripts/record-live-run.mjs
```

On this headless Linux machine the first attempt failed with `SDK error (8): SmartSpectra processing failed.` because `Vulkan is not available: vkCreateInstance failed with ErrorIncompatibleDriver`. Setting `VK_ICD_FILENAMES` to Chrome's SwiftShader ICD fixed it. At the clip's native 24 fps the SDK reported `kFrameRateTooLow` ("Use a camera mode that provides at least 25 frames per second.") and returned one low-confidence pulse reading, so the clip was re-encoded to 30 fps.
