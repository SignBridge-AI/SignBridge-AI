from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import json
from pathlib import Path
import threading
import time
from typing import Any

import cv2
import mediapipe as mp
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torchvision import models as tv_models


PROJECT_ROOT = Path(__file__).resolve().parent.parent
MODELS_DIR = PROJECT_ROOT / "models"
COMPLETE_CHECKPOINT_PATH = MODELS_DIR / "SignBridgeAI_Complete.pth"
EMOTION_FALLBACK_PATH = MODELS_DIR / "emotion_final.pth"
MEDIAPIPE_ASL_WEIGHTS_PATH = (
    MODELS_DIR / "mediapipe_asl" / "signlens" / "asl_landmarks_weights.json"
)
MEDIAPIPE_ISL_WEIGHTS_PATH = (
    MODELS_DIR / "mediapipe_asl" / "signlens" / "isl_landmarks_weights.json"
)
FACE_LANDMARKER_PATH = MODELS_DIR / "face_landmarker.task"

VIDEO_EXTENSIONS = {".mp4", ".mov", ".avi", ".mkv", ".webm"}
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}


class EmotionCNN(nn.Module):
    """Legacy CNN architecture used by emotion_final.pth."""

    def __init__(self, version: int, num_classes: int) -> None:
        super().__init__()
        if version == 1:
            self.features = nn.Sequential(
                nn.Conv2d(1, 16, 3, padding=1),
                nn.ReLU(),
                nn.MaxPool2d(2),
                nn.Conv2d(16, 32, 3, padding=1),
                nn.ReLU(),
                nn.MaxPool2d(2),
                nn.Conv2d(32, 64, 3, padding=1),
                nn.ReLU(),
                nn.MaxPool2d(2),
                nn.AdaptiveAvgPool2d((3, 3)),
            )
            self.classifier = nn.Sequential(
                nn.Flatten(),
                nn.Linear(64 * 3 * 3, 128),
                nn.ReLU(),
                nn.Linear(128, num_classes),
            )
        else:
            self.features = nn.Sequential(
                nn.Conv2d(1, 32, 3, padding=1),
                nn.BatchNorm2d(32),
                nn.ReLU(),
                nn.MaxPool2d(2),
                nn.Conv2d(32, 64, 3, padding=1),
                nn.BatchNorm2d(64),
                nn.ReLU(),
                nn.MaxPool2d(2),
                nn.Conv2d(64, 96, 3, padding=1),
                nn.BatchNorm2d(96),
                nn.ReLU(),
                nn.MaxPool2d(2),
                nn.Conv2d(96, 128, 3, padding=1),
                nn.BatchNorm2d(128),
                nn.ReLU(),
                nn.AdaptiveAvgPool2d((2, 2)),
            )
            self.classifier = nn.Sequential(
                nn.Flatten(),
                nn.Linear(128 * 2 * 2, 128),
                nn.ReLU(),
                nn.Dropout(0.40 if version == 3 else 0.25),
                nn.Linear(128, num_classes),
            )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.classifier(self.features(x))


class ResNet18Emotion(nn.Module):
    """Grayscale 48x48 ResNet-18 emotion classifier from SignBridgeAI_Complete.pth."""

    def __init__(self, num_classes: int = 7) -> None:
        super().__init__()
        backbone = tv_models.resnet18(weights=None)
        backbone.conv1 = nn.Conv2d(1, 64, kernel_size=7, stride=2, padding=3, bias=False)
        backbone.fc = nn.Sequential(
            nn.Dropout(0.4),
            nn.Linear(512, 256),
            nn.ReLU(),
            nn.Dropout(0.3),
            nn.Linear(256, num_classes),
        )
        self.backbone = backbone

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.backbone(x)


def _compute_same_pad(dim_size: int, kernel_size: int, stride: int) -> tuple[int, int]:
    if dim_size % stride == 0:
        pad = max(kernel_size - stride, 0)
    else:
        pad = max(kernel_size - (dim_size % stride), 0)
    pad_front = pad // 2
    pad_back = pad - pad_front
    return pad_front, pad_back


def _pad_same_3d(
    x: torch.Tensor, kernel_size: tuple[int, int, int], stride: tuple[int, int, int]
) -> torch.Tensor:
    _, _, t, h, w = x.shape
    pt0, pt1 = _compute_same_pad(t, kernel_size[0], stride[0])
    ph0, ph1 = _compute_same_pad(h, kernel_size[1], stride[1])
    pw0, pw1 = _compute_same_pad(w, kernel_size[2], stride[2])
    return F.pad(x, (pw0, pw1, ph0, ph1, pt0, pt1))


class MaxPool3dSamePadding(nn.MaxPool3d):
    def forward(self, input: torch.Tensor) -> torch.Tensor:  # noqa: A002
        k = self.kernel_size if isinstance(self.kernel_size, tuple) else (self.kernel_size,) * 3
        s = self.stride if isinstance(self.stride, tuple) else (self.stride,) * 3
        padded = _pad_same_3d(input, (k[0], k[1], k[2]), (s[0], s[1], s[2]))
        return super().forward(padded)


class Unit3D(nn.Module):
    def __init__(
        self,
        in_channels: int,
        output_channels: int,
        kernel_shape: tuple[int, int, int] = (1, 1, 1),
        stride: tuple[int, int, int] = (1, 1, 1),
        activation_fn: Any = F.relu,
        use_batch_norm: bool = True,
        use_bias: bool = False,
    ) -> None:
        super().__init__()
        self._kernel_shape = kernel_shape
        self._stride = stride
        self._activation_fn = activation_fn
        self._use_batch_norm = use_batch_norm

        self.conv3d = nn.Conv3d(
            in_channels=in_channels,
            out_channels=output_channels,
            kernel_size=kernel_shape,
            stride=stride,
            padding=0,
            bias=use_bias,
        )
        if self._use_batch_norm:
            self.bn = nn.BatchNorm3d(output_channels, eps=0.001, momentum=0.01)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = _pad_same_3d(x, self._kernel_shape, self._stride)
        x = self.conv3d(x)
        if self._use_batch_norm:
            x = self.bn(x)
        if self._activation_fn is not None:
            x = self._activation_fn(x)
        return x


class InceptionModule(nn.Module):
    def __init__(self, in_channels: int, out_channels: list[int]) -> None:
        super().__init__()
        self.b0 = Unit3D(in_channels, out_channels[0], kernel_shape=(1, 1, 1))
        self.b1a = Unit3D(in_channels, out_channels[1], kernel_shape=(1, 1, 1))
        self.b1b = Unit3D(out_channels[1], out_channels[2], kernel_shape=(3, 3, 3))
        self.b2a = Unit3D(in_channels, out_channels[3], kernel_shape=(1, 1, 1))
        self.b2b = Unit3D(out_channels[3], out_channels[4], kernel_shape=(3, 3, 3))
        self.b3a = MaxPool3dSamePadding(kernel_size=(3, 3, 3), stride=(1, 1, 1), padding=0)
        self.b3b = Unit3D(in_channels, out_channels[5], kernel_shape=(1, 1, 1))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        b0 = self.b0(x)
        b1 = self.b1b(self.b1a(x))
        b2 = self.b2b(self.b2a(x))
        b3 = self.b3b(self.b3a(x))
        return torch.cat([b0, b1, b2, b3], dim=1)


class InceptionI3d(nn.Module):
    """Inflated 3D ConvNet matching the WLASL2000 checkpoint."""

    def __init__(self, num_classes: int = 2000, in_channels: int = 3, dropout_keep_prob: float = 0.5) -> None:
        super().__init__()
        self.Conv3d_1a_7x7 = Unit3D(in_channels, 64, kernel_shape=(7, 7, 7), stride=(2, 2, 2))
        self.MaxPool3d_2a_3x3 = MaxPool3dSamePadding(kernel_size=(1, 3, 3), stride=(1, 2, 2), padding=0)
        self.Conv3d_2b_1x1 = Unit3D(64, 64, kernel_shape=(1, 1, 1))
        self.Conv3d_2c_3x3 = Unit3D(64, 192, kernel_shape=(3, 3, 3))
        self.MaxPool3d_3a_3x3 = MaxPool3dSamePadding(kernel_size=(1, 3, 3), stride=(1, 2, 2), padding=0)

        self.Mixed_3b = InceptionModule(192, [64, 96, 128, 16, 32, 32])
        self.Mixed_3c = InceptionModule(256, [128, 128, 192, 32, 96, 64])
        self.MaxPool3d_4a_3x3 = MaxPool3dSamePadding(kernel_size=(3, 3, 3), stride=(2, 2, 2), padding=0)

        self.Mixed_4b = InceptionModule(480, [192, 96, 208, 16, 48, 64])
        self.Mixed_4c = InceptionModule(512, [160, 112, 224, 24, 64, 64])
        self.Mixed_4d = InceptionModule(512, [128, 128, 256, 24, 64, 64])
        self.Mixed_4e = InceptionModule(512, [112, 144, 288, 32, 64, 64])
        self.Mixed_4f = InceptionModule(528, [256, 160, 320, 32, 128, 128])
        self.MaxPool3d_5a_2x2 = MaxPool3dSamePadding(kernel_size=(2, 2, 2), stride=(2, 2, 2), padding=0)

        self.Mixed_5b = InceptionModule(832, [256, 160, 320, 32, 128, 128])
        self.Mixed_5c = InceptionModule(832, [384, 192, 384, 48, 128, 128])

        self.avg_pool = nn.AvgPool3d(kernel_size=(2, 7, 7), stride=(1, 1, 1))
        self.dropout = nn.Dropout(dropout_keep_prob)
        self.logits = Unit3D(
            1024,
            num_classes,
            kernel_shape=(1, 1, 1),
            activation_fn=None,
            use_batch_norm=False,
            use_bias=True,
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        t = x.shape[2]
        x = self.Conv3d_1a_7x7(x)
        x = self.MaxPool3d_2a_3x3(x)
        x = self.Conv3d_2b_1x1(x)
        x = self.Conv3d_2c_3x3(x)
        x = self.MaxPool3d_3a_3x3(x)
        x = self.Mixed_3b(x)
        x = self.Mixed_3c(x)
        x = self.MaxPool3d_4a_3x3(x)
        x = self.Mixed_4b(x)
        x = self.Mixed_4c(x)
        x = self.Mixed_4d(x)
        x = self.Mixed_4e(x)
        x = self.Mixed_4f(x)
        x = self.MaxPool3d_5a_2x2(x)
        x = self.Mixed_5b(x)
        x = self.Mixed_5c(x)
        x = self.avg_pool(x)
        x = self.dropout(x)
        x = self.logits(x)
        x = x.squeeze(3).squeeze(3)
        return F.interpolate(x, size=t, mode="linear", align_corners=False)


def resize_short_side(image: np.ndarray, short_side: int = 256) -> np.ndarray:
    height, width = image.shape[:2]
    if min(height, width) == 0:
        return image
    if height < width:
        new_h = short_side
        new_w = max(short_side, int(round(width * short_side / height)))
    else:
        new_w = short_side
        new_h = max(short_side, int(round(height * short_side / width)))
    if (new_h, new_w) == (height, width):
        return image
    return cv2.resize(image, (new_w, new_h), interpolation=cv2.INTER_LINEAR)


def center_crop_frames(frames: np.ndarray, size: int = 224) -> np.ndarray:
    _, height, width, _ = frames.shape
    top = max(0, (height - size) // 2)
    left = max(0, (width - size) // 2)
    return frames[:, top : top + size, left : left + size, :]


def frames_to_tensor(frames: np.ndarray) -> torch.Tensor:
    # I3D expects float32 in [-1, 1] with shape (C, T, H, W)
    tensor = torch.from_numpy(frames.astype(np.float32) / 255.0)
    tensor = tensor * 2.0 - 1.0
    return tensor.permute(3, 0, 1, 2).contiguous()


def pad_frames(frames: np.ndarray, target_frames: int) -> np.ndarray:
    if len(frames) == 0:
        raise ValueError("Video contains no readable frames.")
    if len(frames) >= target_frames:
        return frames[:target_frames]
    pad_count = target_frames - len(frames)
    last = np.repeat(frames[-1:], pad_count, axis=0)
    return np.concatenate([frames, last], axis=0)


def get_frame_count(video_path: str | Path) -> int:
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return 0
    try:
        return int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    finally:
        cap.release()


def read_video_frames(
    video_path: str | Path,
    start: int = 0,
    num_frames: int = 64,
    resize_size: int = 256,
) -> np.ndarray:
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video: {video_path}")
    frames: list[np.ndarray] = []
    try:
        if start > 0:
            cap.set(cv2.CAP_PROP_POS_FRAMES, start)
        while len(frames) < num_frames:
            ret, bgr = cap.read()
            if not ret:
                break
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            frames.append(resize_short_side(rgb, resize_size))
    finally:
        cap.release()

    if not frames:
        raise ValueError(f"No frames could be read from {video_path}")
    return np.stack(frames, axis=0)


def _parse_wlasl_class_names(raw_class_names: Any) -> dict[int, str]:
    if isinstance(raw_class_names, dict):
        return {int(k): str(v) for k, v in raw_class_names.items()}
    if isinstance(raw_class_names, (list, tuple)):
        return {idx: str(name) for idx, name in enumerate(raw_class_names)}
    if isinstance(raw_class_names, str):
        labels: dict[int, str] = {}
        for line in raw_class_names.splitlines():
            line = line.strip()
            if not line:
                continue
            parts = line.split(None, 1)
            if len(parts) == 2 and parts[0].isdigit():
                labels[int(parts[0])] = parts[1].strip()
            else:
                labels[len(labels)] = line
        return labels
    raise ValueError(f"Unsupported class_names format: {type(raw_class_names)}")


def _load_complete_checkpoint(
    checkpoint_path: Path = COMPLETE_CHECKPOINT_PATH,
) -> dict[str, Any]:
    if not checkpoint_path.is_file():
        raise FileNotFoundError(f"Combined model checkpoint not found: {checkpoint_path}")
    return torch.load(checkpoint_path, map_location="cpu", weights_only=False)


def _build_face_detector() -> cv2.CascadeClassifier:
    detector_path = cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
    face_detector = cv2.CascadeClassifier(detector_path)
    if face_detector.empty():
        raise RuntimeError(f"Could not load face detector: {detector_path}")
    return face_detector


@dataclass(frozen=True)
class EmotionResult:
    label: str
    confidence: float
    face_box: tuple[int, int, int, int] | None
    top_k: list[tuple[str, float]]

    @property
    def display_text(self) -> str:
        if self.face_box is None:
            return "No face detected"
        return f"{self.label} ({self.confidence:.1%})"


class EmotionPredictor:
    """Facial expression predictor backed by ResNet18Emotion or EmotionCNN."""

    def __init__(
        self,
        checkpoint_path: Path = COMPLETE_CHECKPOINT_PATH,
        fallback_path: Path = EMOTION_FALLBACK_PATH,
        device: str | None = None,
    ) -> None:
        self.device = torch.device(
            device or ("cuda" if torch.cuda.is_available() else "cpu")
        )
        self.face_detector = _build_face_detector()

        if checkpoint_path.is_file():
            bundle = _load_complete_checkpoint(checkpoint_path)
            er = bundle["models"]["emotion_recognition"]
            self.class_names: list[str] = list(er["class_names"])
            self.input_size: tuple[int, int] = tuple(er.get("input_size", (48, 48)))
            self.architecture = er.get("architecture", "ResNet18Emotion")
            model = ResNet18Emotion(num_classes=len(self.class_names))
            model.load_state_dict(er["state_dict"], strict=True)
        elif fallback_path.is_file():
            ckpt = torch.load(fallback_path, map_location="cpu", weights_only=True)
            self.class_names = list(ckpt["class_names"])
            img_size = int(ckpt.get("img_size", 48))
            self.input_size = (img_size, img_size)
            self.architecture = f"EmotionCNN-v{ckpt['model_version']}"
            model = EmotionCNN(
                version=ckpt["model_version"],
                num_classes=len(self.class_names),
            )
            model.load_state_dict(ckpt["model_state_dict"], strict=True)
        else:
            raise FileNotFoundError(
                f"No emotion model found at {checkpoint_path} or {fallback_path}."
            )

        self.model = model.to(self.device)
        self.model.eval()

    def predict_frame(
        self,
        bgr_frame: np.ndarray,
        top_k: int = 3,
        detect_max_width: int = 320,
    ) -> EmotionResult:
        gray = cv2.cvtColor(bgr_frame, cv2.COLOR_BGR2GRAY)
        orig_h, orig_w = gray.shape[:2]
        scale = 1.0
        detect_gray = gray
        if orig_w > detect_max_width > 0:
            scale = detect_max_width / float(orig_w)
            detect_gray = cv2.resize(
                gray,
                (detect_max_width, max(1, int(round(orig_h * scale)))),
                interpolation=cv2.INTER_AREA,
            )

        min_face = max(18, int(round(30 * scale)))
        faces = self.face_detector.detectMultiScale(
            detect_gray,
            scaleFactor=1.1,
            minNeighbors=5,
            minSize=(min_face, min_face),
        )
        if len(faces) == 0:
            return EmotionResult(
                label="No face detected",
                confidence=0.0,
                face_box=None,
                top_k=[],
            )

        sx, sy, sw, sh = max(faces, key=lambda box: box[2] * box[3])
        x = max(0, int(round(sx / scale)))
        y = max(0, int(round(sy / scale)))
        width = min(orig_w - x, max(1, int(round(sw / scale))))
        height = min(orig_h - y, max(1, int(round(sh / scale))))
        face_crop = cv2.resize(gray[y : y + height, x : x + width], self.input_size)
        image = np.asarray(face_crop, dtype=np.float32) / 255.0
        tensor = torch.from_numpy(image).unsqueeze(0).unsqueeze(0).to(self.device)

        with torch.inference_mode():
            probabilities = torch.softmax(self.model(tensor), dim=1)[0]
            k = min(top_k, probabilities.numel())
            values, indices = probabilities.topk(k)

        ranked = [
            (self.class_names[int(idx)], float(prob))
            for prob, idx in zip(values.cpu(), indices.cpu())
        ]
        best_label, best_conf = ranked[0]
        return EmotionResult(
            label=best_label,
            confidence=best_conf,
            face_box=(x, y, width, height),
            top_k=ranked,
        )


EMOTION_LABELS = [
    "angry",
    "disgust",
    "fear",
    "happy",
    "neutral",
    "sad",
    "surprise",
]


def score_emotions_from_blendshapes(
    blendshapes: dict[str, float],
    top_k: int = 3,
) -> list[tuple[str, float]]:
    """Map MediaPipe 52 ARKit face blendshape coefficients into calibrated 7-class probabilities."""
    g = lambda name: float(blendshapes.get(name, 0.0))  # noqa: E731

    smile = 0.5 * (g("mouthSmileLeft") + g("mouthSmileRight"))
    cheek = 0.5 * (g("cheekSquintLeft") + g("cheekSquintRight"))
    jaw = g("jawOpen")
    eye_wide = 0.5 * (g("eyeWideLeft") + g("eyeWideRight"))
    brow_outer = 0.5 * (g("browOuterUpLeft") + g("browOuterUpRight"))
    brow_inner = g("browInnerUp")
    brow_down = 0.5 * (g("browDownLeft") + g("browDownRight"))
    mouth_press = 0.5 * (g("mouthPressLeft") + g("mouthPressRight"))
    eye_squint = 0.5 * (g("eyeSquintLeft") + g("eyeSquintRight"))
    nose_sneer = 0.5 * (g("noseSneerLeft") + g("noseSneerRight"))
    upper_up = 0.5 * (g("mouthUpperUpLeft") + g("mouthUpperUpRight"))
    frown = 0.5 * (g("mouthFrownLeft") + g("mouthFrownRight"))
    stretch = 0.5 * (g("mouthStretchLeft") + g("mouthStretchRight"))

    happy = max(0.0, 1.60 * smile + 0.50 * cheek)
    surprise = max(0.0, 1.15 * jaw + 1.10 * eye_wide + 0.70 * brow_outer - 0.50 * smile)
    angry = max(0.0, 1.65 * brow_down + 0.55 * mouth_press + 0.25 * eye_squint - 0.40 * smile)
    disgust = max(0.0, 1.75 * nose_sneer + 0.65 * upper_up + 0.35 * brow_down - 0.40 * smile)
    sad = max(0.0, 1.25 * frown + 0.90 * brow_inner - 0.50 * smile - 0.40 * jaw)
    fear = max(0.0, 1.10 * eye_wide + 0.95 * brow_inner + 0.85 * stretch - 0.50 * smile - 0.35 * jaw)

    max_expr = max(happy, surprise, angry, disgust, sad, fear)
    neutral = max(0.05, 0.52 - 0.85 * max_expr)

    raw = np.array(
        [angry, disgust, fear, happy, neutral, sad, surprise],
        dtype=np.float32,
    )
    scaled = raw * 4.0
    shifted = scaled - np.max(scaled)
    exp = np.exp(shifted)
    probs = exp / (np.sum(exp) + 1e-9)

    order = np.argsort(probs)[::-1][: min(top_k, len(EMOTION_LABELS))]
    return [(EMOTION_LABELS[int(i)], float(probs[int(i)])) for i in order]


class MediaPipeEmotionPredictor:
    """Real-time facial emotion predictor powered by MediaPipe FaceLandmarker blendshapes."""

    def __init__(
        self,
        model_path: Path = FACE_LANDMARKER_PATH,
        min_detection_confidence: float = 0.5,
    ) -> None:
        if not model_path.is_file():
            raise FileNotFoundError(
                f"FaceLandmarker task model not found: {model_path}"
            )
        from mediapipe.tasks import python as mp_python
        from mediapipe.tasks.python import vision as mp_vision

        self.class_names = list(EMOTION_LABELS)
        self.architecture = "MediaPipe FaceLandmarker Blendshapes"
        options = mp_vision.FaceLandmarkerOptions(
            base_options=mp_python.BaseOptions(model_asset_path=str(model_path)),
            running_mode=mp_vision.RunningMode.IMAGE,
            output_face_blendshapes=True,
            num_faces=1,
            min_face_detection_confidence=min_detection_confidence,
            min_face_presence_confidence=min_detection_confidence,
        )
        self._landmarker = mp_vision.FaceLandmarker.create_from_options(options)
        self._lock = threading.Lock()

    def predict_frame(self, bgr_frame: np.ndarray, top_k: int = 3) -> EmotionResult:
        h, w = bgr_frame.shape[:2]
        rgb = cv2.cvtColor(bgr_frame, cv2.COLOR_BGR2RGB)
        mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
        with self._lock:
            result = self._landmarker.detect(mp_image)

        if not result.face_landmarks or not result.face_blendshapes:
            return EmotionResult(
                label="No face detected",
                confidence=0.0,
                face_box=None,
                top_k=[],
            )

        lms = result.face_landmarks[0]
        xs = [lm.x * w for lm in lms]
        ys = [lm.y * h for lm in lms]
        x1 = max(0, int(min(xs)))
        y1 = max(0, int(min(ys)))
        x2 = min(w, int(max(xs)))
        y2 = min(h, int(max(ys)))

        scores = {
            cat.category_name: float(cat.score)
            for cat in result.face_blendshapes[0]
        }
        ranked = score_emotions_from_blendshapes(scores, top_k=top_k)
        best_label, best_conf = ranked[0]
        return EmotionResult(
            label=best_label,
            confidence=best_conf,
            face_box=(x1, y1, max(1, x2 - x1), max(1, y2 - y1)),
            top_k=ranked,
        )


class SignLanguagePredictor:
    """WLASL2000 I3D sign-language predictor loaded from SignBridgeAI_Complete.pth."""

    def __init__(
        self,
        checkpoint_path: Path = COMPLETE_CHECKPOINT_PATH,
        clip_frames: int = 64,
        image_size: int = 224,
        resize_size: int = 256,
        device: str | None = None,
    ) -> None:
        self.device = torch.device(
            device or ("cuda" if torch.cuda.is_available() else "cpu")
        )
        self.clip_frames = clip_frames
        self.image_size = image_size
        self.resize_size = resize_size

        bundle = _load_complete_checkpoint(checkpoint_path)
        sr = bundle["models"]["sign_recognition"]
        self.labels = _parse_wlasl_class_names(sr["class_names"])
        self.num_classes = len(self.labels)
        self.architecture = sr.get("architecture", "InceptionI3d")

        model = InceptionI3d(num_classes=self.num_classes)
        model.load_state_dict(sr["checkpoint"], strict=True)
        self.model = model.to(self.device)
        self.model.eval()

    def predict_clip(
        self,
        rgb_frames: np.ndarray,
        top_k: int = 5,
        target_frames: int | None = None,
    ) -> list[dict[str, Any]]:
        frames = pad_frames(rgb_frames, target_frames or self.clip_frames)
        frames = center_crop_frames(frames, self.image_size)
        inputs = frames_to_tensor(frames).unsqueeze(0).to(self.device)

        with torch.inference_mode():
            per_frame_logits = self.model(inputs)
            logits = per_frame_logits.max(dim=2).values
            probabilities = torch.softmax(logits, dim=1)[0]
            k = min(top_k, probabilities.numel())
            values, indices = probabilities.topk(k)

        return [
            {
                "rank": rank + 1,
                "class_id": int(idx),
                "gloss": self.labels.get(int(idx), str(int(idx))),
                "probability": float(prob),
            }
            for rank, (prob, idx) in enumerate(zip(values.cpu(), indices.cpu()))
        ]

    def predict_video(self, video_path: str | Path, top_k: int = 5) -> dict[str, Any]:
        path = Path(video_path)
        if not path.is_file():
            raise FileNotFoundError(f"Video not found: {path}")

        frame_count = get_frame_count(path)
        start_frame = max(0, (frame_count - self.clip_frames) // 2) if frame_count > 0 else 0
        frames = read_video_frames(
            path,
            start=start_frame,
            num_frames=self.clip_frames,
            resize_size=self.resize_size,
        )
        predictions = self.predict_clip(frames, top_k=top_k)
        return {
            "video_path": str(path),
            "frame_count": frame_count,
            "device": str(self.device),
            "num_classes": self.num_classes,
            "top_k": predictions,
            "predicted": predictions[0] if predictions else None,
        }


HAND_CONNECTIONS = (
    (0, 1), (1, 2), (2, 3), (3, 4),
    (0, 5), (5, 6), (6, 7), (7, 8),
    (0, 9), (9, 10), (10, 11), (11, 12),
    (0, 13), (13, 14), (14, 15), (15, 16),
    (0, 17), (17, 18), (18, 19), (19, 20),
    (5, 9), (9, 13), (13, 17),
)


def _calculate_angle_3d(a: np.ndarray, b: np.ndarray, c: np.ndarray) -> float:
    """Angle in [0, 1] at vertex b formed by points a-b-c."""
    ba = a - b
    bc = c - b
    denom = float(np.linalg.norm(ba) * np.linalg.norm(bc)) + 1e-6
    cosine = float(np.clip(np.dot(ba, bc) / denom, -1.0, 1.0))
    return float(np.degrees(np.arccos(cosine)) / 180.0)


@dataclass(frozen=True)
class HandPrediction:
    label: str
    confidence: float
    handedness: str
    top_k: list[dict[str, Any]]
    landmarks_norm: np.ndarray  # shape (21, 3) normalized to original frame

    @property
    def display_text(self) -> str:
        return f"{self.label} ({self.confidence:.1%})"


@dataclass(frozen=True)
class MediaPipeSignResult:
    label: str
    confidence: float
    handedness: str
    top_k: list[dict[str, Any]]
    landmarks_norm: np.ndarray | None  # shape (21, 3) normalized to original frame
    hands: tuple[HandPrediction, ...] = ()
    combined_dual_hand: bool = False

    @property
    def display_text(self) -> str:
        if self.landmarks_norm is None:
            return "No hand detected"
        return f"{self.label} ({self.confidence:.1%})"


class WordSpellBuffer:
    """Debounces frame-level ASL letter predictions into clean spelled text."""

    def __init__(
        self,
        conf_threshold: float = 0.55,
        stable_frames: int = 6,
        release_frames: int = 3,
    ) -> None:
        self.conf_threshold = conf_threshold
        self.stable_frames = stable_frames
        self.release_frames = release_frames
        self.text = ""
        self._candidate: str | None = None
        self._candidate_count = 0
        self._last_committed: str | None = None
        self._release_count = 0

    def clear(self) -> None:
        self.text = ""
        self._candidate = None
        self._candidate_count = 0
        self._last_committed = None
        self._release_count = 0

    def backspace(self) -> None:
        if self.text:
            self.text = self.text[:-1]

    def update(self, label: str | None, confidence: float) -> str:
        if label is None or confidence < self.conf_threshold:
            self._candidate = None
            self._candidate_count = 0
            self._release_count += 1
            if self._release_count >= self.release_frames:
                self._last_committed = None
            return self.text

        self._release_count = 0
        if label == self._candidate:
            self._candidate_count += 1
        else:
            self._candidate = label
            self._candidate_count = 1

        if (
            self._candidate_count >= self.stable_frames
            and label != self._last_committed
        ):
            if label == "space":
                if self.text and not self.text.endswith(" "):
                    self.text += " "
            elif label == "del":
                self.backspace()
            else:
                self.text += label
            self._last_committed = label
            if len(self.text) > 48:
                self.text = self.text[-48:]
        return self.text


class MediaPipeASLSignPredictor:
    """High-accuracy MediaPipe 21-landmark + SignLens MLP predictor (ISL 2-hand or ASL 1-hand)."""

    def __init__(
        self,
        weights_path: Path | None = None,
        mode: str = "isl",
        min_detection_confidence: float = 0.45,
        min_tracking_confidence: float = 0.45,
    ) -> None:
        self.mode = mode.lower()
        if weights_path is None:
            weights_path = (
                MEDIAPIPE_ISL_WEIGHTS_PATH
                if self.mode == "isl"
                else MEDIAPIPE_ASL_WEIGHTS_PATH
            )
        if not weights_path.is_file():
            raise FileNotFoundError(
                f"MediaPipe sign weights not found: {weights_path}"
            )
        with weights_path.open("r", encoding="utf-8") as f:
            bundle = json.load(f)

        self.class_names: list[str] = [str(c) for c in bundle["classes"]]
        self.labels: dict[int, str] = {
            idx: name for idx, name in enumerate(self.class_names)
        }
        self.num_classes = len(self.class_names)

        self.layers: list[tuple[np.ndarray, np.ndarray]] = []
        idx = 0
        while f"w{idx}" in bundle and f"b{idx}" in bundle:
            w = np.asarray(bundle[f"w{idx}"], dtype=np.float32)
            b = np.asarray(bundle[f"b{idx}"], dtype=np.float32)
            self.layers.append((w, b))
            idx += 1

        self.dual_hand = bool(self.layers and self.layers[0][0].shape[0] == 156)
        self.architecture = (
            "MediaPipe Hands (2-Hand Combined ISL)"
            if self.dual_hand
            else "MediaPipe Hands (ASL)"
        )

        mp_hands = mp.solutions.hands
        self._live_hands = mp_hands.Hands(
            static_image_mode=False,
            max_num_hands=2,
            min_detection_confidence=min_detection_confidence,
            min_tracking_confidence=min_tracking_confidence,
        )
        self._static_hands = mp_hands.Hands(
            static_image_mode=True,
            max_num_hands=2,
            min_detection_confidence=0.35,
        )
        self._mp_lock = threading.Lock()

    def _forward_mlp(self, features: np.ndarray) -> np.ndarray:
        x = features.astype(np.float32, copy=False)
        for layer_idx, (w, b) in enumerate(self.layers):
            x = x @ w + b
            if layer_idx < len(self.layers) - 1:
                x = np.maximum(0.0, x)
        shifted = x - np.max(x)
        exp = np.exp(shifted)
        return exp / (np.sum(exp) + 1e-9)

    def _extract_features(
        self,
        landmarks: Any,
        width: int,
        height: int,
        mp_handedness: str,
        apply_handedness_mirror: bool = True,
    ) -> np.ndarray:
        pts = np.array(
            [[lm.x * width, lm.y * height, lm.z * width] for lm in landmarks],
            dtype=np.float32,
        )
        # mp.solutions.hands labels hands assuming selfie-mirroring, so "Right" in
        # mp.solutions corresponds to Left-hand pixel geometry relative to the unmirrored
        # Right-hand ASL dataset and is mirrored only in single-hand ASL mode.
        if apply_handedness_mirror and mp_handedness == "Right":
            pts[:, 0] = pts[0, 0] - (pts[:, 0] - pts[0, 0])

        pts_centered = pts - pts[0]
        scale = float(np.linalg.norm(pts_centered[9, :2]))
        if scale < 1e-4:
            scale = 1.0
        pts_scaled = pts_centered / scale

        angle = float(np.arctan2(pts_scaled[9, 0], -pts_scaled[9, 1]))
        cos_a, sin_a = float(np.cos(angle)), float(np.sin(angle))
        if self.dual_hand:
            # ISL weights were trained with vertical-aligning [[cos, -sin], [sin, cos]].
            rot_matrix = np.array([[cos_a, -sin_a], [sin_a, cos_a]], dtype=np.float32)
        else:
            # ASL weights were trained with the legacy [[cos, sin], [-sin, cos]] transform.
            rot_matrix = np.array([[cos_a, sin_a], [-sin_a, cos_a]], dtype=np.float32)

        pts_aligned = pts_scaled.copy()
        pts_aligned[:, :2] = np.dot(pts_scaled[:, :2], rot_matrix)

        angles = np.array(
            [
                _calculate_angle_3d(pts[0], pts[1], pts[2]),
                _calculate_angle_3d(pts[1], pts[2], pts[3]),
                _calculate_angle_3d(pts[2], pts[3], pts[4]),
                _calculate_angle_3d(pts[0], pts[5], pts[6]),
                _calculate_angle_3d(pts[5], pts[6], pts[7]),
                _calculate_angle_3d(pts[6], pts[7], pts[8]),
                _calculate_angle_3d(pts[0], pts[9], pts[10]),
                _calculate_angle_3d(pts[9], pts[10], pts[11]),
                _calculate_angle_3d(pts[10], pts[11], pts[12]),
                _calculate_angle_3d(pts[0], pts[13], pts[14]),
                _calculate_angle_3d(pts[13], pts[14], pts[15]),
                _calculate_angle_3d(pts[14], pts[15], pts[16]),
                _calculate_angle_3d(pts[0], pts[17], pts[18]),
                _calculate_angle_3d(pts[17], pts[18], pts[19]),
                _calculate_angle_3d(pts[18], pts[19], pts[20]),
            ],
            dtype=np.float32,
        )
        return np.concatenate([pts_aligned.flatten(), angles])

    def predict_frame(
        self,
        bgr_frame: np.ndarray,
        top_k: int = 3,
        static_mode: bool = False,
    ) -> MediaPipeSignResult:
        h, w = bgr_frame.shape[:2]
        pad = int(max(h, w) * 0.25) if static_mode else 0
        work_bgr = (
            cv2.copyMakeBorder(bgr_frame, pad, pad, pad, pad, cv2.BORDER_REPLICATE)
            if pad > 0
            else bgr_frame
        )
        wh, ww = work_bgr.shape[:2]
        rgb = cv2.cvtColor(work_bgr, cv2.COLOR_BGR2RGB)

        detector = self._static_hands if static_mode else self._live_hands
        with self._mp_lock:
            results = detector.process(rgb)

        if not results.multi_hand_landmarks:
            return MediaPipeSignResult(
                label="No hand detected",
                confidence=0.0,
                handedness="",
                top_k=[],
                landmarks_norm=None,
                hands=(),
                combined_dual_hand=self.dual_hand,
            )

        k = min(top_k, len(self.class_names))
        handedness_list = results.multi_handedness or []
        valid_hands: list[tuple[float, np.ndarray, np.ndarray, str]] = []

        for idx_hand, hand_obj in enumerate(results.multi_hand_landmarks):
            hand_lms = hand_obj.landmark
            palm_len = float(
                np.hypot(hand_lms[9].x - hand_lms[0].x, hand_lms[9].y - hand_lms[0].y)
            )
            total_span = max(
                float(np.hypot(lm.x - hand_lms[0].x, lm.y - hand_lms[0].y))
                for lm in hand_lms
            )
            if palm_len < 0.04 or total_span < 0.08:
                continue

            mp_handedness = (
                handedness_list[idx_hand].classification[0].label
                if idx_hand < len(handedness_list)
                else "Left"
            )
            feat78 = self._extract_features(
                hand_lms,
                ww,
                wh,
                mp_handedness,
                apply_handedness_mirror=(not self.dual_hand),
            )
            if pad > 0:
                lm_norm = np.array(
                    [
                        [
                            (lm.x * ww - pad) / float(w),
                            (lm.y * wh - pad) / float(h),
                            lm.z,
                        ]
                        for lm in hand_lms
                    ],
                    dtype=np.float32,
                )
            else:
                lm_norm = np.array(
                    [[lm.x, lm.y, lm.z] for lm in hand_lms],
                    dtype=np.float32,
                )
            valid_hands.append((float(hand_lms[0].x), feat78, lm_norm, mp_handedness))

        if not valid_hands:
            return MediaPipeSignResult(
                label="No hand detected",
                confidence=0.0,
                handedness="",
                top_k=[],
                landmarks_norm=None,
                hands=(),
                combined_dual_hand=self.dual_hand,
            )

        if self.dual_hand:
            # Dual-hand combined 156-D model: sort strictly left-to-right by wrist x.
            valid_hands.sort(key=lambda item: item[0])
            slot1 = valid_hands[0][1]
            slot2 = (
                valid_hands[1][1]
                if len(valid_hands) > 1
                else np.zeros(78, dtype=np.float32)
            )
            probs = self._forward_mlp(np.concatenate([slot1, slot2]))
            top_indices = np.argsort(probs)[::-1][:k]
            ranked = [
                {
                    "rank": rank + 1,
                    "class_id": int(idx),
                    "gloss": self.class_names[int(idx)],
                    "probability": float(probs[int(idx)]),
                }
                for rank, idx in enumerate(top_indices)
            ]
            best = ranked[0]
            hand_preds = tuple(
                HandPrediction(
                    label=best["gloss"],
                    confidence=best["probability"],
                    handedness=item[3],
                    top_k=ranked,
                    landmarks_norm=item[2],
                )
                for item in valid_hands
            )
            return MediaPipeSignResult(
                label=best["gloss"],
                confidence=best["probability"],
                handedness=f"{len(valid_hands)} hand(s)",
                top_k=ranked,
                landmarks_norm=valid_hands[0][2],
                hands=hand_preds,
                combined_dual_hand=True,
            )

        detected_hands: list[HandPrediction] = []
        for _, feat78, lm_norm, mp_handedness in valid_hands:
            probs = self._forward_mlp(feat78)
            top_indices = np.argsort(probs)[::-1][:k]
            ranked = [
                {
                    "rank": rank + 1,
                    "class_id": int(idx),
                    "gloss": self.class_names[int(idx)],
                    "probability": float(probs[int(idx)]),
                }
                for rank, idx in enumerate(top_indices)
            ]
            best = ranked[0]
            detected_hands.append(
                HandPrediction(
                    label=best["gloss"],
                    confidence=best["probability"],
                    handedness=mp_handedness,
                    top_k=ranked,
                    landmarks_norm=lm_norm,
                )
            )

        primary = max(detected_hands, key=lambda hand: hand.confidence)
        return MediaPipeSignResult(
            label=primary.label,
            confidence=primary.confidence,
            handedness=primary.handedness,
            top_k=primary.top_k,
            landmarks_norm=primary.landmarks_norm,
            hands=tuple(detected_hands),
            combined_dual_hand=False,
        )

    def predict_video(
        self,
        video_path: str | Path,
        top_k: int = 5,
        sample_count: int = 24,
    ) -> dict[str, Any]:
        path = Path(video_path)
        if not path.is_file():
            raise FileNotFoundError(f"Video not found: {path}")

        cap = cv2.VideoCapture(str(path))
        votes: dict[str, list[float]] = {}
        frames_checked = 0
        hands_detected = 0
        try:
            total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
            if total > 0:
                indices = np.linspace(
                    0, max(0, total - 1), num=min(sample_count, total), dtype=int
                )
                for idx in indices:
                    cap.set(cv2.CAP_PROP_POS_FRAMES, int(idx))
                    ret, bgr = cap.read()
                    if not ret:
                        continue
                    frames_checked += 1
                    res = self.predict_frame(bgr, top_k=3, static_mode=True)
                    if res.landmarks_norm is not None:
                        hands_detected += 1
                        votes.setdefault(res.label, []).append(res.confidence)
        finally:
            cap.release()

        ranked_raw = [
            (
                gloss,
                len(confs),
                float(np.mean(confs)),
            )
            for gloss, confs in votes.items()
        ]
        ranked_raw.sort(key=lambda item: (item[1], item[2]), reverse=True)
        predictions = [
            {
                "rank": rank + 1,
                "class_id": self.class_names.index(gloss),
                "gloss": gloss,
                "probability": avg_conf,
                "hits": hits,
            }
            for rank, (gloss, hits, avg_conf) in enumerate(ranked_raw[:top_k])
        ]
        return {
            "video_path": str(path),
            "frame_count": frames_checked,
            "hands_detected": hands_detected,
            "num_classes": self.num_classes,
            "top_k": predictions,
            "predicted": predictions[0] if predictions else None,
        }


def draw_hand_landmarks(
    frame: np.ndarray,
    landmarks_norm: np.ndarray,
    label_text: str | None = None,
    line_color: tuple[int, int, int] = (0, 210, 255),
) -> None:
    h, w = frame.shape[:2]
    pts = [(int(round(lm[0] * w)), int(round(lm[1] * h))) for lm in landmarks_norm]
    for a, b in HAND_CONNECTIONS:
        cv2.line(frame, pts[a], pts[b], line_color, 2)
    for x, y in pts:
        cv2.circle(frame, (x, y), 4, (255, 255, 255), -1)
        cv2.circle(frame, (x, y), 2, line_color, -1)

    if label_text:
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        x1 = max(8, min(xs) - 12)
        y1 = max(24, min(ys) - 12)
        cv2.putText(
            frame,
            label_text,
            (x1, y1),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.75,
            line_color,
            2,
        )


class LiveCombinedProcessor:
    """Thread-safe live frame processor running emotion and sign-language models together."""

    def __init__(
        self,
        emotion_predictor: EmotionPredictor | MediaPipeEmotionPredictor,
        sign_predictor: MediaPipeASLSignPredictor | SignLanguagePredictor,
        top_k: int = 3,
        enable_emotion: bool = True,
        enable_sign: bool = True,
        emotion_interval_frames: int = 3,
        sign_sample_stride: int = 2,
        sign_cooldown_sec: float = 2.0,
        auto_sign: bool = True,
    ) -> None:
        self.emotion_predictor = emotion_predictor
        self.sign_predictor = sign_predictor
        self.is_mediapipe = isinstance(sign_predictor, MediaPipeASLSignPredictor)
        self.top_k = top_k
        self.enable_emotion = enable_emotion
        self.enable_sign = enable_sign
        self.emotion_interval_frames = max(1, emotion_interval_frames)
        self.sign_sample_stride = max(1, sign_sample_stride)
        self.sign_cooldown_sec = max(0.0, sign_cooldown_sec)
        self.auto_sign = auto_sign

        self.spell_buffer = WordSpellBuffer()
        self.latest_mp_sign: MediaPipeSignResult | None = None

        if isinstance(sign_predictor, SignLanguagePredictor):
            self.live_clip_frames = (
                sign_predictor.clip_frames
                if sign_predictor.device.type == "cuda"
                else min(32, sign_predictor.clip_frames)
            )
            initial_status = f"Collecting sign frames (0/{self.live_clip_frames})..."
        else:
            self.live_clip_frames = 1
            initial_status = "Show hand for ASL sign"

        self.frames: deque[np.ndarray] = deque(maxlen=self.live_clip_frames)
        self.frame_counter = 0
        self.predicting = False
        self.force_sign_trigger = False
        self.last_sign_finish_time = 0.0
        self.sign_predictions: list[dict[str, Any]] = []
        self.sign_status = initial_status
        self.latest_emotion = EmotionResult("Not started", 0.0, None, [])
        self.lock = threading.Lock()

    def reset_sign_buffer(self) -> None:
        with self.lock:
            self.frames.clear()
            self.force_sign_trigger = False
            self.sign_predictions = []
            self.latest_mp_sign = None
            self.spell_buffer.clear()
            self.sign_status = (
                "Show hand for ASL sign"
                if self.is_mediapipe
                else f"Collecting sign frames (0/{self.live_clip_frames})..."
            )

    def clear_spelled_text(self) -> None:
        with self.lock:
            self.spell_buffer.clear()

    def trigger_sign_now(self) -> None:
        with self.lock:
            self.force_sign_trigger = True

    def _run_sign_inference(self, clip: np.ndarray) -> None:
        assert isinstance(self.sign_predictor, SignLanguagePredictor)
        try:
            preds = self.sign_predictor.predict_clip(
                clip,
                top_k=self.top_k,
                target_frames=self.live_clip_frames,
            )
            with self.lock:
                self.sign_predictions = preds
                self.sign_status = "Sign prediction active"
        except (RuntimeError, ValueError, cv2.error) as exc:
            with self.lock:
                self.sign_status = f"Sign error: {exc}"
        finally:
            with self.lock:
                self.predicting = False
                self.last_sign_finish_time = time.monotonic()

    def process_frame(
        self,
        bgr_frame: np.ndarray,
        draw_overlay: bool = True,
        inplace: bool = False,
    ) -> dict[str, Any]:
        with self.lock:
            self.frame_counter += 1
            frame_idx = self.frame_counter
            cached_emotion = self.latest_emotion

        emotion_result: EmotionResult | None = None
        if self.enable_emotion:
            should_run_emotion = (
                cached_emotion.label == "Not started"
                or frame_idx % self.emotion_interval_frames == 0
            )
            if should_run_emotion:
                emotion_result = self.emotion_predictor.predict_frame(bgr_frame, top_k=3)
                with self.lock:
                    self.latest_emotion = emotion_result
            else:
                emotion_result = cached_emotion

        mp_result: MediaPipeSignResult | None = None
        spelled_text = ""

        if self.enable_sign:
            if isinstance(self.sign_predictor, MediaPipeASLSignPredictor):
                mp_result = self.sign_predictor.predict_frame(
                    bgr_frame, top_k=self.top_k, static_mode=False
                )
                with self.lock:
                    self.latest_mp_sign = mp_result
                    if mp_result.landmarks_norm is not None:
                        self.sign_predictions = mp_result.top_k
                        self.sign_status = f"Hand ({mp_result.handedness})"
                        spelled_text = self.spell_buffer.update(
                            mp_result.label, mp_result.confidence
                        )
                    else:
                        self.sign_predictions = []
                        self.sign_status = "No hand detected"
                        spelled_text = self.spell_buffer.update(None, 0.0)
            else:
                clip_to_predict = None
                sample_this_frame = (frame_idx % self.sign_sample_stride == 0)
                resized: np.ndarray | None = None
                if sample_this_frame:
                    rgb_frame = cv2.cvtColor(bgr_frame, cv2.COLOR_BGR2RGB)
                    resized = resize_short_side(rgb_frame, self.sign_predictor.resize_size)

                now = time.monotonic()
                with self.lock:
                    if resized is not None:
                        self.frames.append(resized)
                    buffered = len(self.frames)
                    cooldown_elapsed = (
                        now - self.last_sign_finish_time
                    ) >= self.sign_cooldown_sec
                    manual_requested = self.force_sign_trigger

                    if buffered < self.live_clip_frames and not manual_requested:
                        self.sign_status = (
                            f"Collecting sign frames ({buffered}/{self.live_clip_frames})..."
                        )
                    elif not self.predicting and buffered > 0 and (
                        manual_requested or (self.auto_sign and cooldown_elapsed)
                    ):
                        clip_to_predict = np.stack(tuple(self.frames), axis=0)
                        self.force_sign_trigger = False
                        self.predicting = True
                        self.sign_status = "Recognizing sign..."
                    elif not self.auto_sign and not self.predicting and not self.sign_predictions:
                        self.sign_status = "Manual mode: press SPACE to recognize sign"

                if clip_to_predict is not None:
                    threading.Thread(
                        target=self._run_sign_inference,
                        args=(clip_to_predict,),
                        daemon=True,
                    ).start()

        with self.lock:
            sign_preds = list(self.sign_predictions)
            sign_status = self.sign_status
            buffered_count = len(self.frames)
            spelled_text = self.spell_buffer.text

        annotated = bgr_frame if (inplace or not draw_overlay) else bgr_frame.copy()
        if draw_overlay:
            self._draw_hud(
                annotated,
                emotion_result=emotion_result,
                mp_result=mp_result,
                sign_preds=sign_preds,
                sign_status=sign_status,
                buffered_count=buffered_count,
                spelled_text=spelled_text,
            )

        return {
            "frame": annotated,
            "emotion": emotion_result,
            "mediapipe_sign": mp_result,
            "sign_predictions": sign_preds,
            "sign_status": sign_status,
            "spelled_text": spelled_text,
            "buffered_frames": buffered_count,
            "clip_frames": self.live_clip_frames,
        }

    def _draw_hud(
        self,
        frame: np.ndarray,
        emotion_result: EmotionResult | None,
        mp_result: MediaPipeSignResult | None,
        sign_preds: list[dict[str, Any]],
        sign_status: str,
        buffered_count: int,
        spelled_text: str,
    ) -> None:
        if emotion_result is not None and emotion_result.face_box is not None:
            x, y, w, h = emotion_result.face_box
            cv2.rectangle(frame, (x, y), (x + w, y + h), (0, 220, 120), 2)
            label_y = max(24, y - 10)
            cv2.putText(
                frame,
                emotion_result.display_text,
                (x, label_y),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.7,
                (0, 220, 120),
                2,
            )

        if self.enable_sign and mp_result is not None and mp_result.hands:
            hand_colors = ((0, 210, 255), (255, 160, 60))
            for idx_hand, hand in enumerate(mp_result.hands):
                color = hand_colors[idx_hand % len(hand_colors)]
                if mp_result.combined_dual_hand:
                    label = hand.display_text if idx_hand == 0 else None
                else:
                    prefix = f"H{idx_hand + 1}: " if len(mp_result.hands) > 1 else ""
                    label = f"{prefix}{hand.display_text}"
                draw_hand_landmarks(
                    frame,
                    hand.landmarks_norm,
                    label,
                    line_color=color,
                )

        lines: list[tuple[str, tuple[int, int, int]]] = []
        if self.enable_emotion and emotion_result is not None:
            lines.append((f"Emotion: {emotion_result.display_text}", (100, 255, 160)))
        else:
            lines.append(("Emotion: OFF", (160, 160, 160)))

        if self.enable_sign:
            if (
                self.is_mediapipe
                and mp_result is not None
                and not mp_result.combined_dual_hand
                and len(mp_result.hands) > 1
            ):
                hand_colors = ((80, 220, 255), (255, 180, 90))
                for idx_hand, hand in enumerate(mp_result.hands):
                    lines.append(
                        (
                            f"Hand {idx_hand + 1}: {hand.display_text}",
                            hand_colors[idx_hand % len(hand_colors)],
                        )
                    )
            elif sign_preds:
                top_sign = sign_preds[0]
                prefix = (
                    f"Sign ({len(mp_result.hands)}H ISL)"
                    if (self.is_mediapipe and mp_result is not None and mp_result.combined_dual_hand)
                    else "Sign"
                )
                lines.append(
                    (
                        f"{prefix}: {top_sign['gloss']} ({top_sign['probability']:.1%})",
                        (80, 220, 255),
                    )
                )
                for item in sign_preds[1:]:
                    lines.append(
                        (
                            f"  #{item['rank']}: {item['gloss']} ({item['probability']:.1%})",
                            (220, 220, 220),
                        )
                    )
            else:
                lines.append((f"Sign: {sign_status}", (80, 220, 255)))
            if self.is_mediapipe:
                shown_text = spelled_text if spelled_text else "(hold sign to spell)"
                lines.append((f"Text: {shown_text}", (255, 220, 120)))
        else:
            lines.append(("Sign: OFF", (160, 160, 160)))

        frame_h, frame_w = frame.shape[:2]
        x1, y1 = 10, 10
        x2 = min(frame_w, 460)
        y2 = min(frame_h, 28 + len(lines) * 26)
        if x2 > x1 and y2 > y1:
            roi = frame[y1:y2, x1:x2]
            dark_box = np.full_like(roi, (18, 18, 24))
            cv2.addWeighted(dark_box, 0.72, roi, 0.28, 0, roi)

        for idx, (text, color) in enumerate(lines):
            cv2.putText(
                frame,
                text,
                (20, 34 + idx * 26),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.62,
                color,
                2,
            )

        if self.enable_sign and not self.is_mediapipe and y2 > y1 + 8:
            bar_x, bar_y = 20, y2 - 6
            bar_w = max(10, (x2 - x1) - 20)
            progress = min(1.0, buffered_count / max(1, self.live_clip_frames))
            cv2.rectangle(frame, (bar_x, bar_y), (bar_x + bar_w, bar_y + 4), (70, 70, 80), -1)
            cv2.rectangle(
                frame,
                (bar_x, bar_y),
                (bar_x + int(bar_w * progress), bar_y + 4),
                (80, 220, 255),
                -1,
            )


def analyze_video_combined(
    video_path: str | Path,
    emotion_predictor: EmotionPredictor | MediaPipeEmotionPredictor,
    sign_predictor: MediaPipeASLSignPredictor | SignLanguagePredictor,
    top_k: int = 5,
    sample_count: int = 12,
) -> dict[str, Any]:
    """Run both sign-language recognition and sampled-frame emotion recognition on a video."""
    sign_result = sign_predictor.predict_video(video_path, top_k=top_k)

    cap = cv2.VideoCapture(str(video_path))
    emotion_votes: dict[str, list[float]] = {}
    sample_preview_bgr: np.ndarray | None = None
    best_preview_conf = -1.0
    frames_checked = 0
    faces_detected = 0

    try:
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        if total_frames > 0:
            indices = np.linspace(0, max(0, total_frames - 1), num=min(sample_count, total_frames), dtype=int)
            for idx in indices:
                cap.set(cv2.CAP_PROP_POS_FRAMES, int(idx))
                ret, bgr = cap.read()
                if not ret:
                    continue
                frames_checked += 1
                res = emotion_predictor.predict_frame(bgr, top_k=3)
                if res.face_box is not None:
                    faces_detected += 1
                    emotion_votes.setdefault(res.label, []).append(res.confidence)
                    if res.confidence > best_preview_conf:
                        best_preview_conf = res.confidence
                        annotated = bgr.copy()
                        x, y, w, h = res.face_box
                        cv2.rectangle(annotated, (x, y), (x + w, y + h), (0, 220, 120), 2)
                        cv2.putText(
                            annotated,
                            res.display_text,
                            (x, max(24, y - 10)),
                            cv2.FONT_HERSHEY_SIMPLEX,
                            0.75,
                            (0, 220, 120),
                            2,
                        )
                        sample_preview_bgr = annotated
    finally:
        cap.release()

    emotion_summary: list[dict[str, Any]] = []
    for label, confs in emotion_votes.items():
        emotion_summary.append(
            {
                "emotion": label,
                "detections": len(confs),
                "avg_confidence": float(np.mean(confs)),
            }
        )
    emotion_summary.sort(key=lambda item: (item["detections"], item["avg_confidence"]), reverse=True)

    return {
        "sign": sign_result,
        "emotion": {
            "dominant": emotion_summary[0] if emotion_summary else None,
            "breakdown": emotion_summary,
            "frames_checked": frames_checked,
            "faces_detected": faces_detected,
            "preview_bgr": sample_preview_bgr,
        },
    }
