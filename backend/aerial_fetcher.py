"""
Live High-Resolution Sub-Meter Satellite/Aerial Tile Mosaic Fetcher.
Fetches real georeferenced Web Mercator imagery (Esri World Imagery, ~0.3-0.6m GSD)
for any Lat/Lon coordinate so YOLO11n-OBB can detect real aircraft, ships, vehicles & tanks.
"""

from __future__ import annotations

import json
import math
from io import BytesIO
from pathlib import Path
from typing import Any

from PIL import Image
import requests

ESRI_WORLD_IMAGERY = (
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
)
EARTH_RADIUS_M = 6378137.0
ORIGIN_SHIFT = math.pi * EARTH_RADIUS_M  # 20037508.342789244


def _latlon_to_tile_float(lat: float, lon: float, zoom: int) -> tuple[float, float]:
    n = 2.0 ** zoom
    lat_rad = math.radians(lat)
    xtile = (lon + 180.0) / 360.0 * n
    ytile = (1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n
    return xtile, ytile


def _tile_to_mercator_xy(xtile: float, ytile: float, zoom: int) -> tuple[float, float]:
    n = 2.0 ** zoom
    mx = (xtile / n) * (2.0 * ORIGIN_SHIFT) - ORIGIN_SHIFT
    my = ORIGIN_SHIFT - (ytile / n) * (2.0 * ORIGIN_SHIFT)
    return mx, my


def _mercator_to_latlon(mx: float, my: float) -> tuple[float, float]:
    lon = (mx / EARTH_RADIUS_M) * 180.0 / math.pi
    lat = (2.0 * math.atan(math.exp(my / EARTH_RADIUS_M)) - math.pi / 2.0) * 180.0 / math.pi
    return lat, lon


def fetch_highres_aerial_mosaic(
    center_lat: float,
    center_lon: float,
    out_prefix: Path,
    zoom: int = 18,
    grid_tiles: int = 4,
) -> dict[str, Any]:
    """
    Download a grid_tiles x grid_tiles (default 4x4 = 1024x1024 px) sub-meter satellite mosaic
    around (center_lat, center_lon) with exact EPSG:3857 GeoTransform & GSD.
    """
    tx_f, ty_f = _latlon_to_tile_float(center_lat, center_lon, zoom)
    half = grid_tiles // 2
    x0 = int(math.floor(tx_f)) - half
    y0 = int(math.floor(ty_f)) - half

    tile_px = 256
    width = grid_tiles * tile_px
    height = grid_tiles * tile_px
    mosaic = Image.new("RGB", (width, height))

    headers = {"User-Agent": "SatISR-GeoIntel/1.0 (Defense ISR Research Portfolio)"}
    session = requests.Session()

    for dy in range(grid_tiles):
        for dx in range(grid_tiles):
            tx = x0 + dx
            ty = y0 + dy
            url = ESRI_WORLD_IMAGERY.format(z=zoom, y=ty, x=tx)
            resp = session.get(url, headers=headers, timeout=20)
            resp.raise_for_status()
            tile_img = Image.open(BytesIO(resp.content)).convert("RGB")
            mosaic.paste(tile_img, (dx * tile_px, dy * tile_px))

    out_prefix.parent.mkdir(parents=True, exist_ok=True)
    img_path = out_prefix.parent / f"{out_prefix.name}.png"
    mosaic.save(img_path, format="PNG")

    # Exact Web Mercator (EPSG:3857) affine transform
    ul_mx, ul_my = _tile_to_mercator_xy(x0, y0, zoom)
    lr_mx, lr_my = _tile_to_mercator_xy(x0 + grid_tiles, y0 + grid_tiles, zoom)
    px_w_m = (lr_mx - ul_mx) / width
    px_h_m = (lr_my - ul_my) / height  # negative

    # True Ground Sample Distance at center latitude
    gsd_m = (156543.03392 * math.cos(math.radians(center_lat))) / (2.0 ** zoom)

    ul_lat, ul_lon = _mercator_to_latlon(ul_mx, ul_my)
    lr_lat, lr_lon = _mercator_to_latlon(lr_mx, lr_my)

    geo_transform = {
        "epsg": 3857,
        "origin_x": ul_mx,
        "px_w": px_w_m,
        "rot_x": 0.0,
        "origin_y": ul_my,
        "rot_y": 0.0,
        "px_h": px_h_m,
        "gsd_m": round(gsd_m, 4),
    }

    meta = {
        "source": "Esri World Imagery (Sub-Meter High-Res Satellite)",
        "zoom": zoom,
        "width": width,
        "height": height,
        "center": {"lat": center_lat, "lon": center_lon},
        "gsd_m": round(gsd_m, 4),
        "geo_transform": geo_transform,
        "bounds_wgs84": [[min(ul_lat, lr_lat), min(ul_lon, lr_lon)], [max(ul_lat, lr_lat), max(ul_lon, lr_lon)]],
        "image": img_path.name,
    }
    meta_path = out_prefix.parent / f"{out_prefix.name}_meta.json"
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return meta
