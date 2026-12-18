"""
Bridge between Python real-data acquisition / ONNX inference and the C++20 SatISR Engine.
"""

from __future__ import annotations

import json
import struct
import subprocess
import tempfile
from pathlib import Path
from typing import Any

import cv2
import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ENGINE_EXE = PROJECT_ROOT / "build" / "sat_isr_engine.exe"
if not ENGINE_EXE.exists():
    # Linux/macOS fallback name
    alt = PROJECT_ROOT / "build" / "sat_isr_engine"
    if alt.exists():
        ENGINE_EXE = alt


def write_s2bin(
    path: Path,
    bands_f32: np.ndarray,
    geo_transform: dict[str, Any],
) -> None:
    """
    Write a 5-band float32 raster (shape [B, H, W]) in compact S2RN binary format
    for zero-overhead ingestion by the C++20 SatISR change detection engine.
    """
    assert bands_f32.ndim == 3, f"Expected [B, H, W], got {bands_f32.shape}"
    bands_f32 = np.ascontiguousarray(bands_f32, dtype=np.float32)
    b, h, w = bands_f32.shape

    hdr = struct.pack(
        "<4sIIIIi7d",
        b"S2RN",
        1,
        int(w),
        int(h),
        int(b),
        int(geo_transform.get("epsg", 4326)),
        float(geo_transform.get("origin_x", 0.0)),
        float(geo_transform.get("px_w", 1.0)),
        float(geo_transform.get("rot_x", 0.0)),
        float(geo_transform.get("origin_y", 0.0)),
        float(geo_transform.get("rot_y", 0.0)),
        float(geo_transform.get("px_h", -1.0)),
        float(geo_transform.get("gsd_m", 10.0)),
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as f:
        f.write(hdr)
        f.write(bands_f32.tobytes())


def _imwrite_unicode(path: Path, img: np.ndarray) -> None:
    ok, buf = cv2.imencode(path.suffix or ".png", img)
    if not ok:
        raise RuntimeError(f"Failed to encode image: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(buf.tobytes())


def _render_cva_heatmap_rgba(raw_u8: np.ndarray, mask_u8: np.ndarray, out_png: Path) -> None:
    """Render a tactical translucent RGBA heatmap highlighting spectral changes."""
    colored_bgr = cv2.applyColorMap(raw_u8, cv2.COLORMAP_INFERNO)
    rgba = cv2.cvtColor(colored_bgr, cv2.COLOR_BGR2RGBA)
    # Alpha proportional to change intensity, boosted on detected hotspots
    alpha = np.clip((raw_u8.astype(np.float32) - 45.0) * 1.45, 0.0, 215.0).astype(np.uint8)
    alpha = np.where(mask_u8 > 0, np.maximum(alpha, 200), alpha)
    # Draw crisp cyan contour around detected change hotspots
    contours, _ = cv2.findContours(mask_u8, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    rgba[:, :, 3] = alpha
    bgr_out = cv2.cvtColor(rgba, cv2.COLOR_RGBA2BGRA)
    cv2.drawContours(bgr_out, contours, -1, (255, 240, 0, 255), 1)
    _imwrite_unicode(out_png, bgr_out)


def _render_ndvi_diff_png(raw_u8: np.ndarray, out_png: Path) -> None:
    """Render dNDVI map (Red=vegetation loss/clearing, Dark=stable, Green=growth)."""
    colored = cv2.applyColorMap(raw_u8, cv2.COLORMAP_TURBO)
    _imwrite_unicode(out_png, colored)


def run_change_analysis(
    t1_s2bin: Path,
    t2_s2bin: Path,
    out_dir: Path,
    z_threshold: float = 2.3,
    min_cva: float = 0.11,
    min_area_m2: float = 600.0,
    radiometric_norm: bool = True,
) -> dict[str, Any]:
    """Execute C++20 multi-temporal CVA + spectral index + CCL change detection."""
    if not ENGINE_EXE.exists():
        raise RuntimeError(f"C++20 engine not found at {ENGINE_EXE}. Build with CMake first.")

    out_dir.mkdir(parents=True, exist_ok=True)
    heat_raw = out_dir / "cva_heatmap.raw"
    mask_raw = out_dir / "change_mask.raw"
    ndvi_raw = out_dir / "ndvi_diff.raw"

    def _rel(p: Path) -> str:
        try:
            return str(p.resolve().relative_to(PROJECT_ROOT))
        except ValueError:
            return str(p)

    cmd = [
        str(ENGINE_EXE),
        "--analyze-change",
        _rel(t1_s2bin),
        _rel(t2_s2bin),
        "--z", f"{z_threshold:.3f}",
        "--min-cva", f"{min_cva:.4f}",
        "--min-area", f"{min_area_m2:.1f}",
        "--heatmap-out", _rel(heat_raw),
        "--mask-out", _rel(mask_raw),
        "--ndvi-out", _rel(ndvi_raw),
    ]
    if not radiometric_norm:
        cmd.append("--no-norm")

    proc = subprocess.run(cmd, cwd=str(PROJECT_ROOT), capture_output=True, text=True, check=False, timeout=30)
    if proc.returncode != 0:
        raise RuntimeError(f"C++20 change engine failed ({proc.returncode}): {proc.stderr or proc.stdout}")

    result = json.loads(proc.stdout)
    w = int(result["width"])
    h = int(result["height"])

    if heat_raw.exists() and mask_raw.exists() and w > 0 and h > 0:
        heat_arr = np.fromfile(heat_raw, dtype=np.uint8).reshape((h, w))
        mask_arr = np.fromfile(mask_raw, dtype=np.uint8).reshape((h, w))
        _render_cva_heatmap_rgba(heat_arr, mask_arr, out_dir / "cva_heatmap.png")

    if ndvi_raw.exists() and w > 0 and h > 0:
        ndvi_arr = np.fromfile(ndvi_raw, dtype=np.uint8).reshape((h, w))
        _render_ndvi_diff_png(ndvi_arr, out_dir / "ndvi_diff.png")

    return result


def run_target_fusion(
    raw_detections: list[dict[str, Any]],
    geo_transform: dict[str, Any],
    width: int,
    height: int,
    iou_threshold: float = 0.45,
    conf_threshold: float = 0.22,
) -> dict[str, Any]:
    """Send raw OBB detections to C++20 for Skew-IoU Rotated NMS, MGRS projection & MIL-STD-2525 fusion."""
    if not ENGINE_EXE.exists():
        raise RuntimeError(f"C++20 engine not found at {ENGINE_EXE}.")

    payload = {
        "width": int(width),
        "height": int(height),
        "geo_transform": {
            "epsg": int(geo_transform.get("epsg", 4326)),
            "origin_x": float(geo_transform.get("origin_x", 0.0)),
            "px_w": float(geo_transform.get("px_w", 1.0)),
            "rot_x": float(geo_transform.get("rot_x", 0.0)),
            "origin_y": float(geo_transform.get("origin_y", 0.0)),
            "rot_y": float(geo_transform.get("rot_y", 0.0)),
            "px_h": float(geo_transform.get("px_h", -1.0)),
            "gsd_m": float(geo_transform.get("gsd_m", 0.5)),
        },
        "detections": raw_detections,
    }

    with tempfile.NamedTemporaryFile(mode="w", suffix=".json", delete=False, encoding="utf-8") as tmp:
        json.dump(payload, tmp)
        tmp_path = Path(tmp.name)

    try:
        cmd = [
            str(ENGINE_EXE),
            "--fuse-targets",
            str(tmp_path),
            "--iou", f"{iou_threshold:.3f}",
            "--conf", f"{conf_threshold:.3f}",
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=30)
        if proc.returncode != 0:
            raise RuntimeError(f"C++20 target fusion failed ({proc.returncode}): {proc.stderr or proc.stdout}")
        return json.loads(proc.stdout)
    finally:
        tmp_path.unlink(missing_ok=True)


def run_geodesy(lat: float, lon: float) -> dict[str, Any]:
    """Query C++20 engine for exact WGS84 -> UTM -> NATO MGRS conversion."""
    proc = subprocess.run(
        [str(ENGINE_EXE), "--geodesy", f"{lat:.7f}", f"{lon:.7f}"],
        capture_output=True,
        text=True,
        check=True,
        timeout=15,
    )
    return json.loads(proc.stdout)
