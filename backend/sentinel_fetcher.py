"""
Live ESA Copernicus Sentinel-2 L2A STAC Fetcher (Element84 Earth Search v1 - No API Key).
Performs Cloud-Optimized GeoTIFF (COG) windowed HTTP reads for 5 spectral bands:
  B02 (Blue 10m), B03 (Green 10m), B04 (Red 10m), B08 (NIR 10m), B11 (SWIR 20m->10m).
"""

from __future__ import annotations

import json
import os
import shutil
import tempfile
from pathlib import Path
from typing import Any

import certifi
import cv2
import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.windows import from_bounds
import requests

from backend.cpp_bridge import write_s2bin

STAC_SEARCH_URL = "https://earth-search.aws.element84.com/v1/search"


def _ensure_ascii_gdal_env() -> dict[str, str]:
    """
    Copy GDAL/PROJ data & CA bundle to an ASCII temp directory on Windows so GDAL/libcurl
    never crashes when the workspace path contains non-ASCII characters (e.g., Turkish İ).
    """
    base = Path(tempfile.gettempdir()) / "satisr_gdal_ascii"
    base.mkdir(parents=True, exist_ok=True)

    ca_dst = base / "cacert.pem"
    if not ca_dst.exists():
        shutil.copy2(certifi.where(), ca_dst)

    rio_dir = Path(rasterio.__file__).resolve().parent
    gdal_dst = base / "gdal_data"
    proj_dst = base / "proj_data"
    if (rio_dir / "gdal_data").exists() and not gdal_dst.exists():
        shutil.copytree(rio_dir / "gdal_data", gdal_dst)
    if (rio_dir / "proj_data").exists() and not proj_dst.exists():
        shutil.copytree(rio_dir / "proj_data", proj_dst)

    os.environ["CURL_CA_BUNDLE"] = str(ca_dst)
    os.environ["GDAL_CURL_CA_BUNDLE"] = str(ca_dst)
    os.environ["PROJ_CURL_CA_BUNDLE"] = str(ca_dst)
    os.environ["SSL_CERT_FILE"] = str(ca_dst)
    if gdal_dst.exists():
        os.environ["GDAL_DATA"] = str(gdal_dst)
    if proj_dst.exists():
        os.environ["PROJ_DATA"] = str(proj_dst)
        os.environ["PROJ_LIB"] = str(proj_dst)

    return {
        "CURL_CA_BUNDLE": str(ca_dst),
        "GDAL_CURL_CA_BUNDLE": str(ca_dst),
        "PROJ_CURL_CA_BUNDLE": str(ca_dst),
        "GDAL_DATA": str(gdal_dst),
        "PROJ_DATA": str(proj_dst),
        "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
        "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif,.tiff",
        "GDAL_HTTP_TIMEOUT": "30",
        "GDAL_HTTP_MAX_RETRY": "3",
        "GDAL_HTTP_MULTIRANGE": "YES",
    }


def _imwrite_unicode(path: Path, img: np.ndarray) -> None:
    ok, buf = cv2.imencode(path.suffix or ".png", img)
    if not ok:
        raise RuntimeError(f"Failed to encode image: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(buf.tobytes())


def _bbox_overlap_ratio(aoi_bbox: list[float], scene_bbox: list[float] | None) -> float:
    if not scene_bbox or len(scene_bbox) < 4:
        return 1.0
    ix1 = max(aoi_bbox[0], scene_bbox[0])
    iy1 = max(aoi_bbox[1], scene_bbox[1])
    ix2 = min(aoi_bbox[2], scene_bbox[2])
    iy2 = min(aoi_bbox[3], scene_bbox[3])
    if ix2 <= ix1 or iy2 <= iy1:
        return 0.0
    aoi_area = max(1e-12, (aoi_bbox[2] - aoi_bbox[0]) * (aoi_bbox[3] - aoi_bbox[1]))
    return min(1.0, ((ix2 - ix1) * (iy2 - iy1)) / aoi_area)


def pick_best_scene_pair(
    s1_list: list[dict[str, Any]],
    s2_list: list[dict[str, Any]],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """
    Choose the highest-coverage, lowest-cloud T1 & T2 pair, strongly preferring
    full AOI footprint coverage (>=95%) and matching MGRS tile so UTM zone boundaries
    never clip the AOI into a narrow strip.
    """
    full1 = [s for s in s1_list if s.get("aoi_coverage", 1.0) >= 0.95] or s1_list
    full2 = [s for s in s2_list if s.get("aoi_coverage", 1.0) >= 0.95] or s2_list

    # Prefer matching MGRS tiles between T1 and T2
    tiles1 = {s["mgrs_tile"] for s in full1 if s.get("mgrs_tile")}
    tiles2 = {s["mgrs_tile"] for s in full2 if s.get("mgrs_tile")}
    common_tiles = tiles1 & tiles2

    if common_tiles:
        best_pair: tuple[dict[str, Any], dict[str, Any]] | None = None
        best_score = float("inf")
        for tile in common_tiles:
            c1 = sorted(
                [s for s in full1 if s["mgrs_tile"] == tile],
                key=lambda s: (-s.get("aoi_coverage", 1.0), s["cloud_cover"]),
            )[0]
            c2 = sorted(
                [s for s in full2 if s["mgrs_tile"] == tile],
                key=lambda s: (-s.get("aoi_coverage", 1.0), s["cloud_cover"]),
            )[0]
            score = (c1["cloud_cover"] + c2["cloud_cover"]) - 200.0 * (
                c1.get("aoi_coverage", 1.0) + c2.get("aoi_coverage", 1.0)
            )
            if score < best_score:
                best_score = score
                best_pair = (c1, c2)
        if best_pair is not None:
            return best_pair

    b1 = sorted(full1, key=lambda s: (-s.get("aoi_coverage", 1.0), s["cloud_cover"]))[0]
    b2 = sorted(full2, key=lambda s: (-s.get("aoi_coverage", 1.0), s["cloud_cover"]))[0]
    return b1, b2


def _native_utm_zone(lon: float) -> int:
    return max(1, min(60, int(((lon + 180.0) // 6.0) + 1)))


def search_sentinel2_scenes(
    bbox_wgs84: list[float],
    date_start: str,
    date_end: str,
    max_cloud: float = 20.0,
    limit: int = 24,
) -> list[dict[str, Any]]:
    """
    Search real Sentinel-2 L2A scenes on AWS Earth Search STAC API.
    Filters to the AOI center's native UTM zone first so tilted adjacent-zone tiles
    never clip the AOI into a narrow strip at UTM zone boundaries (e.g. 30°E in Turkey).
    """
    center_lon = 0.5 * (bbox_wgs84[0] + bbox_wgs84[2])
    native_zone = _native_utm_zone(center_lon)

    def _query(with_zone_filter: bool) -> list[dict[str, Any]]:
        q: dict[str, Any] = {"eo:cloud_cover": {"lt": max_cloud}}
        if with_zone_filter:
            q["mgrs:utm_zone"] = {"eq": native_zone}
        payload = {
            "collections": ["sentinel-2-l2a"],
            "bbox": bbox_wgs84,
            "datetime": f"{date_start}T00:00:00Z/{date_end}T23:59:59Z",
            "query": q,
            "limit": limit,
            "sortby": [{"field": "properties.datetime", "direction": "desc"}],
        }
        resp = requests.post(STAC_SEARCH_URL, json=payload, timeout=30)
        resp.raise_for_status()
        return resp.json().get("features", [])

    features = _query(with_zone_filter=True)
    if not features:
        features = _query(with_zone_filter=False)

    scenes: list[dict[str, Any]] = []
    for feat in features:
        props = feat.get("properties", {})
        assets = feat.get("assets", {})
        req = ["blue", "green", "red", "nir", "swir16"]
        if not all(
            k in assets
            and isinstance(assets[k].get("href"), str)
            and assets[k]["href"].startswith("https://")
            for k in req
        ):
            continue
        cov = _bbox_overlap_ratio(bbox_wgs84, feat.get("bbox"))
        scenes.append(
            {
                "id": feat.get("id", ""),
                "datetime": props.get("datetime", ""),
                "date": str(props.get("datetime", ""))[:10],
                "cloud_cover": round(float(props.get("eo:cloud_cover", 0.0)), 2),
                "platform": props.get("platform", "sentinel-2"),
                "sun_elevation": round(float(props.get("view:sun_elevation", 0.0)), 2),
                "mgrs_tile": f"{props.get('mgrs:utm_zone', '')}{props.get('mgrs:latitude_band', '')}{props.get('mgrs:grid_square', '')}",
                "processing_baseline": props.get("s2:processing_baseline", "04.00"),
                "aoi_coverage": round(cov, 4),
                "assets": {k: assets[k]["href"] for k in req},
            }
        )
    return scenes


def _stretch_u8(arr: np.ndarray, p_low: float = 2.0, p_high: float = 98.5) -> np.ndarray:
    valid = arr[arr > 0.001]
    if valid.size < 16:
        return np.clip(arr * 255.0, 0, 255).astype(np.uint8)
    lo = float(np.percentile(valid, p_low))
    hi = float(np.percentile(valid, p_high))
    if hi - lo < 1e-4:
        hi = lo + 0.1
    scaled = np.clip((arr - lo) / (hi - lo), 0.0, 1.0)
    # Mild gamma boost for crisp satellite contrast
    scaled = np.power(scaled, 0.85)
    return (scaled * 255.0).astype(np.uint8)


def _scale_s2_reflectance(raw_band: np.ndarray, processing_baseline: str) -> np.ndarray:
    """Convert Sentinel-2 L2A uint16 DN to physical surface reflectance [0..1]."""
    arr = raw_band.astype(np.float32)
    nodata = arr <= 0
    try:
        pb = float(processing_baseline)
    except (ValueError, TypeError):
        pb = 4.0
    # Sentinel-2 PB >= 04.00 introduces a +1000 BOA_ADD_OFFSET
    if pb >= 4.0:
        refl = np.clip((arr - 1000.0) / 10000.0, 0.0, 1.5)
    else:
        refl = np.clip(arr / 10000.0, 0.0, 1.5)
    refl[nodata] = 0.0
    return refl


def _render_spectral_views(bands_f32: np.ndarray, out_prefix: Path) -> dict[str, str]:
    """Generate True Color RGB, False Color IR (NIR-R-G), NDVI, and NDBI PNG previews."""
    b2, b3, b4, b8, b11 = bands_f32[0], bands_f32[1], bands_f32[2], bands_f32[3], bands_f32[4]

    # True Color RGB (B04, B03, B02) -> OpenCV BGR
    rgb = np.stack([_stretch_u8(b2), _stretch_u8(b3), _stretch_u8(b4)], axis=-1)
    rgb_path = out_prefix.parent / f"{out_prefix.name}_rgb.png"
    _imwrite_unicode(rgb_path, rgb)

    # False Color Infrared (NIR=R, Red=G, Green=B) -> exposes vegetation vs concrete/camouflage
    fcir = np.stack([_stretch_u8(b3), _stretch_u8(b4), _stretch_u8(b8)], axis=-1)
    fcir_path = out_prefix.parent / f"{out_prefix.name}_fcir.png"
    _imwrite_unicode(fcir_path, fcir)

    # NDVI visualization
    ndvi = (b8 - b4) / np.maximum(b8 + b4, 1e-5)
    ndvi_u8 = np.clip((ndvi + 0.2) / 1.0 * 255.0, 0, 255).astype(np.uint8)
    ndvi_col = cv2.applyColorMap(ndvi_u8, cv2.COLORMAP_VIRIDIS)
    ndvi_path = out_prefix.parent / f"{out_prefix.name}_ndvi.png"
    _imwrite_unicode(ndvi_path, ndvi_col)

    # NDBI visualization (built-up / concrete / bare metal / earthworks)
    ndbi = (b11 - b8) / np.maximum(b11 + b8, 1e-5)
    ndbi_u8 = np.clip((ndbi + 0.5) / 1.0 * 255.0, 0, 255).astype(np.uint8)
    ndbi_col = cv2.applyColorMap(ndbi_u8, cv2.COLORMAP_MAGMA)
    ndbi_path = out_prefix.parent / f"{out_prefix.name}_ndbi.png"
    _imwrite_unicode(ndbi_path, ndbi_col)

    return {
        "rgb": rgb_path.name,
        "fcir": fcir_path.name,
        "ndvi": ndvi_path.name,
        "ndbi": ndbi_path.name,
    }


def download_sentinel2_aoi(
    scene: dict[str, Any],
    bbox_wgs84: list[float],
    out_prefix: Path,
    target_shape: tuple[int, int] | None = None,
) -> dict[str, Any]:
    """
    Download only the cropped AOI window of 5 real Sentinel-2 L2A bands via COG HTTP range reads.
    bbox_wgs84: [min_lon, min_lat, max_lon, max_lat]
    """
    assets = scene["assets"]
    pb = str(scene.get("processing_baseline", "04.00"))
    band_keys = ["blue", "green", "red", "nir", "swir16"]

    env_opts = _ensure_ascii_gdal_env()

    with rasterio.Env(**env_opts):
        # Open Red (10m) first to establish exact UTM window & GeoTransform
        with rasterio.open(assets["red"]) as src_ref:
            crs_epsg = src_ref.crs.to_epsg() or 4326
            to_utm = Transformer.from_crs("EPSG:4326", src_ref.crs, always_xy=True)
            to_wgs = Transformer.from_crs(src_ref.crs, "EPSG:4326", always_xy=True)

            minx, miny = to_utm.transform(bbox_wgs84[0], bbox_wgs84[1])
            maxx, maxy = to_utm.transform(bbox_wgs84[2], bbox_wgs84[3])

            win_ref = from_bounds(minx, miny, maxx, maxy, src_ref.transform).round_offsets().round_lengths()
            # Clamp to raster bounds
            win_ref = win_ref.intersection(rasterio.windows.Window(0, 0, src_ref.width, src_ref.height))
            if win_ref.width < 16 or win_ref.height < 16:
                raise RuntimeError("AOI does not adequately overlap Sentinel-2 scene footprint.")

            if target_shape is not None:
                out_h, out_w = target_shape
            else:
                out_h = int(min(win_ref.height, 640))
                out_w = int(min(win_ref.width, 640))

            win_transform = src_ref.window_transform(win_ref)
            # Adjust transform if downsampled to out_w x out_h
            scale_x = float(win_ref.width) / float(out_w)
            scale_y = float(win_ref.height) / float(out_h)
            adj_px_w = win_transform.a * scale_x
            adj_px_h = win_transform.e * scale_y

            # Compute exact WGS84 corner bounds of the cropped UTM raster
            ul_lon, ul_lat = to_wgs.transform(win_transform.c, win_transform.f)
            lr_lon, lr_lat = to_wgs.transform(
                win_transform.c + adj_px_w * out_w,
                win_transform.f + adj_px_h * out_h,
            )

            geo_transform = {
                "epsg": int(crs_epsg),
                "origin_x": float(win_transform.c),
                "px_w": float(adj_px_w),
                "rot_x": float(win_transform.b),
                "origin_y": float(win_transform.f),
                "rot_y": float(win_transform.d),
                "px_h": float(adj_px_h),
                "gsd_m": float(abs(adj_px_w)),
            }

            red_raw = src_ref.read(1, window=win_ref, out_shape=(out_h, out_w), resampling=Resampling.bilinear)

        bands_list = [None] * 5
        bands_list[2] = _scale_s2_reflectance(red_raw, pb)

        for idx, bkey in enumerate(band_keys):
            if idx == 2:
                continue
            with rasterio.open(assets[bkey]) as src_b:
                win_b = from_bounds(minx, miny, maxx, maxy, src_b.transform)
                raw_b = src_b.read(1, window=win_b, out_shape=(out_h, out_w), resampling=Resampling.bilinear)
                bands_list[idx] = _scale_s2_reflectance(raw_b, pb)

    stacked = np.stack(bands_list, axis=0).astype(np.float32)
    s2bin_path = out_prefix.parent / f"{out_prefix.name}.s2bin"
    write_s2bin(s2bin_path, stacked, geo_transform)
    views = _render_spectral_views(stacked, out_prefix)

    meta = {
        "scene_id": scene["id"],
        "datetime": scene["datetime"],
        "date": scene["date"],
        "platform": scene["platform"],
        "cloud_cover": scene["cloud_cover"],
        "sun_elevation": scene["sun_elevation"],
        "mgrs_tile": scene["mgrs_tile"],
        "width": out_w,
        "height": out_h,
        "geo_transform": geo_transform,
        "bounds_wgs84": [[min(ul_lat, lr_lat), min(ul_lon, lr_lon)], [max(ul_lat, lr_lat), max(ul_lon, lr_lon)]],
        "s2bin": s2bin_path.name,
        "views": views,
    }
    meta_path = out_prefix.parent / f"{out_prefix.name}_meta.json"
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return meta
