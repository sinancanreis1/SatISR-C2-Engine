"""
Real Aerial/Satellite Target Detector using YOLO11n-OBB (DOTA v1.0) on ONNX Runtime.
Uses SAHI-style overlapping tiled slicing for small targets (aircraft, ships, vehicles, storage tanks),
then hands raw Oriented Bounding Boxes (OBB) to the C++20 engine for Skew-IoU Rotated NMS & MGRS fusion.
"""

from __future__ import annotations

import math
import time
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import onnxruntime as ort

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_MODEL_PATH = PROJECT_ROOT / "models" / "yolo11n-obb.onnx"

# Official DOTA v1.0 15 Aerial/Satellite ISR Target Classes
DOTA_CLASSES = [
    "plane",
    "ship",
    "storage-tank",
    "baseball-diamond",
    "tennis-court",
    "basketball-court",
    "ground-track-field",
    "harbor",
    "bridge",
    "large-vehicle",
    "small-vehicle",
    "helicopter",
    "roundabout",
    "soccer-ball-field",
    "swimming-pool",
]


class AerialOBBDetector:
    def __init__(self, model_path: Path = DEFAULT_MODEL_PATH):
        self.model_path = Path(model_path)
        self.session: ort.InferenceSession | None = None
        self.input_name: str = ""
        self.input_h: int = 640
        self.input_w: int = 640

    def _ensure_loaded(self) -> None:
        if self.session is not None:
            return
        if not self.model_path.exists():
            raise FileNotFoundError(
                f"ONNX OBB model not found at {self.model_path}. Run backend/preload_real_data.py first."
            )
        sess_opts = ort.SessionOptions()
        sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        self.session = ort.InferenceSession(
            self.model_path.read_bytes(),
            sess_options=sess_opts,
            providers=["CPUExecutionProvider"],
        )
        inp = self.session.get_inputs()[0]
        self.input_name = inp.name
        shape = inp.shape
        if len(shape) == 4 and isinstance(shape[2], int) and shape[2] > 0:
            self.input_h = int(shape[2])
        if len(shape) == 4 and isinstance(shape[3], int) and shape[3] > 0:
            self.input_w = int(shape[3])

    def _preprocess_tile(self, bgr_tile: np.ndarray) -> tuple[np.ndarray, float, int, int]:
        h, w = bgr_tile.shape[:2]
        th, tw = self.input_h, self.input_w
        scale = min(tw / w, th / h)
        nw, nh = int(round(w * scale)), int(round(h * scale))
        resized = cv2.resize(bgr_tile, (nw, nh), interpolation=cv2.INTER_LINEAR)
        canvas = np.full((th, tw, 3), 114, dtype=np.uint8)
        pad_x = (tw - nw) // 2
        pad_y = (th - nh) // 2
        canvas[pad_y : pad_y + nh, pad_x : pad_x + nw] = resized
        rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
        blob = np.transpose(rgb, (2, 0, 1))[None, ...]
        return np.ascontiguousarray(blob), scale, pad_x, pad_y

    def _infer_single(
        self,
        bgr_tile: np.ndarray,
        conf_threshold: float,
        offset_x: int = 0,
        offset_y: int = 0,
    ) -> list[dict[str, Any]]:
        self._ensure_loaded()
        assert self.session is not None

        blob, scale, pad_x, pad_y = self._preprocess_tile(bgr_tile)
        outputs = self.session.run(None, {self.input_name: blob})
        preds = outputs[0]

        # Ultralytics OBB ONNX output shape: [1, 4 + num_classes + 1, num_anchors] -> [N, 20]
        if preds.ndim == 3:
            preds = preds[0]
            if preds.shape[0] < preds.shape[1]:
                preds = preds.T  # [N, 20]

        num_cls = len(DOTA_CLASSES)
        if preds.shape[1] < 5 + num_cls:
            return []

        cls_scores = preds[:, 4 : 4 + num_cls]
        class_ids = np.argmax(cls_scores, axis=1)
        confidences = cls_scores[np.arange(preds.shape[0]), class_ids]

        mask = confidences >= conf_threshold
        if not np.any(mask):
            return []

        kept = preds[mask]
        kept_cls = class_ids[mask]
        kept_conf = confidences[mask]

        # Pre-filter top 600 raw anchors per tile so C++20 Rotated NMS stays blazingly fast
        if kept.shape[0] > 600:
            top_idx = np.argpartition(kept_conf, -600)[-600:]
            kept = kept[top_idx]
            kept_cls = kept_cls[top_idx]
            kept_conf = kept_conf[top_idx]

        detections: list[dict[str, Any]] = []
        for row, cid, conf in zip(kept, kept_cls, kept_conf):
            cx = (float(row[0]) - pad_x) / scale + offset_x
            cy = (float(row[1]) - pad_y) / scale + offset_y
            bw = float(row[2]) / scale
            bh = float(row[3]) / scale
            angle = float(row[4 + num_cls])
            # Normalize angle to [-pi/2, pi/2]
            if abs(angle) > math.pi:
                angle = math.radians(angle)
            if bw < 3.0 or bh < 3.0:
                continue
            detections.append(
                {
                    "cx": round(cx, 2),
                    "cy": round(cy, 2),
                    "w": round(bw, 2),
                    "h": round(bh, 2),
                    "angle_rad": round(angle, 5),
                    "class_id": int(cid),
                    "class_name": DOTA_CLASSES[int(cid)],
                    "confidence": round(float(conf), 4),
                }
            )
        return detections

    def detect_image(
        self,
        image_bgr: np.ndarray,
        conf_threshold: float = 0.22,
        use_sahi_tiles: bool = True,
    ) -> tuple[list[dict[str, Any]], float]:
        """
        Run full-frame + optional SAHI overlapping sub-tile inference for small target recall.
        Returns (raw_detections, inference_ms).
        """
        t0 = time.perf_counter()
        h, w = image_bgr.shape[:2]

        # Always run full-scene inference (captures large ships, planes, harbors, bridges)
        raw_dets = self._infer_single(image_bgr, conf_threshold, 0, 0)

        # SAHI 2x2 overlapping tiles if image is >= 768px (dramatically boosts small-vehicle/ship recall)
        if use_sahi_tiles and max(w, h) >= 768:
            tile_w = int(w * 0.62)
            tile_h = int(h * 0.62)
            xs = [0, max(0, w - tile_w)]
            ys = [0, max(0, h - tile_h)]
            for oy in ys:
                for ox in xs:
                    crop = image_bgr[oy : oy + tile_h, ox : ox + tile_w]
                    raw_dets.extend(self._infer_single(crop, conf_threshold, ox, oy))

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return raw_dets, round(elapsed_ms, 2)
