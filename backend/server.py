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
import math
import shutil
import time
import uuid
from pathlib import Path
from typing import Any

import cv2
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
import numpy as np
from pydantic import BaseModel
import rasterio

from backend.aerial_fetcher import fetch_highres_aerial_mosaic
from backend.cpp_bridge import (
    ENGINE_EXE,
    run_change_analysis,
    run_geodesy,
    run_target_fusion,
)
from backend.detector_onnx import AerialOBBDetector, DEFAULT_MODEL_PATH
from backend.sentinel_fetcher import download_sentinel2_aoi, search_sentinel2_scenes

PROJECT_ROOT = Path(__file__).resolve().parent.parent
SCENES_DIR = PROJECT_ROOT / "data" / "scenes"
UPLOADS_DIR = PROJECT_ROOT / "data" / "uploads"
LIVE_DIR = PROJECT_ROOT / "data" / "live"
UI_DIR = PROJECT_ROOT / "ui"
FRONTEND_DIST = PROJECT_ROOT / "frontend" / "dist"

for d in (SCENES_DIR, UPLOADS_DIR, LIVE_DIR):
    d.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="SatISR-GeoIntel C2 API", version="2.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

detector = AerialOBBDetector(DEFAULT_MODEL_PATH)

app.mount("/data", StaticFiles(directory=str(PROJECT_ROOT / "data")), name="data")
if (FRONTEND_DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST / "assets")), name="assets")
if UI_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(UI_DIR)), name="static")


class LiveChangeRequest(BaseModel):
    lat: float
    lon: float
    radius_km: float = 2.2
    t1_start: str = "2023-05-01"
    t1_end: str = "2023-10-30"
    t2_start: str = "2025-05-01"
    t2_end: str = "2025-10-30"
    max_cloud: float = 20.0
    z_threshold: float = 2.3
    min_cva: float = 0.11
    min_area_m2: float = 600.0


class ReanalyzeChangeRequest(BaseModel):
    scene_id: str
    z_threshold: float = 2.3
    min_cva: float = 0.11
    min_area_m2: float = 600.0
    radiometric_norm: bool = True


class LiveAerialRequest(BaseModel):
    lat: float
    lon: float
    zoom: int = 17
    conf_threshold: float = 0.22
    iou_threshold: float = 0.45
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
def api_geodesy(lat: float, lon: float) -> dict[str, Any]:
    try:
        return run_geodesy(lat, lon)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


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
    aoi_dir = SCENES_DIR / scene_id
    manifest_p = aoi_dir / "manifest.json"
    if not manifest_p.exists():
        raise HTTPException(status_code=404, detail=f"Scene '{scene_id}' not found")

    manifest = json.loads(manifest_p.read_text(encoding="utf-8"))
    change_p = aoi_dir / "change_result.json"
    targets_p = aoi_dir / "targets_result.json"

    return {
        "manifest": manifest,
        "base_url": f"/data/scenes/{scene_id}",
        "change": json.loads(change_p.read_text(encoding="utf-8")) if change_p.exists() else None,
        "targets": json.loads(targets_p.read_text(encoding="utf-8")) if targets_p.exists() else None,
    }


@app.post("/api/change/reanalyze")
def reanalyze_scene_change(req: ReanalyzeChangeRequest) -> dict[str, Any]:
    """Re-run C++20 CVA + CCL with custom operator sensitivity on an existing Sentinel-2 scene."""
    # Support both preloaded scenes and live runs
    aoi_dir = SCENES_DIR / req.scene_id
    if not aoi_dir.exists():
        aoi_dir = LIVE_DIR / req.scene_id
    if not aoi_dir.exists():
        raise HTTPException(status_code=404, detail=f"Scene '{req.scene_id}' not found")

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

    scene_t1 = sorted(s1_list, key=lambda s: s["cloud_cover"])[0]
    scene_t2 = sorted(s2_list, key=lambda s: s["cloud_cover"])[0]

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
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Live Sentinel-2 processing failed: {exc}")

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
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Live aerial detection failed: {exc}")

    return {
        "run_id": run_id,
        "base_url": f"/data/live/{run_id}",
        "aerial": aerial_meta,
        "targets": fused,
    }


@app.post("/api/upload/detect")
async def upload_and_detect(
    file: UploadFile = File(...),
    conf_threshold: float = Form(0.22),
    iou_threshold: float = Form(0.45),
    anchor_lat: float = Form(39.9334),
    anchor_lon: float = Form(32.8597),
    gsd_m: float = Form(0.5),
) -> dict[str, Any]:
    """
    Run YOLO11n-OBB + C++20 Skew-IoU Rotated NMS & MGRS Georeferencing on any user-uploaded
    real UAV/drone/satellite photo or GeoTIFF (.tif/.tiff/.png/.jpg).
    """
    run_id = f"upload_{int(time.time())}_{uuid.uuid4().hex[:6]}"
    run_dir = UPLOADS_DIR / run_id
    run_dir.mkdir(parents=True, exist_ok=True)

    ext = Path(file.filename or "image.png").suffix.lower() or ".png"
    raw_path = run_dir / f"input{ext}"
    with open(raw_path, "wb") as f:
        shutil.copyfileobj(file.file, f)

    geo_transform: dict[str, Any] | None = None
    is_geotiff = False

    if ext in (".tif", ".tiff"):
        try:
            with rasterio.open(raw_path) as src:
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
        except Exception:
            img_bgr = _imread_unicode(raw_path)
    else:
        img_bgr = _imread_unicode(raw_path)

    if img_bgr is None:
        raise HTTPException(status_code=400, detail="Unsupported or unreadable image format.")

    h, w = img_bgr.shape[:2]
    # Save web-displayable PNG copy
    preview_path = run_dir / "preview.png"
    _imwrite_unicode(preview_path, img_bgr)

    if geo_transform is None:
        # Synthesize local WGS84 geotransform anchored at user-specified coordinate + GSD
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
        "filename": file.filename,
        "is_geotiff": is_geotiff,
        "width": w,
        "height": h,
        "gsd_m": geo_transform["gsd_m"],
        "image_url": f"/data/uploads/{run_id}/preview.png",
        "targets": fused,
    }


@app.get("/api/export/geojson/{scene_id}/{kind}")
def export_geojson(scene_id: str, kind: str) -> JSONResponse:
    """Export RFC 7946 GeoJSON for QGIS / ArcGIS / NATO BMS interoperability."""
    aoi_dir = SCENES_DIR / scene_id
    if not aoi_dir.exists():
        aoi_dir = LIVE_DIR / scene_id
    if not aoi_dir.exists():
        raise HTTPException(status_code=404, detail="Scene not found")

    if kind == "change":
        p = aoi_dir / "change_result.json"
    elif kind == "targets":
        p = aoi_dir / "targets_result.json"
    else:
        raise HTTPException(status_code=400, detail="kind must be 'change' or 'targets'")

    if not p.exists():
        raise HTTPException(status_code=404, detail=f"{kind} analysis not found for {scene_id}")

    data = json.loads(p.read_text(encoding="utf-8"))
    return JSONResponse(
        content=data.get("geojson", {"type": "FeatureCollection", "features": []}),
        headers={"Content-Disposition": f'attachment; filename="SatISR_{scene_id}_{kind}.geojson"'},
    )
