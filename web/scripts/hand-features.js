export const CUSTOM_GESTURES_KEY = "signbridge_custom_gestures_v1";

/** Returns normalized interior angle (degrees / 180) at vertex b for 3D points a-b-c. */
export function calcAngle3D(a, b, c) {
  const bax = a[0] - b[0];
  const bay = a[1] - b[1];
  const baz = a[2] - b[2];
  const bcx = c[0] - b[0];
  const bcy = c[1] - b[1];
  const bcz = c[2] - b[2];
  const dot = bax * bcx + bay * bcy + baz * bcz;
  const normA = Math.hypot(bax, bay, baz);
  const normC = Math.hypot(bcx, bcy, bcz);
  const cosVal = Math.max(-1, Math.min(1, dot / (normA * normC + 1e-6)));
  return (Math.acos(cosVal) * 180) / Math.PI / 180.0;
}

/** Extracts 78-D pose-invariant landmark + angle descriptor for one hand. */
export function extractSingleHand78(
  landmarks,
  width,
  height,
  handedness,
  applyMirror,
  isIslMode
) {
  const pts = landmarks.map((lm) => [lm.x * width, lm.y * height, lm.z * width]);

  if (applyMirror && handedness === "Left") {
    const wristX = pts[0][0];
    for (let i = 0; i < pts.length; i += 1) {
      pts[i][0] = wristX - (pts[i][0] - wristX);
    }
  }

  const wx = pts[0][0];
  const wy = pts[0][1];
  const wz = pts[0][2];
  const centered = pts.map(([x, y, z]) => [x - wx, y - wy, z - wz]);

  let scale = Math.hypot(centered[9][0], centered[9][1]);
  if (scale < 1e-4) scale = 1.0;
  const scaled = centered.map(([x, y, z]) => [x / scale, y / scale, z / scale]);

  const angle = Math.atan2(scaled[9][0], -scaled[9][1]);
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);

  const out = new Float32Array(78);
  for (let i = 0; i < 21; i += 1) {
    const sx = scaled[i][0];
    const sy = scaled[i][1];
    if (isIslMode) {
      out[i * 3 + 0] = sx * cosA + sy * sinA;
      out[i * 3 + 1] = -sx * sinA + sy * cosA;
    } else {
      out[i * 3 + 0] = sx * cosA - sy * sinA;
      out[i * 3 + 1] = sx * sinA + sy * cosA;
    }
    out[i * 3 + 2] = scaled[i][2];
  }

  const triples = [
    [0, 1, 2], [1, 2, 3], [2, 3, 4],
    [0, 5, 6], [5, 6, 7], [6, 7, 8],
    [0, 9, 10], [9, 10, 11], [10, 11, 12],
    [0, 13, 14], [13, 14, 15], [14, 15, 16],
    [0, 17, 18], [17, 18, 19], [18, 19, 20],
  ];
  for (let t = 0; t < triples.length; t += 1) {
    const [a, b, c] = triples[t];
    out[63 + t] = calcAngle3D(pts[a], pts[b], pts[c]);
  }
  return out;
}

/** Loads saved custom reference gestures from localStorage. */
export function loadCustomGestures() {
  try {
    const raw = localStorage.getItem(CUSTOM_GESTURES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((g) => g && g.name && (g.vec78 || g.vec156))
      : [];
  } catch {
    return [];
  }
}

/** Saves custom reference gestures list into localStorage. */
export function saveCustomGestures(list) {
  localStorage.setItem(CUSTOM_GESTURES_KEY, JSON.stringify(list));
}

export const GESTURE_SCOPE_KEY = "signbridge_gesture_scope_v1";

/** Loads the active gesture source mode ('private' | 'public' | 'both'). */
export function loadGestureScope() {
  try {
    const val = localStorage.getItem(GESTURE_SCOPE_KEY);
    if (val === "private" || val === "public" || val === "both") return val;
  } catch {
    // ignore storage errors
  }
  return "both";
}

/** Saves the active gesture source mode ('private' | 'public' | 'both'). */
export function saveGestureScope(scope) {
  const next = scope === "private" || scope === "public" ? scope : "both";
  try {
    localStorage.setItem(GESTURE_SCOPE_KEY, next);
  } catch {
    // ignore storage errors
  }
  return next;
}

/** Converts MediaPipe HandLandmarker detection output into a storable template object. */
export function buildGestureTemplate(name, handResult, width, height, imageUrl) {
  const hands = handResult?.landmarks || [];
  const handedness = handResult?.handedness || [];
  if (hands.length === 0) return null;

  if (hands.length === 1) {
    const hName = handedness[0]?.[0]?.categoryName || "Right";
    const vec78 = extractSingleHand78(hands[0], width, height, hName, true, true);
    return {
      name,
      image: imageUrl,
      handsCount: 1,
      vec78: Array.from(vec78, (v) => Number(v.toFixed(5))),
      custom: true,
    };
  }

  const paired = hands
    .slice(0, 2)
    .map((lms) => ({ lms, wristX: lms[0].x }))
    .sort((a, b) => a.wristX - b.wristX);

  const vec0 = extractSingleHand78(paired[0].lms, width, height, "Right", false, true);
  const vec1 = extractSingleHand78(paired[1].lms, width, height, "Right", false, true);
  const l0 = paired[0].lms;
  const l1 = paired[1].lms;
  const s0 = Math.hypot((l0[9].x - l0[0].x) * width, (l0[9].y - l0[0].y) * height);
  const s1 = Math.hypot((l1[9].x - l1[0].x) * width, (l1[9].y - l1[0].y) * height);
  const avgScale = Math.max(1e-4, 0.5 * (s0 + s1));
  const wristDistNorm =
    Math.hypot((l1[0].x - l0[0].x) * width, (l1[0].y - l0[0].y) * height) / avgScale;

  return {
    name,
    image: imageUrl,
    handsCount: 2,
    vec156: [...vec0, ...vec1].map((v) => Number(v.toFixed(5))),
    wristDistNorm: Number(wristDistNorm.toFixed(4)),
    custom: true,
  };
}
