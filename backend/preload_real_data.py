"""
Preloads REAL external defense-relevant ISR datasets & ONNX model:
  1. Real YOLO11n-OBB (DOTA v1.0) aerial target detection ONNX model (~11 MB) from Hugging Face
  2. Real ESA Copernicus Sentinel-2 L2A two-date multispectral scenes (B02/B03/B04/B08/B11)
     via Element84 Earth Search STAC API for Turkish strategic AOIs
  3. Real sub-meter georeferenced satellite mosaics (Esri World Imagery) for Turkish airbase/port AOIs
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
import requests

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

from backend.aerial_fetcher import fetch_highres_aerial_mosaic
from backend.cpp_bridge import run_change_analysis, run_target_fusion
from backend.detector_onnx import AerialOBBDetector
from backend.sentinel_fetcher import download_sentinel2_aoi, search_sentinel2_scenes
import cv2
import numpy as np


def _imread_unicode(path: Path) -> np.ndarray:
    data = np.frombuffer(path.read_bytes(), dtype=np.uint8)
    img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if img is None:
        raise RuntimeError(f"Failed to decode image: {path}")
    return img

MODELS_DIR = PROJECT_ROOT / "models"
SCENES_DIR = PROJECT_ROOT / "data" / "scenes"

MODEL_URLS = [
    ("yolo11n-obb.onnx", "https://huggingface.co/unileon-robotics/YOLO11-ONNX/resolve/main/yolo11n-obb.onnx"),
    ("yolov8n-obb.onnx", "https://huggingface.co/unileon-robotics/YOLO8-ONNX/resolve/main/yolov8n-obb.onnx"),
]

# Real Turkish Strategic & Industrial AOIs (Sentinel-2 Change Detection + Sub-Meter Target Detection)
PRESET_AOIS = [
    {
        "id": "izmir_aliaga_port",
        "name": "İzmir Aliağa Liman & Petrokimya Kompleksi",
        "region": "Ege / Türkiye",
        "type": "MARITIME_ENERGY_HUB",
        "center": [38.8035, 26.9420],
        # [min_lon, min_lat, max_lon, max_lat] (~4.5 km x 4.5 km Sentinel-2 AOI)
        "s2_bbox": [26.912, 38.782, 26.972, 38.824],
        "t1_range": ("2023-06-01", "2023-09-30"),
        "t2_range": ("2025-06-01", "2025-09-30"),
        "aerial_center": [38.7985, 26.9375],  # Nemrut Bay container/tanker terminals & storage tanks
        "aerial_zoom": 17,
    },
    {
        "id": "istanbul_airport_apron",
        "name": "İstanbul Havalimanı Apron & Pist Kompleksi",
        "region": "Marmara / Türkiye",
        "type": "AIRBASE_AVIATION_HUB",
        "center": [41.2615, 28.7420],
        "s2_bbox": [28.705, 41.238, 28.778, 41.288],
        "t1_range": ("2022-06-01", "2022-09-30"),
        "t2_range": ("2025-06-01", "2025-09-30"),
        "aerial_center": [41.2588, 28.7425],  # Main terminal apron full of real aircraft
        "aerial_zoom": 17,
    },
    {
        "id": "sakarya_karasu_bmc_corridor",
        "name": "Sakarya Karasu Liman & Savunma Sanayii Koridoru",
        "region": "Sakarya / Türkiye (BMC Tesis Bölgesi)",
        "type": "DEFENSE_INDUSTRIAL_CORRIDOR",
        "center": [41.1060, 30.6920],
        "s2_bbox": [30.655, 41.084, 30.735, 41.130],
        "t1_range": ("2022-06-01", "2022-09-30"),
        "t2_range": ("2025-06-01", "2025-09-30"),
        "aerial_center": [41.1210, 30.6885],  # Karasu Port piers, vessels & logistics yard
        "aerial_zoom": 18,
    },
]


def download_obb_model() -> Path:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    target = MODELS_DIR / "yolo11n-obb.onnx"
    if target.exists() and target.stat().st_size > 1_000_000:
        print(f"[OK] Model already cached: {target} ({target.stat().st_size / 1e6:.2f} MB)")
        return target

    for fname, url in MODEL_URLS:
        print(f"[DL] Downloading real DOTA OBB model: {url}")
        try:
            with requests.get(url, stream=True, timeout=60, allow_redirects=True) as r:
                r.raise_for_status()
                out_p = MODELS_DIR / fname
                with open(out_p, "wb") as f:
                    for chunk in r.iter_content(chunk_size=1024 * 256):
                        if chunk:
                            f.write(chunk)
                size_mb = out_p.stat().st_size / 1e6
                print(f"[OK] Saved {out_p.name} ({size_mb:.2f} MB)")
                if fname != "yolo11n-obb.onnx" and not target.exists():
                    out_p.replace(target)
                return target
        except Exception as exc:
            print(f"[WARN] Failed {url}: {exc}")

    raise RuntimeError("Could not download any DOTA OBB ONNX model.")


def preload_preset(preset: dict, detector: AerialOBBDetector) -> dict:
    aoi_dir = SCENES_DIR / preset["id"]
    aoi_dir.mkdir(parents=True, exist_ok=True)
    print(f"\n=== Preloading REAL data for AOI: {preset['name']} ===")

    # 1. Reuse cached Sentinel-2 scenes if already downloaded, else query STAC
    t1_meta_p = aoi_dir / "t1_meta.json"
    t2_meta_p = aoi_dir / "t2_meta.json"
    if t1_meta_p.exists() and t2_meta_p.exists() and (aoi_dir / "t1.s2bin").exists() and (aoi_dir / "t2.s2bin").exists():
        meta_t1 = json.loads(t1_meta_p.read_text(encoding="utf-8"))
        meta_t2 = json.loads(t2_meta_p.read_text(encoding="utf-8"))
        print(f"  [CACHE] Sentinel-2 T1={meta_t1['date']} ({meta_t1['scene_id']}), T2={meta_t2['date']} ({meta_t2['scene_id']})")
    else:
        s1_list = search_sentinel2_scenes(preset["s2_bbox"], preset["t1_range"][0], preset["t1_range"][1], max_cloud=15.0)
        s2_list = search_sentinel2_scenes(preset["s2_bbox"], preset["t2_range"][0], preset["t2_range"][1], max_cloud=15.0)
        if not s1_list:
            s1_list = search_sentinel2_scenes(preset["s2_bbox"], preset["t1_range"][0], preset["t1_range"][1], max_cloud=35.0)
        if not s2_list:
            s2_list = search_sentinel2_scenes(preset["s2_bbox"], preset["t2_range"][0], preset["t2_range"][1], max_cloud=35.0)
        if not s1_list or not s2_list:
            raise RuntimeError(f"No Sentinel-2 scenes found for {preset['id']}")

        scene_t1 = sorted(s1_list, key=lambda s: s["cloud_cover"])[0]
        scene_t2 = sorted(s2_list, key=lambda s: s["cloud_cover"])[0]
        print(f"  [S2-T1] {scene_t1['id']} | {scene_t1['date']} | cloud={scene_t1['cloud_cover']}%")
        print(f"  [S2-T2] {scene_t2['id']} | {scene_t2['date']} | cloud={scene_t2['cloud_cover']}%")

        meta_t1 = download_sentinel2_aoi(scene_t1, preset["s2_bbox"], aoi_dir / "t1")
        meta_t2 = download_sentinel2_aoi(
            scene_t2,
            preset["s2_bbox"],
            aoi_dir / "t2",
            target_shape=(meta_t1["height"], meta_t1["width"]),
        )

    # 2. Run C++20 Multi-Temporal Change Detection
    change_res = run_change_analysis(
        aoi_dir / meta_t1["s2bin"],
        aoi_dir / meta_t2["s2bin"],
        out_dir=aoi_dir,
        z_threshold=2.3,
        min_cva=0.11,
        min_area_m2=600.0,
    )
    (aoi_dir / "change_result.json").write_text(json.dumps(change_res, indent=2), encoding="utf-8")
    print(
        f"  [C++20 CVA] {len(change_res['hotspots'])} hotspots | "
        f"changed={change_res['stats']['changed_percent']:.2f}% | "
        f"time={change_res['processing_ms']:.2f} ms"
    )

    # 3. Reuse cached real sub-meter aerial/satellite mosaic or fetch live
    aerial_meta_p = aoi_dir / "aerial_meta.json"
    if aerial_meta_p.exists() and (aoi_dir / "aerial.png").exists():
        aerial_meta = json.loads(aerial_meta_p.read_text(encoding="utf-8"))
        print(f"  [CACHE] Aerial mosaic {aerial_meta['width']}x{aerial_meta['height']} GSD={aerial_meta['gsd_m']}m")
    else:
        aerial_meta = fetch_highres_aerial_mosaic(
            preset["aerial_center"][0],
            preset["aerial_center"][1],
            aoi_dir / "aerial",
            zoom=preset["aerial_zoom"],
            grid_tiles=4,
        )
    img_bgr = _imread_unicode(aoi_dir / aerial_meta["image"])
    raw_dets, onnx_ms = detector.detect_image(img_bgr, conf_threshold=0.22, use_sahi_tiles=True)
    fused = run_target_fusion(
        raw_dets,
        aerial_meta["geo_transform"],
        aerial_meta["width"],
        aerial_meta["height"],
        iou_threshold=0.45,
        conf_threshold=0.22,
    )
    fused["onnx_ms"] = onnx_ms
    (aoi_dir / "targets_result.json").write_text(json.dumps(fused, indent=2), encoding="utf-8")
    print(
        f"  [YOLO11-OBB + C++20] raw={fused['raw_count']} -> fused={fused['fused_count']} targets | "
        f"ONNX={onnx_ms:.1f} ms | C++20={fused['processing_ms']:.2f} ms"
    )

    manifest = {
        "id": preset["id"],
        "name": preset["name"],
        "region": preset["region"],
        "type": preset["type"],
        "center": preset["center"],
        "s2_bbox": preset["s2_bbox"],
        "t1": meta_t1,
        "t2": meta_t2,
        "aerial": aerial_meta,
        "summary": {
            "hotspot_count": len(change_res["hotspots"]),
            "changed_area_m2": change_res["stats"]["changed_area_m2"],
            "target_count": fused["fused_count"],
        },
    }
    (aoi_dir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def main() -> None:
    model_path = download_obb_model()
    detector = AerialOBBDetector(model_path)
    manifests = []
    for preset in PRESET_AOIS:
        try:
            manifests.append(preload_preset(preset, detector))
        except Exception as exc:
            print(f"[ERROR] Preset {preset['id']} failed: {exc}")

    SCENES_DIR.mkdir(parents=True, exist_ok=True)
    (SCENES_DIR / "index.json").write_text(json.dumps(manifests, indent=2), encoding="utf-8")
    print(f"\n[DONE] Preloaded {len(manifests)}/{len(PRESET_AOIS)} real ISR scenes.")


if __name__ == "__main__":
    main()
