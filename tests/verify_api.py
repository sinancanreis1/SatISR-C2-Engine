"""
End-to-end API & real-data verification script for SatISR-GeoIntel.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from fastapi.testclient import TestClient

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

from backend.server import app


def main() -> None:
    client = TestClient(app)

    # 1. Health check
    r = client.get("/api/health")
    assert r.status_code == 200, r.text
    health = r.json()
    assert health["cpp_engine_ready"] is True
    assert health["onnx_model_ready"] is True
    assert health["scenes_available"] >= 3, f"Expected >=3 preloaded scenes, got {health}"
    print(f"[PASS] /api/health -> {health}")

    # 2. Geodesy endpoint (Ankara NATO MGRS)
    r = client.get("/api/geodesy", params={"lat": 39.9334, "lon": 32.8597})
    assert r.status_code == 200
    g = r.json()
    assert g["mgrs"].startswith("36S VK"), f"Unexpected MGRS: {g}"
    print(f"[PASS] /api/geodesy -> Ankara = {g['mgrs']}")

    # 3. Scenes list & detail inspection
    r = client.get("/api/scenes")
    assert r.status_code == 200
    scenes = r.json()["scenes"]
    assert len(scenes) >= 3
    print(f"[PASS] /api/scenes -> {len(scenes)} real preloaded AOIs")

    for sc in scenes:
        sid = sc["id"]
        rd = client.get(f"/api/scenes/{sid}")
        assert rd.status_code == 200
        det = rd.json()
        hs_cnt = len(det["change"]["hotspots"])
        tgt_cnt = det["targets"]["fused_count"]
        classes = {}
        for t in det["targets"]["targets"]:
            classes[t["class_name"]] = classes.get(t["class_name"], 0) + 1
        print(
            f"  -> {sid}: S2 {det['manifest']['t1']['date']}..{det['manifest']['t2']['date']} | "
            f"{hs_cnt} change hotspots ({det['change']['processing_ms']:.2f} ms C++20) | "
            f"{tgt_cnt} OBB targets ({det['targets']['processing_ms']:.2f} ms C++20) | classes={classes}"
        )

    # 4. Reanalyze C++20 sensitivity tuning endpoint
    first_id = scenes[0]["id"]
    rr = client.post(
        "/api/change/reanalyze",
        json={"scene_id": first_id, "z_threshold": 2.6, "min_cva": 0.12, "min_area_m2": 800.0},
    )
    assert rr.status_code == 200, rr.text
    re_data = rr.json()
    print(f"[PASS] /api/change/reanalyze ({first_id}) -> {len(re_data['change']['hotspots'])} hotspots in {re_data['change']['processing_ms']:.2f} ms")

    # 5. GeoJSON export verification (RFC 7946)
    for kind in ("change", "targets"):
        rg = client.get(f"/api/export/geojson/{first_id}/{kind}")
        assert rg.status_code == 200
        gj = rg.json()
        assert gj["type"] == "FeatureCollection"
        print(f"[PASS] /api/export/geojson/{first_id}/{kind} -> {len(gj['features'])} RFC 7946 GeoJSON features")

    # 6. UI static assets
    assert client.get("/").status_code == 200
    assert client.get("/static/app.js").status_code == 200
    assert client.get("/static/style.css").status_code == 200
    print("[PASS] UI index.html, style.css, app.js served cleanly.")
    print("ALL END-TO-END API TESTS PASSED.")


if __name__ == "__main__":
    main()
