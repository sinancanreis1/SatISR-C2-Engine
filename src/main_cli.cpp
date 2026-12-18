#include "satisr/analysis/change_detector.hpp"
#include "satisr/analysis/target_fusion.hpp"
#include "satisr/geo/geodesy.hpp"
#include "satisr/report/intrep.hpp"

#include <cmath>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

namespace {

bool write_raw_file(const std::string& path, const std::vector<uint8_t>& buf) {
    std::ofstream ofs(path, std::ios::binary);
    if (!ofs) return false;
    ofs.write(reinterpret_cast<const char*>(buf.data()), static_cast<std::streamsize>(buf.size()));
    return static_cast<bool>(ofs);
}

std::string read_text_file(const std::string& path) {
    std::ifstream ifs(path);
    std::ostringstream oss;
    oss << ifs.rdbuf();
    return oss.str();
}

void print_usage() {
    std::cerr << "SatISR-GeoIntel C++20 Engine v1.0\n"
              << "Usage:\n"
              << "  sat_isr_engine --geodesy <lat> <lon>\n"
              << "  sat_isr_engine --analyze-change <t1.s2bin> <t2.s2bin> [options]\n"
              << "      --z <float>           Adaptive threshold Z-score (default 2.3)\n"
              << "      --min-cva <float>     Min CVA threshold (default 0.11)\n"
              << "      --min-area <float>    Min hotspot area m2 (default 600)\n"
              << "      --heatmap-out <path>  Write uint8 CVA heatmap raw file\n"
              << "      --mask-out <path>     Write uint8 binary mask raw file\n"
              << "      --ndvi-out <path>     Write uint8 dNDVI map raw file\n"
              << "  sat_isr_engine --fuse-targets <raw_detections.json> [--iou 0.45] [--conf 0.20]\n"
              << "  sat_isr_engine --benchmark\n";
}

} // namespace

int main(int argc, char** argv) {
    if (argc < 2) {
        print_usage();
        return 1;
    }

    const std::string mode = argv[1];

    try {
    if (mode == "--geodesy" && argc >= 4) {
        const double lat = std::stod(argv[2]);
        const double lon = std::stod(argv[3]);
        if (!std::isfinite(lat) || !std::isfinite(lon) || lat < -80.0 || lat > 84.0 || lon < -180.0 || lon > 180.0) {
            std::cerr << "{\"error\":\"Coordinates out of valid UTM/MGRS bounds\"}\n";
            return 4;
        }
        const satisr::LatLon ll{lat, lon};
        const auto utm = satisr::geo::latlon_to_utm(ll);
        const auto mgrs = satisr::geo::utm_to_mgrs(utm, 5);
        std::cout << satisr::report::geodesy_to_json(ll, utm, mgrs) << "\n";
        return 0;
    }

    if (mode == "--analyze-change" && argc >= 4) {
        const std::string t1_path = argv[2];
        const std::string t2_path = argv[3];
        satisr::ChangeConfig cfg{};
        std::string heatmap_out, mask_out, ndvi_out;

        for (int i = 4; i < argc; ++i) {
            std::string arg = argv[i];
            if (arg == "--z" && i + 1 < argc) cfg.z_threshold = std::stod(argv[++i]);
            else if (arg == "--min-cva" && i + 1 < argc) cfg.min_cva_threshold = std::stod(argv[++i]);
            else if (arg == "--min-area" && i + 1 < argc) cfg.min_area_m2 = std::stod(argv[++i]);
            else if (arg == "--no-norm") cfg.radiometric_norm = false;
            else if (arg == "--no-cloud-mask") cfg.cloud_mask = false;
            else if (arg == "--heatmap-out" && i + 1 < argc) heatmap_out = argv[++i];
            else if (arg == "--mask-out" && i + 1 < argc) mask_out = argv[++i];
            else if (arg == "--ndvi-out" && i + 1 < argc) ndvi_out = argv[++i];
        }

        satisr::MultispectralRaster r1, r2;
        std::string err;
        if (!satisr::analysis::load_s2bin(t1_path, r1, err) ||
            !satisr::analysis::load_s2bin(t2_path, r2, err)) {
            std::cerr << "{\"error\":\"" << satisr::report::json_escape(err) << "\"}\n";
            return 2;
        }

        const auto res = satisr::analysis::run_change_detection(r1, r2, cfg);
        if (!heatmap_out.empty()) write_raw_file(heatmap_out, res.cva_heatmap_u8);
        if (!mask_out.empty()) write_raw_file(mask_out, res.change_mask_u8);
        if (!ndvi_out.empty()) write_raw_file(ndvi_out, res.ndvi_diff_u8);

        std::cout << satisr::report::change_result_to_json(res) << "\n";
        return 0;
    }

    if (mode == "--fuse-targets" && argc >= 3) {
        const std::string in_path = argv[2];
        double iou_thr = 0.45;
        double conf_thr = 0.20;
        for (int i = 3; i < argc; ++i) {
            std::string arg = argv[i];
            if (arg == "--iou" && i + 1 < argc) iou_thr = std::stod(argv[++i]);
            else if (arg == "--conf" && i + 1 < argc) conf_thr = std::stod(argv[++i]);
        }

        const std::string json_text = read_text_file(in_path);
        satisr::GeoTransform gt{};
        uint32_t w = 1024, h = 1024;
        std::vector<satisr::RawOBBDetection> raw;
        std::string err;
        if (!satisr::report::parse_raw_detections_json(json_text, gt, w, h, raw, err)) {
            std::cerr << "{\"error\":\"" << satisr::report::json_escape(err) << "\"}\n";
            return 3;
        }

        const auto fused = satisr::analysis::fuse_and_georeference_targets(raw, gt, w, h, iou_thr, conf_thr);
        std::cout << satisr::report::target_fusion_to_json(fused) << "\n";
        return 0;
    }

    if (mode == "--benchmark") {
        // 1024x1024 5-band Sentinel-2 CVA benchmark (~5.24M band samples x 2 epochs)
        satisr::MultispectralRaster r1{}, r2{};
        r1.width = r2.width = 1024;
        r1.height = r2.height = 1024;
        r1.bands = r2.bands = 5;
        r1.geo = r2.geo = satisr::GeoTransform{32635, 500000.0, 10.0, 0.0, 4290000.0, 0.0, -10.0, 10.0};
        const size_t n = static_cast<size_t>(1024) * 1024 * 5;
        r1.data.assign(n, 0.12f);
        r2.data.assign(n, 0.12f);
        // Inject 6 realistic localized earthwork/construction patches
        for (int p = 0; p < 6; ++p) {
            uint32_t ox = 100 + p * 140;
            uint32_t oy = 120 + (p % 3) * 240;
            for (uint32_t y = oy; y < oy + 32; ++y) {
                for (uint32_t x = ox; x < ox + 40; ++x) {
                    r2.at(2, y, x) = 0.34f;
                    r2.at(3, y, x) = 0.09f;
                    r2.at(4, y, x) = 0.42f;
                }
            }
        }
        const auto res = satisr::analysis::run_change_detection(r1, r2);
        const double mp_per_sec = (1.048576 / (res.processing_ms / 1000.0));
        std::cout << "Benchmark 1024x1024x5 Sentinel-2 CVA+CCL:\n"
                  << "  Processing time : " << res.processing_ms << " ms\n"
                  << "  Throughput      : " << mp_per_sec << " MPixels/sec\n"
                  << "  Hotspots found  : " << res.hotspots.size() << "\n"
                  << "  Changed area    : " << res.changed_area_m2 << " m2\n";
        return 0;
    }

    } catch (const std::exception& ex) {
        std::cerr << "{\"error\":\"" << satisr::report::json_escape(ex.what()) << "\"}\n";
        return 5;
    }

    print_usage();
    return 1;
}
