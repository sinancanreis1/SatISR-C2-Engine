"""
Automated defensive security verification suite for SatISR-GeoIntel backend.
Verifies:
  - CWE-22 Path Traversal rejection on /api/scenes, /api/change/reanalyze, /api/export/geojson
  - CWE-434 Disallowed file extension rejection (.html, .svg, .exe) on /api/upload/detect
  - CWE-400 File size limit enforcement (> 25 MB rejected with 413)
  - CWE-20 Pydantic coordinate / parameter bounds validation
  - CWE-942 Restricted CORS origins (wildcard disabled)
"""

from __future__ import annotations

import asyncio
from io import BytesIO
import sys
from pathlib import Path

from fastapi import HTTPException, UploadFile
from pydantic import ValidationError

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

from backend.server import (
    ALLOWED_ORIGINS,
    LiveChangeRequest,
    ReanalyzeChangeRequest,
    export_geojson,
    get_scene_detail,
    reanalyze_scene_change,
    upload_and_detect,
)


def main() -> None:
    # 1. CWE-22 Path Traversal tests
    for bad_id in ("../secret", "..\\..\\Windows", "a/b", "scene;rm", "x" * 100):
        try:
            get_scene_detail(bad_id)
            raise AssertionError(f"Path traversal not blocked on get_scene_detail: {bad_id}")
        except HTTPException as e:
            assert e.status_code == 400, f"Expected 400, got {e.status_code}"

        try:
            export_geojson(bad_id, "change")
            raise AssertionError(f"Path traversal not blocked on export_geojson: {bad_id}")
        except HTTPException as e:
            assert e.status_code == 400

        try:
            reanalyze_scene_change(ReanalyzeChangeRequest(scene_id=bad_id[:80]))
            raise AssertionError(f"Path traversal not blocked on reanalyze: {bad_id}")
        except HTTPException as e:
            assert e.status_code in (400, 404)
    print("[PASS] CWE-22 Path Traversal & Header Injection blocked across all 3 scene endpoints")

    # 2. CWE-434 Disallowed extension upload rejection
    for bad_name in ("evil.html", "payload.svg", "script.js", "dropper.exe"):
        uf = UploadFile(filename=bad_name, file=BytesIO(b"<html>test</html>"))
        try:
            asyncio.run(upload_and_detect(file=uf))
            raise AssertionError(f"Disallowed upload extension accepted: {bad_name}")
        except HTTPException as e:
            assert e.status_code == 400, f"Expected 400 for {bad_name}, got {e.status_code}"
    print("[PASS] CWE-434 Disallowed file extensions (.html/.svg/.js/.exe) rejected cleanly")

    # 3. CWE-400 Oversized upload (> 25 MB) rejected with 413
    big_uf = UploadFile(filename="huge.png", file=BytesIO(b"\x89PNG" + b"\x00" * (26 * 1024 * 1024)))
    try:
        asyncio.run(upload_and_detect(file=big_uf))
        raise AssertionError("Oversized 26MB upload should be rejected with 413")
    except HTTPException as e:
        assert e.status_code == 413, f"Expected 413, got {e.status_code}"
    print("[PASS] CWE-400 Oversized upload (>25MB) blocked with HTTP 413")

    # 4. CWE-20 Input range & date format validation
    for bad_kwargs in (
        {"lat": 95.0, "lon": 30.0},
        {"lat": 40.0, "lon": 250.0},
        {"lat": 40.0, "lon": 30.0, "radius_km": 99.0},
        {"lat": 40.0, "lon": 30.0, "t1_start": "not-a-date"},
    ):
        try:
            LiveChangeRequest(**bad_kwargs)
            raise AssertionError(f"Invalid input accepted: {bad_kwargs}")
        except ValidationError:
            pass
    print("[PASS] CWE-20 Coordinate, radius, and ISO date range validation enforced")

    # 5. CWE-942 CORS hardening
    assert "*" not in ALLOWED_ORIGINS, "Wildcard CORS origin must not be enabled"
    print(f"[PASS] CWE-942 Restricted CORS origins verified: {ALLOWED_ORIGINS}")

    # 6. Normal valid scene still works
    det = get_scene_detail("istanbul_airport_apron")
    assert det["targets"]["fused_count"] == 12
    print("[PASS] Valid real scene access unaffected (istanbul_airport_apron -> 12 targets)")
    print("ALL BACKEND SECURITY VERIFICATIONS PASSED.")


if __name__ == "__main__":
    main()
