# Credits

## Recorded clip used for the live SDK run

- **Clip:** "Man looking at the camera" (close-up shot of a man looking at the camera)
- **Source:** Coverr
- **Page URL:** https://coverr.co/videos/man-looking-at-the-camera-8qwpqcc5cz
- **Download URL:** https://cdn.coverr.co/videos/coverr-man-looking-at-the-camera-5977/1080p.mp4
- **License:** Coverr License (https://coverr.co/license). Coverr states that everything it publishes is free for commercial and personal projects, and that videos downloaded from the Coverr website never need attribution. Credit is given here anyway.
- **Downloaded:** December 27, 2026
- **Changes:** re-encoded from 24 fps to 30 fps with ffmpeg (`fps=30`, H.264, audio removed) because the SDK reported `kFrameRateTooLow` at 24 fps. Saved as `docs/clips/coverr-man-looking-at-the-camera-30fps.mp4`.
- **Why not Pexels or Pixabay:** both sites returned HTTP 403 to this build machine, so a Coverr clip with a clear free license was used instead.

## Narration

- Demo narration was generated locally with Kokoro TTS. No ElevenLabs.
