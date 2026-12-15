from __future__ import annotations

import argparse
import time
import cv2

try:
    from apps.signbridge_models import (
        EmotionPredictor,
        LiveCombinedProcessor,
        MediaPipeASLSignPredictor,
        MediaPipeEmotionPredictor,
    )
except ModuleNotFoundError:
    from signbridge_models import (
        EmotionPredictor,
        LiveCombinedProcessor,
        MediaPipeASLSignPredictor,
        MediaPipeEmotionPredictor,
    )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="SignBridge AI - Standalone MediaPipe Sign & Emotion Detection (OpenCV)"
    )
    parser.add_argument(
        "--camera",
        type=int,
        default=0,
        help="Webcam device index (default: 0)",
    )
    parser.add_argument(
        "--mode",
        choices=("isl", "asl"),
        default="isl",
        help="Sign standard: 'isl' (2-hand combined 1-9, A-Z) or 'asl' (1-hand A-Z, space, del)",
    )
    parser.add_argument(
        "--emotion-model",
        choices=("mediapipe", "resnet"),
        default="mediapipe",
        help="Emotion detector: 'mediapipe' (FaceLandmarker blendshapes) or 'resnet' (ResNet18Emotion)",
    )
    parser.add_argument(
        "--top-k",
        type=int,
        default=3,
        help="Number of top sign predictions to show (default: 3)",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()

    print("Loading SignBridge AI (MediaPipe Sign + Emotion)...")
    emotion_predictor: MediaPipeEmotionPredictor | EmotionPredictor = (
        MediaPipeEmotionPredictor()
        if args.emotion_model == "mediapipe"
        else EmotionPredictor()
    )
    isl_predictor = MediaPipeASLSignPredictor(mode="isl")
    asl_predictor = MediaPipeASLSignPredictor(mode="asl")

    current_mode = args.mode
    active_sign = isl_predictor if current_mode == "isl" else asl_predictor
    print(
        f"Ready: {emotion_predictor.architecture} ({len(emotion_predictor.class_names)} emotions) "
        f"+ {active_sign.architecture} ({active_sign.num_classes} signs)."
    )

    processor = LiveCombinedProcessor(
        emotion_predictor=emotion_predictor,
        sign_predictor=active_sign,
        top_k=args.top_k,
        enable_emotion=True,
        enable_sign=True,
    )

    camera = cv2.VideoCapture(args.camera)
    camera.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
    camera.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
    window_title = "SignBridge AI - MediaPipe Sign & Emotion"

    fps = 0.0
    prev_time = time.perf_counter()

    try:
        if not camera.isOpened():
            raise RuntimeError(
                "Could not access webcam. Check camera permissions "
                "and close other apps using it."
            )

        print(
            "Webcam running. Controls: Q=Quit | T=Switch ISL(2-Hand)/ASL | "
            "E=Emotion | S=Sign | C=Clear Text | B=Backspace"
        )
        while True:
            ret, frame = camera.read()
            if not ret:
                raise RuntimeError(
                    "Could not read a webcam frame. Check that the camera "
                    "is not being used by another app."
                )

            now = time.perf_counter()
            inst_fps = 1.0 / max(1e-5, now - prev_time)
            fps = inst_fps if fps == 0.0 else (0.9 * fps + 0.1 * inst_fps)
            prev_time = now

            result = processor.process_frame(frame, draw_overlay=True, inplace=True)
            annotated = result["frame"]
            h, w = annotated.shape[:2]

            mode_tag = "ISL 2-Hand" if current_mode == "isl" else "ASL"
            cv2.putText(
                annotated,
                f"{mode_tag} | FPS: {fps:.1f}",
                (max(10, w - 210), 30),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.6,
                (180, 255, 180),
                2,
            )
            cv2.putText(
                annotated,
                "[Q] Quit  [T] ISL/ASL  [E] Emotion  [S] Sign  [C] Clear  [B] Backspace",
                (10, max(24, h - 12)),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.45,
                (235, 235, 235),
                1,
            )

            cv2.imshow(window_title, annotated)
            key = cv2.waitKey(1) & 0xFF
            if key in (ord("q"), ord("Q"), 27):
                break
            if key in (ord("t"), ord("T")):
                current_mode = "asl" if current_mode == "isl" else "isl"
                processor.sign_predictor = (
                    isl_predictor if current_mode == "isl" else asl_predictor
                )
                processor.reset_sign_buffer()
                print(f"Switched to {processor.sign_predictor.architecture}")
            elif key in (ord("e"), ord("E")):
                processor.enable_emotion = not processor.enable_emotion
            elif key in (ord("s"), ord("S")):
                processor.enable_sign = not processor.enable_sign
            elif key in (ord("c"), ord("C")):
                processor.clear_spelled_text()
            elif key in (ord("b"), ord("B")):
                with processor.lock:
                    processor.spell_buffer.backspace()
    finally:
        camera.release()
        cv2.destroyAllWindows()


if __name__ == "__main__":
    main()
