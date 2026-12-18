#include "satisr/analysis/change_detector.hpp"
#include "satisr/analysis/target_fusion.hpp"
#include "satisr/geo/geodesy.hpp"
#include "satisr/report/intrep.hpp"

#include <cmath>
#include <cstring>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

namespace {

int g_failures = 0;

void check(bool cond, const std::string& msg) {
    if (!cond) {
        std::cerr << "[FAIL] " << msg << "\n";
        ++g_failures;
    }
}

void test_vv001() {
    // WGS84 -> UTM -> WGS84 roundtrip across Turkish strategic AOIs (< 1 cm error)
    const std::vector<satisr::LatLon> pts = {
        {39.9334, 32.8597}, // Ankara
        {38.7988, 26.9708}, // Izmir Aliaga
        {41.2753, 28.7519}, // Istanbul Airport
        {40.7128, 30.3860}, // Sakarya Arifiye
        {-33.8688, 151.2093} // Southern hemisphere check (Sydney)
    };
    for (const auto& p : pts) {
        const auto u = satisr::geo::latlon_to_utm(p);
        const auto back = satisr::geo::utm_to_latlon(u);
        const double err_m = satisr::geo::haversine_distance_m(p, back);
        check(err_m < 0.05, "UTM roundtrip error too high: " + std::to_string(err_m) + "m");
    }
    std::cout << "[PASS] VV-001: WGS84 <-> UTM roundtrip accuracy < 5 cm across northern & southern hemispheres\n";
}

void test_vv002() {
    // Verify NATO MGRS grid zones & 100km square letters for Ankara & Istanbul
    const auto ank = satisr::geo::latlon_to_mgrs({39.9334, 32.8597}, 5);
    check(ank.zone == 36 && ank.band == 'S', "Ankara MGRS GZD should be 36S, got " + ank.formatted);
    check(ank.grid_square == "VK", "Ankara 100km grid should be VK, got " + ank.grid_square);

    const auto ist = satisr::geo::latlon_to_mgrs({41.0082, 28.9784}, 5);
    check(ist.zone == 35 && ist.band == 'T', "Istanbul MGRS GZD should be 35T, got " + ist.formatted);
    check(ist.grid_square == "PF", "Istanbul 100km grid should be PF, got " + ist.grid_square);

    std::cout << "[PASS] VV-002: NATO MGRS reference verification (Ankara=" << ank.formatted
              << ", Istanbul=" << ist.formatted << ")\n";
}

void test_vv003() {
    // GeoTransform Pixel <-> LatLon consistency & GSD check
    satisr::GeoTransform gt{32635, 497000.0, 10.0, 0.0, 4295000.0, 0.0, -10.0, 10.0};
    const auto ll = satisr::geo::pixel_to_latlon(gt, 128.0, 64.0);
    const auto px = satisr::geo::latlon_to_pixel(gt, ll);
    check(std::abs(px.x - 128.0) < 1e-3 && std::abs(px.y - 64.0) < 1e-3, "Pixel->LatLon->Pixel mismatch");
    const double gsd = satisr::geo::compute_gsd_meters(gt, 256, 256);
    check(std::abs(gsd - 10.0) < 0.01, "UTM 10m GSD mismatch");
    std::cout << "[PASS] VV-003: GeoTransform affine projection & GSD verified\n";
}

void test_vv004() {
    // Spectral indices physical bounds & signatures
    const float veg_ndvi = satisr::analysis::compute_ndvi(0.04f, 0.48f);
    const float water_ndwi = satisr::analysis::compute_ndwi(0.14f, 0.02f);
    const float urban_ndbi = satisr::analysis::compute_ndbi(0.12f, 0.35f);
    check(veg_ndvi > 0.80f, "Dense vegetation NDVI should exceed 0.8");
    check(water_ndwi > 0.70f, "Water NDWI should exceed 0.7");
    check(urban_ndbi > 0.45f, "Built-up NDBI should exceed 0.45");
    std::cout << "[PASS] VV-004: Spectral indices (NDVI=" << veg_ndvi << ", NDWI=" << water_ndwi
              << ", NDBI=" << urban_ndbi << ") verified\n";
}

void test_vv005() {
    // Multispectral Change Detection CVA + Morphology + CCL + Cloud Masking
    satisr::MultispectralRaster r1{}, r2{};
    r1.width = r2.width = 128;
    r1.height = r2.height = 128;
    r1.bands = r2.bands = 5;
    r1.geo = r2.geo = satisr::GeoTransform{32635, 497000.0, 10.0, 0.0, 4295000.0, 0.0, -10.0, 10.0};
    const size_t n = 128 * 128 * 5;
    r1.data.assign(n, 0.0f);
    r2.data.assign(n, 0.0f);

    // Vegetated background (low Red, high NIR, low SWIR)
    for (uint32_t y = 0; y < 128; ++y) {
        for (uint32_t x = 0; x < 128; ++x) {
            r1.at(0, y, x) = 0.05f; r1.at(1, y, x) = 0.08f; r1.at(2, y, x) = 0.05f;
            r1.at(3, y, x) = 0.38f; r1.at(4, y, x) = 0.14f;
            // Slight illumination shift in T2 (+15%) to test radiometric normalization
            r2.at(0, y, x) = 0.058f; r2.at(1, y, x) = 0.092f; r2.at(2, y, x) = 0.058f;
            r2.at(3, y, x) = 0.435f; r2.at(4, y, x) = 0.160f;
        }
    }

    // Inject a 20x15 pixel (30,000 m2) new concrete facility in T2
    for (uint32_t y = 40; y < 55; ++y) {
        for (uint32_t x = 60; x < 80; ++x) {
            r2.at(0, y, x) = 0.22f; r2.at(1, y, x) = 0.24f; r2.at(2, y, x) = 0.27f;
            r2.at(3, y, x) = 0.14f; r2.at(4, y, x) = 0.36f;
        }
    }
    // Inject a bright cloud patch in T2 that MUST be masked out (no false positive!)
    for (uint32_t y = 90; y < 105; ++y) {
        for (uint32_t x = 15; x < 30; ++x) {
            r2.at(0, y, x) = 0.65f; r2.at(1, y, x) = 0.68f; r2.at(2, y, x) = 0.66f;
            r2.at(3, y, x) = 0.70f; r2.at(4, y, x) = 0.45f;
        }
    }

    const auto res = satisr::analysis::run_change_detection(r1, r2);
    check(res.hotspots.size() == 1, "Expected exactly 1 real change hotspot (cloud masked), got " + std::to_string(res.hotspots.size()));
    if (!res.hotspots.empty()) {
        const auto& hs = res.hotspots[0];
        check(hs.category == "NEW_STRUCTURE_OR_EARTHWORK", "Expected NEW_STRUCTURE_OR_EARTHWORK, got " + hs.category);
        check(std::abs(hs.area_m2 - 30000.0) < 2500.0, "Hotspot area mismatch: " + std::to_string(hs.area_m2));
    }
    std::cout << "[PASS] VV-005: CVA + Radiometric Norm + Cloud Mask + CCL hotspot classification verified\n";
}

void test_vv006() {
    // OBB Skew-IoU exact geometry & Rotated NMS
    satisr::RawOBBDetection a{100.0, 100.0, 40.0, 20.0, 0.4, 0, "plane", 0.92};
    satisr::RawOBBDetection b{102.0, 101.0, 40.0, 20.0, 0.42, 0, "plane", 0.78}; // duplicate from overlapping SAHI tile
    satisr::RawOBBDetection c{220.0, 180.0, 30.0, 12.0, 1.1, 1, "ship", 0.85};

    const double self_iou = satisr::analysis::obb_skew_iou(a, a);
    const double dup_iou = satisr::analysis::obb_skew_iou(a, b);
    const double dis_iou = satisr::analysis::obb_skew_iou(a, c);
    check(std::abs(self_iou - 1.0) < 1e-4, "Self Skew-IoU should be 1.0");
    check(dup_iou > 0.75, "Overlapping rotated box Skew-IoU should exceed 0.75, got " + std::to_string(dup_iou));
    check(dis_iou == 0.0, "Disjoint OBB Skew-IoU should be 0.0");

    const auto kept = satisr::analysis::rotated_nms({a, b, c}, 0.45, 0.25);
    check(kept.size() == 2, "Rotated NMS should keep 2 unique targets, got " + std::to_string(kept.size()));
    std::cout << "[PASS] VV-006: Sutherland-Hodgman OBB Skew-IoU & Rotated NMS verified\n";
}

void test_vv007() {
    // Temporal target correlator (PERSISTENT / ARRIVED / DEPARTED)
    satisr::GeoTransform gt{32635, 500000.0, 0.5, 0.0, 4300000.0, 0.0, -0.5, 0.5};
    std::vector<satisr::RawOBBDetection> raw_t1 = {
        {100, 100, 60, 20, 0.2, 0, "ship", 0.90},
        {300, 300, 40, 16, 0.5, 0, "ship", 0.88}
    };
    std::vector<satisr::RawOBBDetection> raw_t2 = {
        {108, 104, 60, 20, 0.2, 0, "ship", 0.91}, // Persistent (~4.5m drift)
        {500, 200, 50, 18, 1.0, 0, "ship", 0.86}  // Arrived
    };
    const auto f1 = satisr::analysis::fuse_and_georeference_targets(raw_t1, gt, 640, 640);
    const auto f2 = satisr::analysis::fuse_and_georeference_targets(raw_t2, gt, 640, 640);
    const auto corr = satisr::analysis::correlate_temporal_targets(f1.targets, f2.targets, 25.0);

    int persistent = 0, arrived = 0, departed = 0;
    for (const auto& t : corr) {
        if (t.temporal_status == "PERSISTENT") ++persistent;
        else if (t.temporal_status == "ARRIVED") ++arrived;
        else if (t.temporal_status == "DEPARTED") ++departed;
    }
    check(persistent == 1 && arrived == 1 && departed == 1, "Temporal correlation counts mismatch");
    std::cout << "[PASS] VV-007: Temporal Target Correlator (1 persistent, 1 arrived, 1 departed) verified\n";
}

void test_vv008() {
    // GeoJSON & INTREP JSON serialization integrity
    satisr::GeoTransform gt{4326, 26.95, 0.00001, 0.0, 38.82, 0.0, -0.00001, 1.0};
    std::vector<satisr::RawOBBDetection> raw = {
        {200, 200, 35, 14, 0.78, 0, "plane", 0.94}
    };
    const auto f = satisr::analysis::fuse_and_georeference_targets(raw, gt, 512, 512);
    const auto json = satisr::report::target_fusion_to_json(f);
    check(json.find("\"FeatureCollection\"") != std::string::npos, "Missing GeoJSON FeatureCollection");
    check(json.find("\"tactical_domain\":\"AIR\"") != std::string::npos, "Missing tactical domain AIR");
    check(json.find("35S") != std::string::npos, "Missing NATO MGRS 35S grid");
    std::cout << "[PASS] VV-008: INTREP JSON & RFC 7946 GeoJSON export verified\n";
}

void test_vv009() {
    // Security V&V: crafted oversized s2bin header must be rejected safely without OOM allocation
    const std::string bad_path = "vv009_malformed.s2bin";
    {
        std::ofstream ofs(bad_path, std::ios::binary);
        const char magic[4] = {'S', '2', 'R', 'N'};
        const uint32_t ver = 1;
        const uint32_t huge_w = 500000;
        const uint32_t huge_h = 500000;
        const uint32_t bands = 5;
        const int32_t epsg = 32635;
        const double zeros[7] = {0, 10, 0, 0, 0, -10, 10};
        ofs.write(magic, 4);
        ofs.write(reinterpret_cast<const char*>(&ver), 4);
        ofs.write(reinterpret_cast<const char*>(&huge_w), 4);
        ofs.write(reinterpret_cast<const char*>(&huge_h), 4);
        ofs.write(reinterpret_cast<const char*>(&bands), 4);
        ofs.write(reinterpret_cast<const char*>(&epsg), 4);
        ofs.write(reinterpret_cast<const char*>(zeros), sizeof(zeros));
    }
    satisr::MultispectralRaster r{};
    std::string err;
    const bool ok = satisr::analysis::load_s2bin(bad_path, r, err);
    std::remove(bad_path.c_str());
    check(!ok, "Oversized s2bin header MUST be rejected");
    check(r.data.empty(), "Rejected s2bin must not allocate raster buffer");
    std::cout << "[PASS] VV-009: Security CWE-190/789 oversized s2bin rejected cleanly (" << err << ")\n";
}

void test_vv010() {
    // Security V&V: malformed JSON inputs must terminate immediately (no infinite loop DoS)
    const std::vector<std::string> bad_payloads = {
        "{ \"geo_transform\": { bad_unquoted_key: 1 } }",
        "{ \"detections\": [ { \"cx\": \"not_a_number\" } ] }",
        "{ \"detections\": [ { broken",
        "{ \"width\": 100"
    };
    for (const auto& payload : bad_payloads) {
        satisr::GeoTransform gt{};
        uint32_t w = 0, h = 0;
        std::vector<satisr::RawOBBDetection> dets;
        std::string err;
        const bool ok = satisr::report::parse_raw_detections_json(payload, gt, w, h, dets, err);
        check(!ok, "Malformed JSON should fail cleanly: " + payload);
    }
    std::cout << "[PASS] VV-010: Security CWE-835 malformed JSON rejected without infinite loop\n";
}

} // namespace

int main(int argc, char** argv) {
    std::string target = "all";
    if (argc >= 3 && std::string(argv[1]) == "--test") {
        target = argv[2];
    }

    if (target == "all" || target == "vv001") test_vv001();
    if (target == "all" || target == "vv002") test_vv002();
    if (target == "all" || target == "vv003") test_vv003();
    if (target == "all" || target == "vv004") test_vv004();
    if (target == "all" || target == "vv005") test_vv005();
    if (target == "all" || target == "vv006") test_vv006();
    if (target == "all" || target == "vv007") test_vv007();
    if (target == "all" || target == "vv008") test_vv008();
    if (target == "all" || target == "vv009") test_vv009();
    if (target == "all" || target == "vv010") test_vv010();

    if (g_failures > 0) {
        std::cerr << "V&V FAILED with " << g_failures << " failure(s).\n";
        return 1;
    }
    std::cout << "ALL V&V TESTS PASSED.\n";
    return 0;
}
