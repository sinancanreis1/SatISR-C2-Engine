"""
SatISR-GeoIntel Tactical Backend Server (FastAPI).
Serves:
  - Preloaded & Live ESA Copernicus Sentinel-2 L2A multi-temporal change analysis (C++20 engine)
  - Live Sub-Meter Satellite/Aerial Target Detection (YOLO11n-OBB DOTA ONNX + C++20 Rotated NMS & MGRS)
  - Custom User UAV/Satellite Image & GeoTIFF Upload + Instant ISR Detection
  - Live WGS84 <-> UTM <-> NATO MGRS Geodesy Service
  - Tactical INTREP & RFC 7946 GeoJSON Export
"""

from __future__ import annotations

import json
import logging
import math
import re
import time
import uuid
from pathlib import Path
from typing import Any

import cv2
from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
import numpy as np
from pydantic import BaseModel, Field
import rasterio

from backend.aerial_fetcher import fetch_highres_aerial_mosaic
from backend.cpp_bridge import (
    ENGINE_EXE,
    run_change_analysis,
    run_geodesy,
    run_target_fusion,
)
from backend.detector_onnx import AerialOBBDetector, DEFAULT_MODEL_PATH
from backend.sentinel_fetcher import (
    download_sentinel2_aoi,
    pick_best_scene_pair,
    search_sentinel2_scenes,
)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
SCENES_DIR = PROJECT_ROOT / "data" / "scenes"
UPLOADS_DIR = PROJECT_ROOT / "data" / "uploads"
LIVE_DIR = PROJECT_ROOT / "data" / "live"
UI_DIR = PROJECT_ROOT / "ui"
FRONTEND_DIST = PROJECT_ROOT / "frontend" / "dist"

for d in (SCENES_DIR, UPLOADS_DIR, LIVE_DIR):
    d.mkdir(parents=True, exist_ok=True)

logger = logging.getLogger("satisr.security")

ALLOWED_UPLOAD_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff"}
MAX_UPLOAD_BYTES = 25 * 1024 * 1024  # 25 MB hard cap
MAX_IMAGE_DIM = 4096
SCENE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
DATE_RE = r"^\d{4}-\d{2}-\d{2}$"

ALLOWED_ORIGINS = [
    "http://127.0.0.1:8085",
    "http://localhost:8085",
    "http://127.0.0.1:5173",
    "http://localhost:5173",
]

app = FastAPI(title="SatISR-GeoIntel C2 API", version="2.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type"],
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Permissions-Policy"] = "geolocation=(), microphone=(), camera=()"
    return response


def _validate_scene_id(scene_id: str) -> str:
    if not SCENE_ID_RE.fullmatch(scene_id):
        raise HTTPException(status_code=400, detail="Invalid scene identifier format.")
    return scene_id


def _resolve_safe_scene_dir(scene_id: str, allow_live: bool = False) -> Path:
    sid = _validate_scene_id(scene_id)
    roots = [SCENES_DIR, LIVE_DIR] if allow_live else [SCENES_DIR]
    for root in roots:
        root_resolved = root.resolve()
        candidate = (root_resolved / sid).resolve()
        if candidate.is_relative_to(root_resolved) and candidate.is_dir():
            return candidate
    raise HTTPException(status_code=404, detail="Scene not found.")

detector = AerialOBBDetector(DEFAULT_MODEL_PATH)

app.mount("/data", StaticFiles(directory=str(PROJECT_ROOT / "data")), name="data")
if (FRONTEND_DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST / "assets")), name="assets")
if UI_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(UI_DIR)), name="static")


class LiveChangeRequest(BaseModel):
    lat: float = Field(..., ge=-80.0, le=84.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    radius_km: float = Field(2.2, ge=0.5, le=6.0)
    t1_start: str = Field("2023-05-01", pattern=DATE_RE)
    t1_end: str = Field("2023-10-30", pattern=DATE_RE)
    t2_start: str = Field("2025-05-01", pattern=DATE_RE)
    t2_end: str = Field("2025-10-30", pattern=DATE_RE)
    max_cloud: float = Field(20.0, ge=0.0, le=80.0)
    z_threshold: float = Field(2.3, ge=0.5, le=6.0)
    min_cva: float = Field(0.11, ge=0.01, le=0.80)
    min_area_m2: float = Field(600.0, ge=100.0, le=100000.0)


class ReanalyzeChangeRequest(BaseModel):
    scene_id: str = Field(..., min_length=1, max_length=80)
    z_threshold: float = Field(2.3, ge=0.5, le=6.0)
    min_cva: float = Field(0.11, ge=0.01, le=0.80)
    min_area_m2: float = Field(600.0, ge=100.0, le=100000.0)
    radiometric_norm: bool = True


class LiveAerialRequest(BaseModel):
    lat: float = Field(..., ge=-80.0, le=84.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    zoom: int = Field(17, ge=15, le=19)
    conf_threshold: float = Field(0.22, ge=0.05, le=0.95)
    iou_threshold: float = Field(0.45, ge=0.10, le=0.90)
    use_sahi: bool = True


def _imread_unicode(path: Path) -> np.ndarray | None:
    if not path.exists():
        return None
    data = np.frombuffer(path.read_bytes(), dtype=np.uint8)
    return cv2.imdecode(data, cv2.IMREAD_COLOR)


def _imwrite_unicode(path: Path, img: np.ndarray) -> None:
    ok, buf = cv2.imencode(path.suffix or ".png", img)
    if not ok:
        raise RuntimeError(f"Failed to encode image: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(buf.tobytes())


@app.get("/")
def serve_index() -> FileResponse:
    dist_index = FRONTEND_DIST / "index.html"
    if dist_index.exists():
        return FileResponse(dist_index)
    return FileResponse(UI_DIR / "index.html")


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "status": "ONLINE",
        "cpp_engine_ready": ENGINE_EXE.exists(),
        "onnx_model_ready": DEFAULT_MODEL_PATH.exists(),
        "onnx_model": DEFAULT_MODEL_PATH.name,
        "scenes_available": len(list(SCENES_DIR.glob("*/manifest.json"))),
    }


@app.get("/api/geodesy")
def api_geodesy(
    lat: float = Query(..., ge=-80.0, le=84.0),
    lon: float = Query(..., ge=-180.0, le=180.0),
) -> dict[str, Any]:
    try:
        return run_geodesy(lat, lon)
    except Exception:
        logger.exception("Geodesy conversion failed")
        raise HTTPException(status_code=500, detail="Geodesy conversion failed.")


@app.get("/api/scenes")
def list_scenes() -> dict[str, Any]:
    scenes: list[dict[str, Any]] = []
    for mpath in sorted(SCENES_DIR.glob("*/manifest.json")):
        try:
            m = json.loads(mpath.read_text(encoding="utf-8"))
            scenes.append(m)
        except Exception:
            continue
    return {"scenes": scenes}


@app.get("/api/scenes/{scene_id}")
def get_scene_detail(scene_id: str) -> dict[str, Any]:
    aoi_dir = _resolve_safe_scene_dir(scene_id, allow_live=False)
    manifest_p = aoi_dir / "manifest.json"
    if not manifest_p.exists():
        raise HTTPException(status_code=404, detail="Scene not found.")

    manifest = json.loads(manifest_p.read_text(encoding="utf-8"))
    change_p = aoi_dir / "change_result.json"
    targets_p = aoi_dir / "targets_result.json"

    return {
        "manifest": manifest,
        "base_url": f"/data/scenes/{aoi_dir.name}",
        "change": json.loads(change_p.read_text(encoding="utf-8")) if change_p.exists() else None,
        "targets": json.loads(targets_p.read_text(encoding="utf-8")) if targets_p.exists() else None,
    }


@app.post("/api/change/reanalyze")
def reanalyze_scene_change(req: ReanalyzeChangeRequest) -> dict[str, Any]:
    """Re-run C++20 CVA + CCL with custom operator sensitivity on an existing Sentinel-2 scene."""
    aoi_dir = _resolve_safe_scene_dir(req.scene_id, allow_live=True)

    t1_bin = aoi_dir / "t1.s2bin"
    t2_bin = aoi_dir / "t2.s2bin"
    if not t1_bin.exists() or not t2_bin.exists():
        raise HTTPException(status_code=400, detail="Sentinel-2 binary rasters missing for this scene.")

    res = run_change_analysis(
        t1_bin,
        t2_bin,
        out_dir=aoi_dir,
        z_threshold=req.z_threshold,
        min_cva=req.min_cva,
        min_area_m2=req.min_area_m2,
        radiometric_norm=req.radiometric_norm,
    )
    (aoi_dir / "change_result.json").write_text(json.dumps(res, indent=2), encoding="utf-8")
    rel_base = f"/data/{aoi_dir.parent.name}/{aoi_dir.name}"
    return {
        "change": res,
        "heatmap_url": f"{rel_base}/cva_heatmap.png?t={int(time.time() * 1000)}",
        "ndvi_diff_url": f"{rel_base}/ndvi_diff.png?t={int(time.time() * 1000)}",
    }


@app.post("/api/live/sentinel2-change")
def live_sentinel2_change(req: LiveChangeRequest) -> dict[str, Any]:
    """
    Query LIVE ESA Copernicus Sentinel-2 L2A STAC for ANY coordinate on Earth,
    fetch 5-band COG windows for T1 and T2, and execute C++20 change detection!
    """
    dlat = req.radius_km / 111.32
    dlon = req.radius_km / max(20.0, 111.32 * math.cos(math.radians(req.lat)))
    bbox = [
        round(req.lon - dlon, 5),
        round(req.lat - dlat, 5),
        round(req.lon + dlon, 5),
        round(req.lat + dlat, 5),
    ]

    try:
        s1_list = search_sentinel2_scenes(bbox, req.t1_start, req.t1_end, max_cloud=req.max_cloud)
        s2_list = search_sentinel2_scenes(bbox, req.t2_start, req.t2_end, max_cloud=req.max_cloud)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"STAC query failed: {exc}")

    if not s1_list or not s2_list:
        raise HTTPException(
            status_code=404,
            detail=f"Cloud-free Sentinel-2 pair not found (T1={len(s1_list)}, T2={len(s2_list)}). Increase max_cloud or date window.",
        )

    scene_t1, scene_t2 = pick_best_scene_pair(s1_list, s2_list)

    run_id = f"live_s2_{int(time.time())}_{uuid.uuid4().hex[:6]}"
    run_dir = LIVE_DIR / run_id
    run_dir.mkdir(parents=True, exist_ok=True)

    try:
        meta_t1 = download_sentinel2_aoi(scene_t1, bbox, run_dir / "t1")
        meta_t2 = download_sentinel2_aoi(
            scene_t2,
            bbox,
            run_dir / "t2",
            target_shape=(meta_t1["height"], meta_t1["width"]),
        )
        change_res = run_change_analysis(
            run_dir / meta_t1["s2bin"],
            run_dir / meta_t2["s2bin"],
            out_dir=run_dir,
            z_threshold=req.z_threshold,
            min_cva=req.min_cva,
            min_area_m2=req.min_area_m2,
        )
    except Exception:
        logger.exception("Live Sentinel-2 processing failed")
        raise HTTPException(status_code=500, detail="Live Sentinel-2 processing failed.")

    manifest = {
        "id": run_id,
        "name": f"Canlı AOI ({req.lat:.4f}°N, {req.lon:.4f}°E)",
        "region": "Canlı Sentinel-2 STAC Sorgusu",
        "type": "LIVE_STAC_AOI",
        "center": [req.lat, req.lon],
        "s2_bbox": bbox,
        "t1": meta_t1,
        "t2": meta_t2,
    }
    (run_dir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    (run_dir / "change_result.json").write_text(json.dumps(change_res, indent=2), encoding="utf-8")

    return {
        "manifest": manifest,
        "base_url": f"/data/live/{run_id}",
        "change": change_res,
    }


@app.post("/api/live/aerial-detect")
def live_aerial_detect(req: LiveAerialRequest) -> dict[str, Any]:
    """
    Fetch LIVE sub-meter satellite mosaic around ANY coordinate on Earth,
    run YOLO11n-OBB (DOTA) ONNX Runtime with SAHI tiling, and fuse via C++20 Rotated NMS & MGRS!
    """
    run_id = f"live_eo_{int(time.time())}_{uuid.uuid4().hex[:6]}"
    run_dir = LIVE_DIR / run_id
    run_dir.mkdir(parents=True, exist_ok=True)

    try:
        aerial_meta = fetch_highres_aerial_mosaic(
            req.lat,
            req.lon,
            run_dir / "aerial",
            zoom=max(15, min(19, req.zoom)),
            grid_tiles=4,
        )
        img_bgr = _imread_unicode(run_dir / aerial_meta["image"])
        if img_bgr is None:
            raise RuntimeError("Failed to read fetched mosaic.")
        raw_dets, onnx_ms = detector.detect_image(
            img_bgr,
            conf_threshold=req.conf_threshold,
            use_sahi_tiles=req.use_sahi,
        )
        fused = run_target_fusion(
            raw_dets,
            aerial_meta["geo_transform"],
            aerial_meta["width"],
            aerial_meta["height"],
            iou_threshold=req.iou_threshold,
            conf_threshold=req.conf_threshold,
        )
        fused["onnx_ms"] = onnx_ms
    except Exception:
        logger.exception("Live aerial detection failed")
        raise HTTPException(status_code=500, detail="Live aerial detection failed.")

    return {
        "run_id": run_id,
        "base_url": f"/data/live/{run_id}",
        "aerial": aerial_meta,
        "targets": fused,
    }


@app.post("/api/upload/detect")
async def upload_and_detect(
    file: UploadFile = File(...),
    conf_threshold: float = Form(0.22, ge=0.05, le=0.95),
    iou_threshold: float = Form(0.45, ge=0.10, le=0.90),
    anchor_lat: float = Form(39.9334, ge=-80.0, le=84.0),
    anchor_lon: float = Form(32.8597, ge=-180.0, le=180.0),
    gsd_m: float = Form(0.5, ge=0.02, le=50.0),
) -> dict[str, Any]:
    """
    Run YOLO11n-OBB + C++20 Skew-IoU Rotated NMS & MGRS Georeferencing on any user-uploaded
    real UAV/drone/satellite photo or GeoTIFF (.tif/.tiff/.png/.jpg/.webp).
    Enforces strict extension allowlist, 25 MB size cap, max dimension guard, and raw-file cleanup.
    """
    safe_name = Path(file.filename or "image.png").name
    ext = Path(safe_name).suffix.lower()
    if ext not in ALLOWED_UPLOAD_EXTS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file extension '{ext}'. Allowed: {sorted(ALLOWED_UPLOAD_EXTS)}",
        )

    run_id = f"upload_{int(time.time())}_{uuid.uuid4().hex[:6]}"
    run_dir = UPLOADS_DIR / run_id
    run_dir.mkdir(parents=True, exist_ok=True)
    raw_path = run_dir / f"raw_tmp{ext}"

    # Stream upload with strict 25 MB ceiling to prevent disk/RAM exhaustion
    written = 0
    try:
        with open(raw_path, "wb") as f:
            while True:
                chunk = await file.read(1024 * 256)
                if not chunk:
                    break
                written += len(chunk)
                if written > MAX_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="Uploaded file exceeds 25 MB limit.")
                f.write(chunk)

        geo_transform: dict[str, Any] | None = None
        is_geotiff = False

        if ext in (".tif", ".tiff"):
            try:
                with rasterio.open(raw_path) as src:
                    if src.width > 16384 or src.height > 16384:
                        raise HTTPException(status_code=400, detail="GeoTIFF dimensions exceed safe limit (16384px).")
                    arr = src.read()
                    if arr.shape[0] >= 3:
                        rgb = np.transpose(arr[:3], (1, 2, 0))
                    else:
                        rgb = np.repeat(arr[0][:, :, None], 3, axis=2)
                    if rgb.dtype != np.uint8:
                        p2, p98 = np.percentile(rgb, (2, 98))
                        rgb = np.clip((rgb.astype(np.float32) - p2) / max(1e-4, p98 - p2) * 255.0, 0, 255).astype(np.uint8)
                    img_bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
                    if src.crs is not None:
                        epsg = src.crs.to_epsg() or 4326
                        t = src.transform
                        geo_transform = {
                            "epsg": int(epsg),
                            "origin_x": float(t.c),
                            "px_w": float(t.a),
                            "rot_x": float(t.b),
                            "origin_y": float(t.f),
                            "rot_y": float(t.d),
                            "px_h": float(t.e),
                            "gsd_m": float(abs(t.a)) if epsg != 4326 else float(abs(t.a) * 111320.0),
                        }
                        is_geotiff = True
            except HTTPException:
                raise
            except Exception:
                img_bgr = _imread_unicode(raw_path)
        else:
            img_bgr = _imread_unicode(raw_path)
    finally:
        # Remove raw uploaded file immediately so only re-encoded PNG ever exists under /data
        raw_path.unlink(missing_ok=True)

    if img_bgr is None:
        raise HTTPException(status_code=400, detail="Unsupported or unreadable image format.")

    h, w = img_bgr.shape[:2]
    # Guard against oversized pixel bombs by safely downscaling to MAX_IMAGE_DIM
    if max(h, w) > MAX_IMAGE_DIM:
        scale = MAX_IMAGE_DIM / float(max(h, w))
        new_w, new_h = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
        img_bgr = cv2.resize(img_bgr, (new_w, new_h), interpolation=cv2.INTER_AREA)
        if geo_transform is not None:
            geo_transform["px_w"] /= scale
            geo_transform["px_h"] /= scale
            geo_transform["gsd_m"] /= scale
        else:
            gsd_m = gsd_m / scale
        h, w = new_h, new_w

    # Save sanitized re-encoded PNG copy
    preview_path = run_dir / "preview.png"
    _imwrite_unicode(preview_path, img_bgr)

    if geo_transform is None:
        deg_per_m_lat = 1.0 / 111320.0
        deg_per_m_lon = 1.0 / max(10000.0, 111320.0 * math.cos(math.radians(anchor_lat)))
        geo_transform = {
            "epsg": 4326,
            "origin_x": anchor_lon - (w * 0.5) * gsd_m * deg_per_m_lon,
            "px_w": gsd_m * deg_per_m_lon,
            "rot_x": 0.0,
            "origin_y": anchor_lat + (h * 0.5) * gsd_m * deg_per_m_lat,
            "rot_y": 0.0,
            "px_h": -gsd_m * deg_per_m_lat,
            "gsd_m": gsd_m,
        }

    raw_dets, onnx_ms = detector.detect_image(img_bgr, conf_threshold=conf_threshold, use_sahi_tiles=True)
    fused = run_target_fusion(
        raw_dets,
        geo_transform,
        w,
        h,
        iou_threshold=iou_threshold,
        conf_threshold=conf_threshold,
    )
    fused["onnx_ms"] = onnx_ms

    return {
        "run_id": run_id,
        "filename": safe_name,
        "is_geotiff": is_geotiff,
        "width": w,
        "height": h,
        "gsd_m": round(float(geo_transform["gsd_m"]), 4),
        "image_url": f"/data/uploads/{run_id}/preview.png",
        "targets": fused,
    }


@app.get("/api/export/geojson/{scene_id}/{kind}")
def export_geojson(scene_id: str, kind: str) -> JSONResponse:
    """Export RFC 7946 GeoJSON for QGIS / ArcGIS / NATO BMS interoperability."""
    aoi_dir = _resolve_safe_scene_dir(scene_id, allow_live=True)

    if kind == "change":
        p = aoi_dir / "change_result.json"
    elif kind == "targets":
        p = aoi_dir / "targets_result.json"
    else:
        raise HTTPException(status_code=400, detail="kind must be 'change' or 'targets'")

    if not p.exists():
        raise HTTPException(status_code=404, detail="Requested analysis not found for this scene.")

    data = json.loads(p.read_text(encoding="utf-8"))
    safe_filename = f"SatISR_{aoi_dir.name}_{kind}.geojson"
    return JSONResponse(
        content=data.get("geojson", {"type": "FeatureCollection", "features": []}),
        headers={"Content-Disposition": f'attachment; filename="{safe_filename}"'},
    )
