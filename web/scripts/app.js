import {
  FilesetResolver,
  FaceLandmarker,
  HandLandmarker,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/+esm";
import { getCachedUserHint, getSession } from "./auth.js";
import { fetchCloudGestures } from "./gestures-api.js?v=2";
import {
  CUSTOM_GESTURES_KEY,
  extractSingleHand78,
  GESTURE_SCOPE_KEY,
  loadCustomGestures,
  loadGestureScope,
} from "./hand-features.js";

const EMOTION_CLASSES = [
  "angry",
  "disgust",
  "fear",
  "happy",
  "neutral",
  "sad",
  "surprise",
];

const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
  [5, 9], [9, 13], [13, 17],
];

const els = {
  statusPill: document.getElementById("statusPill"),
  statusText: document.getElementById("statusText"),
  toggleCamBtn: document.getElementById("toggleCamBtn"),
  modeDropdown: document.getElementById("modeDropdown"),
  modeDropdownTrigger: document.getElementById("modeDropdownTrigger"),
  modeTriggerIcon: document.getElementById("modeTriggerIcon"),
  modeTriggerLabel: document.getElementById("modeTriggerLabel"),
  modeDropdownMenu: document.getElementById("modeDropdownMenu"),
  emotionToggle: document.getElementById("emotionToggle"),
  video: document.getElementById("webcam"),
  canvas: document.getElementById("overlay"),
  cameraPlaceholder: document.getElementById("cameraPlaceholder"),
  handInfo: document.getElementById("handInfo"),
  fpsLabel: document.getElementById("fpsLabel"),
  emotionValue: document.getElementById("emotionValue"),
  emotionConf: document.getElementById("emotionConf"),
  emotionCandidates: document.getElementById("emotionCandidates"),
  signHeader: document.getElementById("signHeader"),
  signValue: document.getElementById("signValue"),
  signConf: document.getElementById("signConf"),
  signCandidates: document.getElementById("signCandidates"),
  spelledBox: document.getElementById("spelledBox"),
  copyBtn: document.getElementById("copyBtn"),
  spaceBtn: document.getElementById("spaceBtn"),
  backBtn: document.getElementById("backBtn"),
  speakBtn: document.getElementById("speakBtn"),
  clearBtn: document.getElementById("clearBtn"),
};

const ctx = els.canvas.getContext("2d");

class WordSpellBuffer {
  constructor(confThreshold = 0.55, stableFrames = 6, releaseFrames = 3) {
    this.confThreshold = confThreshold;
    this.stableFrames = stableFrames;
    this.releaseFrames = releaseFrames;
    this.clear();
  }

  clear() {
    this.text = "";
    this.candidate = null;
    this.candidateCount = 0;
    this.lastCommitted = null;
    this.releaseCount = 0;
  }

  backspace() {
    if (this.text.length > 0) {
      this.text = this.text.slice(0, -1);
    }
  }

  addSpace() {
    if (this.text.length > 0 && !this.text.endsWith(" ")) {
      this.text += " ";
    }
  }

  update(label, confidence) {
    if (!label || confidence < this.confThreshold) {
      this.candidate = null;
      this.candidateCount = 0;
      this.releaseCount += 1;
      if (this.releaseCount >= this.releaseFrames) {
        this.lastCommitted = null;
      }
      return this.text;
    }

    this.releaseCount = 0;
    if (label === this.candidate) {
      this.candidateCount += 1;
    } else {
      this.candidate = label;
      this.candidateCount = 1;
    }

    if (
      this.candidateCount >= this.stableFrames &&
      label !== this.lastCommitted
    ) {
      if (label === "space") {
        this.addSpace();
      } else if (label === "del") {
        this.backspace();
      } else if (label.length > 1) {
        if (this.text.length > 0 && !this.text.endsWith(" ")) {
          this.text += " ";
        }
        this.text += `${label} `;
      } else {
        this.text += label;
      }
      this.lastCommitted = label;
      if (this.text.length > 120) {
        this.text = this.text.slice(-120);
      }
    }
    return this.text;
  }
}

const state = {
  handLandmarker: null,
  faceLandmarker: null,
  models: {},
  builtinGestures: [],
  cloudGestures: [],
  customGestures: [],
  isSignedIn: Boolean(getCachedUserHint()),
  gestureScope: loadGestureScope(),
  mode: document.querySelector("#modeDropdownMenu .dropdown-option.active")?.dataset.mode || "gestures",
  running: false,
  stream: null,
  rafId: 0,
  frameCount: 0,
  lastVideoTime: -1,
  lastFrameAt: 0,
  fps: 0,
  cachedEmotion: null,
  spell: new WordSpellBuffer(),
};

function setStatus(text, kind = "") {
  if (els.statusText) {
    els.statusText.textContent = text;
  } else {
    els.statusPill.textContent = text;
  }
  els.statusPill.className = `status-pill ${kind}`.trim();
}

function softmax(logits) {
  let max = -Infinity;
  for (let i = 0; i < logits.length; i += 1) {
    if (logits[i] > max) max = logits[i];
  }
  const exps = new Float32Array(logits.length);
  let sum = 0;
  for (let i = 0; i < logits.length; i += 1) {
    const v = Math.exp(logits[i] - max);
    exps[i] = v;
    sum += v;
  }
  for (let i = 0; i < logits.length; i += 1) {
    exps[i] /= sum + 1e-9;
  }
  return exps;
}

function forwardMLP(bundle, inputVec) {
  let x = inputVec;
  const numLayers = bundle.layers.length;
  for (let l = 0; l < numLayers; l += 1) {
    const { w, b, inDim, outDim } = bundle.layers[l];
    const next = new Float32Array(outDim);
    const applyRelu = l < numLayers - 1;
    for (let j = 0; j < outDim; j += 1) {
      let acc = b[j];
      for (let i = 0; i < inDim; i += 1) {
        acc += x[i] * w[i * outDim + j];
      }
      next[j] = applyRelu && acc < 0 ? 0 : acc;
    }
    x = next;
  }
  return softmax(x);
}

function prepareWeightBundle(raw) {
  const layers = [];
  let idx = 0;
  while (raw[`w${idx}`] && raw[`b${idx}`]) {
    const w2d = raw[`w${idx}`];
    const b1d = raw[`b${idx}`];
    const inDim = w2d.length;
    const outDim = b1d.length;
    const wFlat = new Float32Array(inDim * outDim);
    for (let i = 0; i < inDim; i += 1) {
      for (let j = 0; j < outDim; j += 1) {
        wFlat[i * outDim + j] = w2d[i][j];
      }
    }
    layers.push({
      w: wFlat,
      b: Float32Array.from(b1d),
      inDim,
      outDim,
    });
    idx += 1;
  }
  return {
    classes: raw.classes.map(String),
    dualHand: layers[0].inDim === 156,
    layers,
  };
}

function extractGestureExtra(vec78) {
  const tips = [4, 8, 12, 16, 20];
  const out = new Float32Array(9);
  for (let i = 0; i < tips.length; i += 1) {
    const t = tips[i] * 3;
    out[i] = Math.hypot(vec78[t], vec78[t + 1]);
  }
  out[5] = Math.hypot(vec78[12] - vec78[24], vec78[13] - vec78[25]) * 1.5;
  for (let i = 0; i < 3; i += 1) {
    const a = tips[i + 1] * 3;
    const b = tips[i + 2] * 3;
    out[6 + i] = Math.hypot(vec78[a] - vec78[b], vec78[a + 1] - vec78[b + 1]) * 2.0;
  }
  return out;
}

/** Computes RBF similarity between two 78-D normalized hand feature vectors. */
function gestureSim78(v1, v2) {
  let coordSq = 0;
  for (let i = 0; i < 21; i += 1) {
    const dx = v1[i * 3] - v2[i * 3];
    const dy = v1[i * 3 + 1] - v2[i * 3 + 1];
    coordSq += dx * dx + dy * dy;
  }
  const coordRms = Math.sqrt(coordSq / 42);

  let angSq = 0;
  for (let i = 63; i < 78; i += 1) {
    const da = v1[i] - v2[i];
    angSq += da * da;
  }
  const angRms = Math.sqrt(angSq / 15);

  const e1 = extractGestureExtra(v1);
  const e2 = extractGestureExtra(v2);
  let extSq = 0;
  for (let i = 0; i < e1.length; i += 1) {
    const de = e1[i] - e2[i];
    extSq += de * de;
  }
  const extRms = Math.sqrt(extSq / e1.length);

  const dist = 0.35 * coordRms + 0.35 * (angRms * 2.0) + 0.30 * (extRms * 0.5);
  return Math.exp(-8.5 * dist * dist);
}

function passesDirectionCheck(hand, requireDir) {
  if (!requireDir) return true;
  const scale = Math.max(
    0.03,
    Math.hypot(hand.lms[9].x - hand.lms[0].x, hand.lms[9].y - hand.lms[0].y)
  );
  const dyThumb = hand.lms[4].y - hand.lms[2].y;
  if (requireDir === "up") return dyThumb < -0.1 * scale;
  if (requireDir === "down") return dyThumb > 0.1 * scale;
  return true;
}

/** Matches live 1- or 2-hand landmarks against stored static and combo gesture templates. */
function matchGestures(validHands, gesturesList, width, height) {
  const scores = [];
  const sortedHands = [...validHands].sort((a, b) => a.wristX - b.wristX);
  const perHandScores = sortedHands.map(() => new Map());

  let liveWristDist = 0;
  if (sortedHands.length >= 2) {
    const h0 = sortedHands[0].lms;
    const h1 = sortedHands[1].lms;
    const s0 = Math.hypot((h0[9].x - h0[0].x) * width, (h0[9].y - h0[0].y) * height);
    const s1 = Math.hypot((h1[9].x - h1[0].x) * width, (h1[9].y - h1[0].y) * height);
    const avgScale = Math.max(1e-4, 0.5 * (s0 + s1));
    liveWristDist =
      Math.hypot((h1[0].x - h0[0].x) * width, (h1[0].y - h0[0].y) * height) / avgScale;
  }

  for (const tmpl of gesturesList) {
    let prob = 0;
    if (tmpl.handsCount === 2 && sortedHands.length >= 2 && tmpl.vec156) {
      const t0 = tmpl.vec156.slice(0, 78);
      const t1 = tmpl.vec156.slice(78, 156);
      const sDirect =
        0.5 *
        (gestureSim78(sortedHands[0].vec78, t0) + gestureSim78(sortedHands[1].vec78, t1));
      const sSwapped =
        0.5 *
        (gestureSim78(sortedHands[1].vec78Flipped, t0) +
          gestureSim78(sortedHands[0].vec78Flipped, t1));
      const wristPenalty =
        typeof tmpl.wristDistNorm === "number"
          ? Math.exp(-1.2 * (liveWristDist - tmpl.wristDistNorm) ** 2)
          : 1.0;
      prob = Math.max(sDirect, sSwapped) * wristPenalty;
    } else if (tmpl.handsCount === 1 && tmpl.vec78) {
      sortedHands.forEach((hand, hIdx) => {
        if (!passesDirectionCheck(hand, tmpl.requireDir)) {
          perHandScores[hIdx].set(tmpl.name, 0);
          return;
        }
        const s1 = gestureSim78(hand.vec78, tmpl.vec78);
        const s2 = gestureSim78(hand.vec78Flipped, tmpl.vec78);
        const handScore = Math.max(s1, s2);
        perHandScores[hIdx].set(tmpl.name, handScore);
        if (handScore > prob) prob = handScore;
      });
      if (sortedHands.length >= 2) {
        prob *= 0.85;
      }
    }
    if (prob > 0) {
      scores.push({ label: tmpl.name, prob });
    }
  }

  if (sortedHands.length >= 2) {
    for (const tmpl of gesturesList) {
      if (!Array.isArray(tmpl.comboPair) || tmpl.comboPair.length !== 2) continue;
      const [leftName, rightName] = tmpl.comboPair;
      const a0 = perHandScores[0].get(leftName) || 0;
      const b1 = perHandScores[1].get(rightName) || 0;
      const a1 = perHandScores[1].get(leftName) || 0;
      const b0 = perHandScores[0].get(rightName) || 0;

      const sFwd = Math.min(a0, b1) >= 0.72 ? Math.min(0.99, 0.5 * (a0 + b1) + 0.05) : 0;
      const sRev = Math.min(a1, b0) >= 0.72 ? Math.min(0.99, 0.5 * (a1 + b0) + 0.05) : 0;
      const comboProb = Math.max(sFwd, sRev);
      if (comboProb > 0) {
        scores.push({ label: tmpl.name, prob: comboProb });
      }
    }
  }

  scores.sort((a, b) => b.prob - a.prob);
  return scores.slice(0, 3);
}

function topKFromProbs(probs, classes, k = 3) {
  const indexed = Array.from(probs, (prob, idx) => ({
    label: classes[idx],
    prob,
  }));
  indexed.sort((a, b) => b.prob - a.prob);
  return indexed.slice(0, k);
}

function renderCandidates(container, items, isEmotion = false) {
  container.innerHTML = "";
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "cand-row";

    const name = document.createElement("span");
    name.textContent = item.label;

    const track = document.createElement("div");
    track.className = "bar-track";
    const fill = document.createElement("div");
    fill.className = isEmotion ? "bar-fill emotion" : "bar-fill";
    fill.style.width = `${(item.prob * 100).toFixed(1)}%`;
    track.appendChild(fill);

    const pct = document.createElement("span");
    pct.textContent = `${(item.prob * 100).toFixed(1)}%`;

    row.append(name, track, pct);
    container.appendChild(row);
  }
}

function updateSpelledUI() {
  els.spelledBox.textContent = state.spell.text || "—";
}

function scoreEmotionsFromBlendshapes(scores, topK = 3) {
  const g = (name) => scores[name] || 0;

  const smile = 0.5 * (g("mouthSmileLeft") + g("mouthSmileRight"));
  const cheek = 0.5 * (g("cheekSquintLeft") + g("cheekSquintRight"));
  const jaw = g("jawOpen");
  const eyeWide = 0.5 * (g("eyeWideLeft") + g("eyeWideRight"));
  const browOuter = 0.5 * (g("browOuterUpLeft") + g("browOuterUpRight"));
  const browInner = g("browInnerUp");
  const browDown = 0.5 * (g("browDownLeft") + g("browDownRight"));
  const mouthPress = 0.5 * (g("mouthPressLeft") + g("mouthPressRight"));
  const eyeSquint = 0.5 * (g("eyeSquintLeft") + g("eyeSquintRight"));
  const noseSneer = 0.5 * (g("noseSneerLeft") + g("noseSneerRight"));
  const upperUp = 0.5 * (g("mouthUpperUpLeft") + g("mouthUpperUpRight"));
  const frown = 0.5 * (g("mouthFrownLeft") + g("mouthFrownRight"));
  const stretch = 0.5 * (g("mouthStretchLeft") + g("mouthStretchRight"));

  const happy = Math.max(0, 1.60 * smile + 0.50 * cheek);
  const surprise = Math.max(0, 1.15 * jaw + 1.10 * eyeWide + 0.70 * browOuter - 0.50 * smile);
  const angry = Math.max(0, 1.65 * browDown + 0.55 * mouthPress + 0.25 * eyeSquint - 0.40 * smile);
  const disgust = Math.max(0, 1.75 * noseSneer + 0.65 * upperUp + 0.35 * browDown - 0.40 * smile);
  const sad = Math.max(0, 1.25 * frown + 0.90 * browInner - 0.50 * smile - 0.40 * jaw);
  const fear = Math.max(0, 1.10 * eyeWide + 0.95 * browInner + 0.85 * stretch - 0.50 * smile - 0.35 * jaw);

  const maxExpr = Math.max(happy, surprise, angry, disgust, sad, fear);
  const neutral = Math.max(0.05, 0.52 - 0.85 * maxExpr);

  const scaled = new Float32Array([
    angry * 4.0,
    disgust * 4.0,
    fear * 4.0,
    happy * 4.0,
    neutral * 4.0,
    sad * 4.0,
    surprise * 4.0,
  ]);
  const probs = softmax(scaled);
  return topKFromProbs(probs, EMOTION_CLASSES, topK);
}

function drawSkeleton(landmarks, width, height, color, labelText) {
  const pts = landmarks.map((lm) => [lm.x * width, lm.y * height]);

  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  for (const [a, b] of HAND_CONNECTIONS) {
    ctx.beginPath();
    ctx.moveTo(pts[a][0], pts[a][1]);
    ctx.lineTo(pts[b][0], pts[b][1]);
    ctx.stroke();
  }

  for (const [x, y] of pts) {
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 2, 0, Math.PI * 2);
    ctx.fill();
  }

  if (labelText) {
    const minX = Math.max(8, Math.min(...pts.map((p) => p[0])) - 10);
    const minY = Math.max(24, Math.min(...pts.map((p) => p[1])) - 12);
    ctx.font = "bold 18px Inter, system-ui, sans-serif";
    ctx.fillStyle = color;
    ctx.fillText(labelText, minX, minY);
  }
}

async function processFrame() {
  if (!state.running) return;

  const video = els.video;
  if (video.readyState >= 2 && video.currentTime !== state.lastVideoTime) {
    state.lastVideoTime = video.currentTime;
    const now = performance.now();
    if (state.lastFrameAt > 0) {
      const instFps = 1000 / Math.max(1, now - state.lastFrameAt);
      state.fps = state.fps === 0 ? instFps : state.fps * 0.9 + instFps * 0.1;
      els.fpsLabel.textContent = `FPS: ${state.fps.toFixed(1)}`;
    }
    state.lastFrameAt = now;
    state.frameCount += 1;

    const w = video.videoWidth || 640;
    const h = video.videoHeight || 480;
    if (els.canvas.width !== w || els.canvas.height !== h) {
      els.canvas.width = w;
      els.canvas.height = h;
    }

    ctx.drawImage(video, 0, 0, w, h);

    // 1. Facial Emotion Detection via MediaPipe FaceLandmarker Blendshapes
    if (els.emotionToggle.checked && state.faceLandmarker) {
      if (state.frameCount % 2 === 1 || !state.cachedEmotion) {
        const faceRes = state.faceLandmarker.detectForVideo(video, now);
        if (
          faceRes.faceLandmarks &&
          faceRes.faceLandmarks.length > 0 &&
          faceRes.faceBlendshapes &&
          faceRes.faceBlendshapes.length > 0
        ) {
          const lms = faceRes.faceLandmarks[0];
          let minX = w;
          let minY = h;
          let maxX = 0;
          let maxY = 0;
          for (let i = 0; i < lms.length; i += 1) {
            const px = lms[i].x * w;
            const py = lms[i].y * h;
            if (px < minX) minX = px;
            if (py < minY) minY = py;
            if (px > maxX) maxX = px;
            if (py > maxY) maxY = py;
          }
          const scoreMap = {};
          for (const cat of faceRes.faceBlendshapes[0].categories) {
            scoreMap[cat.categoryName] = cat.score;
          }
          const top3 = scoreEmotionsFromBlendshapes(scoreMap, 3);
          state.cachedEmotion = {
            box: {
              originX: Math.max(0, minX),
              originY: Math.max(0, minY),
              width: Math.max(1, maxX - minX),
              height: Math.max(1, maxY - minY),
            },
            top3,
            label: top3[0].label,
            prob: top3[0].prob,
          };
        } else {
          state.cachedEmotion = null;
        }
      }

      if (state.cachedEmotion) {
        const bx = state.cachedEmotion.box;
        ctx.strokeStyle = "#22c55e";
        ctx.lineWidth = 2.5;
        ctx.strokeRect(bx.originX, bx.originY, bx.width, bx.height);

        const text = `${state.cachedEmotion.label} (${(state.cachedEmotion.prob * 100).toFixed(1)}%)`;
        ctx.font = "bold 18px Inter, system-ui, sans-serif";
        ctx.fillStyle = "#22c55e";
        ctx.fillText(text, Math.max(8, bx.originX), Math.max(22, bx.originY - 8));
        els.emotionValue.textContent = state.cachedEmotion.label;
        els.emotionConf.textContent = `${(state.cachedEmotion.prob * 100).toFixed(1)}%`;
        renderCandidates(els.emotionCandidates, state.cachedEmotion.top3, true);
      } else {
        els.emotionValue.textContent = "—";
        els.emotionConf.textContent = "No face";
        els.emotionCandidates.innerHTML = "";
      }
    } else {
      els.emotionValue.textContent = "OFF";
      els.emotionConf.textContent = "Disabled";
      els.emotionCandidates.innerHTML = "";
    }

    // 2. MediaPipe Hand Landmarks + Sign Language / Gesture Recognition
    const isGestureMode = state.mode === "gestures";
    const isHandActive = state.mode !== "off";
    const bundle = state.models.isl;
    const allGestures = getActiveGestures();
    const modeReady = isGestureMode ? allGestures.length > 0 : Boolean(bundle);

    if (isHandActive && state.handLandmarker && modeReady) {
      const handRes = state.handLandmarker.detectForVideo(video, now);
      const rawHands = handRes.landmarks || [];
      const rawHandedness = handRes.handedness || [];

      const validHands = [];
      for (let i = 0; i < rawHands.length; i += 1) {
        const lms = rawHands[i];
        const palmLen = Math.hypot(lms[9].x - lms[0].x, lms[9].y - lms[0].y);
        let span = 0;
        for (let p = 0; p < lms.length; p += 1) {
          const d = Math.hypot(lms[p].x - lms[0].x, lms[p].y - lms[0].y);
          if (d > span) span = d;
        }
        if (palmLen < 0.04 || span < 0.08) continue;

        const hName = rawHandedness[i]?.[0]?.categoryName || "Right";
        const vec78 = extractSingleHand78(lms, w, h, hName, false, true);
        const vec78Flipped = extractSingleHand78(lms, w, h, "Left", true, true);
        validHands.push({ wristX: lms[0].x, lms, hName, vec78, vec78Flipped });
      }

      if (validHands.length === 0) {
        els.handInfo.textContent = "Hands: 0";
        els.signValue.textContent = "—";
        els.signConf.textContent = "No hand";
        els.signCandidates.innerHTML = "";
        state.spell.update(null, 0);
      } else {
        validHands.sort((a, b) => a.wristX - b.wristX);
        let top3 = [];
        if (isGestureMode) {
          top3 = matchGestures(validHands, allGestures, w, h);
          state.spell.confThreshold = 0.68;
        } else {
          // ISL 2-Hand Combined 156-D: sort left-to-right in unflipped video space
          const feat156 = new Float32Array(156);
          feat156.set(validHands[0].vec78, 0);
          if (validHands.length > 1) {
            feat156.set(validHands[1].vec78, 78);
          }
          const probs = forwardMLP(bundle, feat156);
          top3 = topKFromProbs(probs, bundle.classes, 3);
          state.spell.confThreshold = 0.55;
        }

        const minConf = state.spell.confThreshold;
        const best = top3[0] || { label: "—", prob: 0 };
        const isKnown = Boolean(best.label && best.label !== "—" && best.prob >= minConf);
        const knownCandidates = top3.filter((item) => item.prob >= minConf);
        const handColors = ["#2563eb", "#d97706"];
        validHands.forEach((hand, idx) => {
          const lbl =
            idx === 0 && isKnown ? `${best.label} (${(best.prob * 100).toFixed(1)}%)` : null;
          drawSkeleton(hand.lms, w, h, handColors[idx % 2], lbl);
        });

        els.handInfo.textContent = `Hands: ${validHands.length}`;
        els.signValue.textContent = isKnown ? best.label : "—";
        els.signConf.textContent = isKnown ? `${(best.prob * 100).toFixed(1)}%` : "Unknown";
        renderCandidates(els.signCandidates, knownCandidates, false);
        state.spell.update(isKnown ? best.label : null, isKnown ? best.prob : 0);
        updateSpelledUI();
      }
    } else if (isHandActive && state.handLandmarker && isGestureMode && allGestures.length === 0) {
      els.handInfo.textContent = "Hands: 0 active";
      els.signValue.textContent = "—";
      els.signConf.textContent =
        state.gestureScope === "private" ? "No custom gestures" : "No gestures loaded";
      els.signCandidates.innerHTML = "";
    } else {
      els.handInfo.textContent = "Hands: OFF";
      els.signValue.textContent = "OFF";
      els.signConf.textContent = "Disabled";
      els.signCandidates.innerHTML = "";
    }
  }

  state.rafId = requestAnimationFrame(processFrame);
}

async function startCamera() {
  if (state.running) return;
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    });
    els.video.srcObject = state.stream;
    await els.video.play();
    state.running = true;
    state.lastVideoTime = -1;
    state.lastFrameAt = 0;
    els.cameraPlaceholder?.classList.add("hidden");
    els.toggleCamBtn.textContent = "Stop Camera";
    els.toggleCamBtn.className = "btn btn-danger";
    setStatus("Live", "ready");
    state.rafId = requestAnimationFrame(processFrame);
  } catch (err) {
    setStatus(`Camera error: ${err.message}`, "error");
  }
}

function stopCamera() {
  state.running = false;
  if (state.rafId) cancelAnimationFrame(state.rafId);
  if (state.stream) {
    for (const track of state.stream.getTracks()) track.stop();
    state.stream = null;
  }
  els.video.srcObject = null;
  ctx.clearRect(0, 0, els.canvas.width, els.canvas.height);
  els.cameraPlaceholder?.classList.remove("hidden");
  els.toggleCamBtn.textContent = "Start Camera";
  els.toggleCamBtn.className = "btn btn-primary";
  els.handInfo.textContent = "Hands: 0";
  els.fpsLabel.textContent = "FPS: 0.0";
  setStatus("Ready", "ready");
}

async function createLandmarkerWithFallback(factory, vision, options) {
  try {
    return await factory.createFromOptions(vision, options);
  } catch (gpuErr) {
    console.warn("GPU delegate failed, falling back to CPU:", gpuErr);
    return factory.createFromOptions(vision, {
      ...options,
      baseOptions: { ...options.baseOptions, delegate: "CPU" },
    });
  }
}

async function init() {
  try {
    setStatus("Loading...");
    const vision = await FilesetResolver.forVisionTasks(
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm"
    );

    const [handLandmarker, faceLandmarker, islRaw, gesturesRaw, cloudRes, sessionRes] = await Promise.all([
      createLandmarkerWithFallback(HandLandmarker, vision, {
        baseOptions: {
          modelAssetPath:
            "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        numHands: 2,
        minHandDetectionConfidence: 0.45,
        minHandPresenceConfidence: 0.45,
        minTrackingConfidence: 0.45,
      }),
      createLandmarkerWithFallback(FaceLandmarker, vision, {
        baseOptions: {
          modelAssetPath:
            "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        outputFaceBlendshapes: true,
        numFaces: 1,
        minFaceDetectionConfidence: 0.5,
        minFacePresenceConfidence: 0.5,
      }),
      fetch("./models/isl_landmarks_weights.json?v=5").then((r) => {
        if (!r.ok) throw new Error(`Model HTTP ${r.status}`);
        return r.json();
      }),
      fetch("./models/gestures.json?v=5")
        .then((r) => (r.ok ? r.json() : { gestures: [] }))
        .catch(() => ({ gestures: [] })),
      fetchCloudGestures().catch(() => ({ gestures: [] })),
      getSession().catch(() => null),
    ]);

    state.handLandmarker = handLandmarker;
    state.faceLandmarker = faceLandmarker;
    state.models.isl = prepareWeightBundle(islRaw);
    state.builtinGestures = Array.isArray(gesturesRaw.gestures) ? gesturesRaw.gestures : [];
    state.cloudGestures = Array.isArray(cloudRes?.gestures) ? cloudRes.gestures : [];
    state.isSignedIn = Boolean(sessionRes?.user);
    mergeCustomGestures();

    setDetectionMode(state.mode);

    els.toggleCamBtn.disabled = false;
    setStatus("Ready", "ready");
  } catch (err) {
    console.error(err);
    setStatus(`Load failed: ${err.message}`, "error");
  }
}

function toggleDropdown(open) {
  if (!els.modeDropdownMenu || !els.modeDropdownTrigger) return;
  const shouldOpen = typeof open === "boolean" ? open : els.modeDropdownMenu.hidden;
  els.modeDropdownMenu.hidden = !shouldOpen;
  els.modeDropdownTrigger.setAttribute("aria-expanded", String(shouldOpen));
  els.modeDropdown?.classList.toggle("open", shouldOpen);
}

function setDetectionMode(nextMode) {
  state.mode = nextMode;
  let selectedBtn = null;
  els.modeDropdownMenu?.querySelectorAll(".dropdown-option").forEach((opt) => {
    const active = opt.dataset.mode === nextMode;
    opt.classList.toggle("active", active);
    opt.setAttribute("aria-selected", String(active));
    if (active) selectedBtn = opt;
  });
  if (selectedBtn) {
    if (els.modeTriggerLabel) {
      els.modeTriggerLabel.textContent = selectedBtn.dataset.label || selectedBtn.textContent.trim();
    }
    const svg = selectedBtn.querySelector(".option-icon svg");
    if (svg && els.modeTriggerIcon) {
      els.modeTriggerIcon.innerHTML = "";
      els.modeTriggerIcon.appendChild(svg.cloneNode(true));
    }
  }
  if (els.signHeader) {
    els.signHeader.textContent = nextMode === "gestures" ? "Gestures" : "Sign Language";
  }
  state.spell.candidate = null;
  state.spell.candidateCount = 0;
  els.signValue.textContent = nextMode === "off" ? "OFF" : "—";
  els.signConf.textContent = nextMode === "off" ? "Disabled" : "—";
  els.signCandidates.innerHTML = "";
}

els.modeDropdownTrigger?.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleDropdown();
});

els.modeDropdownMenu?.addEventListener("click", (e) => {
  const opt = e.target.closest(".dropdown-option");
  if (!opt || !opt.dataset.mode) return;
  setDetectionMode(opt.dataset.mode);
  toggleDropdown(false);
});

document.addEventListener("click", (e) => {
  if (els.modeDropdown && !els.modeDropdown.contains(e.target)) {
    toggleDropdown(false);
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && els.modeDropdown?.classList.contains("open")) {
    toggleDropdown(false);
    els.modeDropdownTrigger?.focus();
  }
});

function getActiveGestures() {
  const scope = state.isSignedIn ? state.gestureScope || "both" : "public";
  const includePublic = scope === "public" || scope === "both";
  const includePrivate = scope === "private" || scope === "both";
  const active = includePublic ? [...state.builtinGestures] : [];
  for (const g of state.customGestures) {
    if (g.cloud && g.visibility === "public") {
      if (includePublic && g.status === "approved") active.push(g);
    } else if (includePrivate) {
      active.push(g);
    }
  }
  return active;
}

function mergeCustomGestures() {
  const local = loadCustomGestures();
  const seen = new Set();
  const merged = [];
  for (const g of [...state.cloudGestures, ...local]) {
    if (!g || !g.name || g.status === "rejected") continue;
    const key = g.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(g);
  }
  state.customGestures = merged;
}

async function refreshCloudGesturesInDetector() {
  const [session, data] = await Promise.all([
    getSession().catch(() => null),
    fetchCloudGestures().catch(() => ({ gestures: [] })),
  ]);
  state.isSignedIn = Boolean(session?.user);
  if (Array.isArray(data.gestures)) {
    state.cloudGestures = data.gestures;
  }
  mergeCustomGestures();
}

window.addEventListener("storage", (e) => {
  if (e.key === CUSTOM_GESTURES_KEY) {
    mergeCustomGestures();
  } else if (e.key === GESTURE_SCOPE_KEY) {
    state.gestureScope = loadGestureScope();
  }
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    state.gestureScope = loadGestureScope();
    refreshCloudGesturesInDetector();
  }
});

window.addEventListener("signbridge:authchange", (e) => {
  state.isSignedIn = Boolean(e.detail?.user);
  refreshCloudGesturesInDetector();
});

els.toggleCamBtn.addEventListener("click", () => {
  if (state.running) stopCamera();
  else startCamera();
});

els.copyBtn?.addEventListener("click", async () => {
  const txt = state.spell.text.trim();
  if (!txt || !navigator.clipboard) return;
  try {
    await navigator.clipboard.writeText(txt);
    const prev = els.copyBtn.textContent;
    els.copyBtn.textContent = "Copied";
    setTimeout(() => {
      els.copyBtn.textContent = prev;
    }, 1200);
  } catch {
    // ignore clipboard permission errors
  }
});

els.spaceBtn.addEventListener("click", () => {
  state.spell.addSpace();
  updateSpelledUI();
});

els.backBtn.addEventListener("click", () => {
  state.spell.backspace();
  updateSpelledUI();
});

els.clearBtn.addEventListener("click", () => {
  state.spell.clear();
  updateSpelledUI();
});

els.speakBtn.addEventListener("click", () => {
  const txt = state.spell.text.trim();
  if (txt && "speechSynthesis" in window) {
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(txt));
  }
});

init();
