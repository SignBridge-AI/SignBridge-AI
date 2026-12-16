# SignBridge AI

Real-time hand gesture, Indian Sign Language (1–9, A–Z), and facial emotion recognition running directly in the browser with MediaPipe (`@mediapipe/tasks-vision`).

## Features
- **Gestures Mode:** 50 unique hand gestures (`Hello`, `Namaste`, `ThankYou`, `Yes`, `Bad`, `No`, `OK`, `Peace`, `ILoveYou`, `Water`, `Eat`, `Heart`, `Point`, `Four`, `CallMe`, `Promise`, `Later`, `Together`, `Help`, `Great`, `Victory`, `Strong`, `Perfect`, `Same`, `Dislike`, `Chill`, `LoveAll`, `Swear`, `Deal`, `Approve`, `Look`, `Hydrate`, `Wait`, `Grateful`, `Quiet`, `Tasty`, `Meal`, `Cancel`, `Cheers`, `Happy`, `Friend`, `Trust`, `Secret`, `CallBack`, `Answer`, `Decline`, `Focus`, `Safe`, `Pause`, `Respect`) plus custom browser-uploaded reference gestures (`localStorage`).
- **ISL (1–9, A–Z) Mode:** 35-class 2-hand combined landmark MLP classifier (`isl_landmarks_weights.json`).
- **Emotion Detection:** Facial emotion classification (`angry`, `disgust`, `fear`, `happy`, `neutral`, `sad`, `surprise`) via MediaPipe `FaceLandmarker` blendshapes.

## Structure
- `web/index.html` — Landing page overview and quick launch
- `web/detect.html` — Live webcam detection (`scripts/app.js`)
- `web/signs.html` — Sign & gesture reference gallery (`scripts/signs.js`)
- `web/scripts/` — Client-side ES modules (`app.js`, `signs.js`, `hand-features.js`, `nav.js`)
- `web/css/` — Stylesheets (`styles.css`)
- `web/assets/` — Reference hand photos (`gestures/`, `isl_signs/`) and app icons (`favicons/`)
- `web/models/` — Landmark classification models and templates (`gestures.json`, `isl_landmarks_weights.json`)
- `vercel.json` — Root Vercel deployment configuration serving `web/`

## Run Locally
Serve the project with any static server (e.g. VS Code Live Server or `npx serve web`) and open `web/index.html`.
