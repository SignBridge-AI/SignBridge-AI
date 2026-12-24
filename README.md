<h1 align="center">SignBridge AI</h1>

<p align="center">
  Turn familiar hand gestures into readable messages using your webcam.
</p>

<p align="center">
  <a href="https://signbridgeai.varshaa.tech/detect"><strong>Try live detection</strong></a>
  &nbsp; · &nbsp;
  <a href="https://signbridgeai.varshaa.tech/signs">Browse the sign library</a>
  &nbsp; · &nbsp;
  <a href="https://github.com/chinni-d/SignBridge-AI/issues">Report an issue</a>
</p>

SignBridge AI is a browser-based communication tool for Deaf, hard-of-hearing, and nonspeaking people. **You choose the gesture and what it means.** When the camera recognizes your hand pose, the app displays your chosen words so someone unfamiliar with the gesture can read them.

[![SignBridge AI homepage with a preview of the gesture library, including Hello, Namaste, and ThankYou](web/assets/og-image.png)](https://signbridgeai.varshaa.tech/)

## Build a private gesture library

A hand signal that makes sense to your family may be unfamiliar to a new classmate or coworker. You can save that signal with a short label and use it in conversations without adding it to the public library.

1. **Sign in** with Google, Microsoft, or GitHub and open [Sign Reference](https://signbridgeai.varshaa.tech/signs).
2. **Name your gesture** and upload a clear photo of the hand pose.
3. **Keep it private** by selecting **Private (Only Me)**, then choose **Add Gesture**.
4. **Choose your library.** Select **Custom (Private)** for your own gestures or **Both (Private + Public)** to include community gestures.
5. **Try it on camera.** Open [Live Detection](https://signbridgeai.varshaa.tech/detect), choose **Gestures**, and select **Start Camera**.

Sharing is optional. Gestures submitted to the public library appear there only after approval.

## Try it without an account

- **Gesture recognition** — Pick a gesture from the reference library, hold the pose in view, and watch for its label.
- **Indian Sign Language (ISL)** — Practice fingerspelling A–Z and signing numbers 1–9.
- **Text to speech** — Spell a message, edit it on screen, and select **Speak** to read it aloud.
- **Facial expressions** — Explore how the app classifies visible expressions in real time.

## How it works

[MediaPipe](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker) tracks hand landmarks in each webcam frame. SignBridge AI uses the relative positions of those points to match gestures against the selected library. A separate classifier recognizes ISL letters and numbers.

**Live video stays in your browser.** When you save a custom gesture, the app uploads the reference photo, label, and hand measurements to your account. Neon Auth handles sign-in, Postgres stores gesture records, and object storage holds the reference images.

Recognition works best with good lighting and both hands fully visible for two-handed signs. The app recognizes individual poses and symbols. It cannot translate a full sign language conversation or determine how someone feels.

## Feedback

Found a gesture that is hard to recognize? [Open an issue](https://github.com/chinni-d/SignBridge-AI/issues) with the detection mode, browser, expected label, and result. Leave private photos and account details out of public reports.

---

[Privacy Policy](https://signbridgeai.varshaa.tech/privacy) · [Terms of Service](https://signbridgeai.varshaa.tech/terms)
