# Facts the DEV post can claim (as of Dec 27, 2026, 7:15 PM ET)

## Real Presage SDK run

- A real `@smartspectra/node-sdk` v3.5.0 run was made with `useFile()` on a recorded clip. No webcam was used.
- Clip: Coverr, "Man looking at the camera", https://coverr.co/videos/man-looking-at-the-camera-8qwpqcc5cz, Coverr License (free for commercial and personal use). The clip is a close-up of a man facing the camera outdoors, not at a desk. It was re-encoded from 24 fps to 30 fps because at 24 fps the SDK reported `kFrameRateTooLow`.
- Pexels and Pixabay returned HTTP 403 to the build machine, so a Coverr clip was used.
- Raw decoded SDK output: `docs/live-run.json` (530 metrics packets, 473 validation events, 0 SDK errors, no API key in the file).
- What the SDK returned:
  - Pulse rate, 7 readings between clip time 12.2 s and 15.7 s: 91.3, 89.2, 81.3, 81.5, 90.3, 96.7 and 94.3 bpm. Two were marked stable (91.3 and 81.3). Confidence ranged from 6.9 to 51.6.
  - Breathing rate, 2 readings: 13.4 and 15.5 per minute.
  - HRV: none returned in this 15.8 s clip.
  - Face landmarks in 447 packets, plus blink detections.
  - Validation: 441 `kOk` ("Hold still and record.") and 32 `kFaceNotForward` ("Face the camera.").
- First attempt without a Vulkan driver failed with `SDK error (8): SmartSpectra processing failed.` and the log line `Vulkan is not available: vkCreateInstance failed with ErrorIncompatibleDriver`. Using Chrome's bundled SwiftShader Vulkan driver fixed it.
- Network: during a run the SDK process held TLS connections to 198.18.128.36:443, which is `cont-api.physiology.presagetech.com`. The contents of that traffic were not inspected.
- The app has a "Live SDK run (recorded clip)" mode that replays `docs/live-run.json` through the same adapter and engine, paced by the SDK media timestamps, with the clip shown beside it. It starts no new SDK session. The screen shows the recorded pulse and breathing readings (for example 90.3 bpm and 15.5 /min near the end of the clip).
- "Offline Preview Replay: scripted data" is labelled with a persistent badge.

## Code fixes

Landed:
- Cross-site protection: the server refuses requests whose Host or Origin is not the local ShiftLedger page (403).
- Consent panel: says live modes are for adults 18 and over, need a Presage API key and internet, and that the SDK automatically sends derived measurements to Presage, where Anthropic generates AI Insights, which cannot be turned off. Telemetry label no longer claims zero transmission. Consent screenshot re-taken (`docs/images/ui-consent-gate.png`). README privacy section updated to match.
- Shortcuts ignore focused buttons, links, fields and video controls, ignore Ctrl/Cmd/Alt and key repeats. X asks for confirmation before wiping and clears the telemetry box. Focus moves to the Log Shift button after start. Shortcuts are listed on screen.
- False-credit guards: manual credit blocked during calibration; no-face, multiple-faces and excessive-motion codes count as unknown, not as a return upright; leans longer than 180 s are not credited and need an upright before the next lean; a shift still settling is finalized, not dropped, when another shift starts.
- Landmark units: real SDK landmarks are pixels. The adapter now reports face width and height, and lean detection scales the centroid shift by face size. The landmark `reset` flag is passed through and skips the position comparison.
- Ledger: window samples come from each packet, so stale values are not reused; samples flagged no-face, multiple-faces or excessive-motion are dropped; short windows or signals not ready at baseline show n/a.
- Per-signal readiness: each signal needs its own calibration samples, and pulse readings below confidence 30 do not count. Unready signals are left out of nudges and deltas, and the UI marks each signal ready or not ready.
- Double-blink: off by default, optional checkbox, only acts while a nudge is showing, 10 s cooldown, repeated packets for one blink count once.
- Undo: Undo Last Shift button and U key.
- Wipe already stopped the SDK session; it now also clears the browser sparkline and clip view.
- Failed starts (missing key or file) are checked before the engine session starts.
- File and recorded modes drive the engine clock from SDK media timestamps.
- Outcome labels renamed: "Pulse lower after shift", "Breathing lower after shift", "HRV higher after shift", "Little change after shift", "n/a (not enough ready samples)". Green delta highlight removed.

Skipped:
- Requesting only the metrics used (fix 9): kept the full breathing, cardio and face bundles, because the saved run used them and there was no time to re-verify a reduced set.
- Replay arc change (scripted lean at 45 s) and replay realism timing: not changed.
- Camera-free manual timer mode, SSE disconnect indicator: not added.
- Screen reader throttling beyond existing live regions: not changed.

## Tests

- `npm test`: 21 of 21 passing (7 original, with two updated for the blink default and renamed outcome label, plus 14 new).

## Demo video

- `shiftledger-demo-v2.mp4` and `shiftledger-demo-v2.srt`, 2 min 28 s (147.7 s).
- Local Kokoro TTS narration. Disclosure of the Offline Preview Replay comes first, in scene 1. Preview scenes are labelled scripted. No "exact" or "settled" wording.
- Scene 3 is a screen capture of the "Live SDK run (recorded clip)" replay.
- Metadata: title, artist John K, copyright Copyright (c) 2026 John K.
