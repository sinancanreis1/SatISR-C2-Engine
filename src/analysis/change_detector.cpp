#include "satisr/analysis/change_detector.hpp"
#include "satisr/geo/geodesy.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <fstream>
#include <numeric>
#include <queue>

namespace satisr::analysis {

namespace {

#pragma pack(push, 1)
struct S2BinHeader {
    char magic[4];       // "S2RN"
    uint32_t version;    // 1
    uint32_t width;
    uint32_t height;
    uint32_t bands;
    int32_t epsg;
    double origin_x;
    double px_w;
    double rot_x;
    double origin_y;
    double rot_y;
    double px_h;
    double gsd_m;
};
#pragma pack(pop)

// Binary 3x3 erosion
std::vector<uint8_t> erode3x3(const std::vector<uint8_t>& src, uint32_t w, uint32_t h) {
    std::vector<uint8_t> dst(w * h, 0);
    for (uint32_t y = 1; y + 1 < h; ++y) {
        for (uint32_t x = 1; x + 1 < w; ++x) {
            uint8_t ok = 1;
            for (int dy = -1; dy <= 1 && ok; ++dy) {
                for (int dx = -1; dx <= 1; ++dx) {
                    if (!src[(y + dy) * w + (x + dx)]) {
                        ok = 0;
                        break;
                    }
                }
            }
            dst[y * w + x] = ok ? 255 : 0;
        }
    }
    return dst;
}

// Binary 3x3 dilation
std::vector<uint8_t> dilate3x3(const std::vector<uint8_t>& src, uint32_t w, uint32_t h) {
    std::vector<uint8_t> dst(w * h, 0);
    for (uint32_t y = 1; y + 1 < h; ++y) {
        for (uint32_t x = 1; x + 1 < w; ++x) {
            uint8_t hit = 0;
            for (int dy = -1; dy <= 1 && !hit; ++dy) {
                for (int dx = -1; dx <= 1; ++dx) {
                    if (src[(y + dy) * w + (x + dx)]) {
                        hit = 1;
                        break;
                    }
                }
            }
            dst[y * w + x] = hit ? 255 : 0;
        }
    }
    return dst;
}

bool is_cloud_or_nodata(const MultispectralRaster& r, uint32_t y, uint32_t x) {
    const float b2 = r.at(0, y, x);
    const float b3 = r.at(1, y, x);
    const float b4 = r.at(2, y, x);
    const float b8 = r.at(3, y, x);
    const float b11 = (r.bands >= 5) ? r.at(4, y, x) : b8;

    // NoData check
    if (b2 <= 1e-5f && b3 <= 1e-5f && b4 <= 1e-5f && b8 <= 1e-5f) return true;
    // Bright opaque cloud heuristic: high visible reflectance across B02/B03/B04 & high NIR
    const float vis_mean = (b2 + b3 + b4) / 3.0f;
    if (vis_mean > 0.42f && b2 > 0.35f && b8 > 0.40f && b11 > 0.25f) return true;
    return false;
}

std::string classify_change(double d_ndvi, double d_ndbi, double d_ndwi, double mean_cva) {
    // Built-up / concrete / earthworks strongly increase SWIR relative to NIR (positive d_ndbi)
    // while removing vegetation (negative d_ndvi). Check this before water because clearing
    // vegetation also raises NDWI (green - NIR).
    if (d_ndbi > 0.08 && d_ndvi < -0.05) {
        return "NEW_STRUCTURE_OR_EARTHWORK";
    }
    // Water / maritime change exhibits strong NDWI shift without built-up SWIR signature
    if (std::abs(d_ndwi) > 0.16 && d_ndbi < 0.05) {
        return d_ndwi > 0.0 ? "MARITIME_OR_WATER_EXPANSION" : "MARITIME_OR_WATERLINE_RECESSION";
    }
    if (d_ndvi < -0.12) {
        return "VEGETATION_CLEARING_OR_CAMOUFLAGE";
    }
    if (d_ndvi > 0.12) {
        return "VEGETATION_GROWTH_OR_RECOVERY";
    }
    if (mean_cva > 0.22) {
        return "VEHICLE_STAGING_OR_SURFACE_ANOMALY";
    }
    return "SPECTRAL_SURFACE_CHANGE";
}

} // namespace

bool load_s2bin(const std::string& path, MultispectralRaster& out_raster, std::string& err) {
    constexpr uint32_t MAX_DIM = 16384;
    constexpr uint32_t MIN_BANDS = 4;
    constexpr uint32_t MAX_BANDS = 12;
    constexpr uint64_t MAX_TOTAL_SAMPLES = 64ULL * 1024ULL * 1024ULL * 5ULL;

    std::ifstream ifs(path, std::ios::binary);
    if (!ifs) {
        err = "Failed to open s2bin file";
        return false;
    }
    S2BinHeader hdr{};
    ifs.read(reinterpret_cast<char*>(&hdr), sizeof(hdr));
    if (!ifs || std::memcmp(hdr.magic, "S2RN", 4) != 0 || hdr.version != 1) {
        err = "Invalid s2bin header";
        return false;
    }
    if (hdr.width == 0 || hdr.height == 0 || hdr.width > MAX_DIM || hdr.height > MAX_DIM ||
        hdr.bands < MIN_BANDS || hdr.bands > MAX_BANDS) {
        err = "s2bin dimensions or band count out of safe bounds";
        return false;
    }
    const uint64_t total_u64 = static_cast<uint64_t>(hdr.width) * hdr.height * hdr.bands;
    if (total_u64 > MAX_TOTAL_SAMPLES) {
        err = "s2bin payload exceeds maximum safe sample limit";
        return false;
    }
    if (!std::isfinite(hdr.origin_x) || !std::isfinite(hdr.origin_y) ||
        !std::isfinite(hdr.px_w) || !std::isfinite(hdr.px_h) || !std::isfinite(hdr.gsd_m)) {
        err = "Non-finite geotransform in s2bin header";
        return false;
    }

    out_raster.width = hdr.width;
    out_raster.height = hdr.height;
    out_raster.bands = hdr.bands;
    out_raster.geo.epsg = hdr.epsg;
    out_raster.geo.origin_x = hdr.origin_x;
    out_raster.geo.px_w = hdr.px_w;
    out_raster.geo.rot_x = hdr.rot_x;
    out_raster.geo.origin_y = hdr.origin_y;
    out_raster.geo.rot_y = hdr.rot_y;
    out_raster.geo.px_h = hdr.px_h;
    out_raster.geo.gsd_m = hdr.gsd_m;

    const size_t total = static_cast<size_t>(total_u64);
    out_raster.data.resize(total);
    ifs.read(reinterpret_cast<char*>(out_raster.data.data()), static_cast<std::streamsize>(total * sizeof(float)));
    if (!ifs) {
        out_raster.data.clear();
        err = "Truncated s2bin payload";
        return false;
    }
    // Sanitize any non-finite pixel reflectance values
    for (float& v : out_raster.data) {
        if (!std::isfinite(v)) v = 0.0f;
    }
    return true;
}

bool save_s2bin(const std::string& path, const MultispectralRaster& raster, std::string& err) {
    std::ofstream ofs(path, std::ios::binary);
    if (!ofs) {
        err = "Failed to create s2bin file: " + path;
        return false;
    }
    S2BinHeader hdr{};
    std::memcpy(hdr.magic, "S2RN", 4);
    hdr.version = 1;
    hdr.width = raster.width;
    hdr.height = raster.height;
    hdr.bands = raster.bands;
    hdr.epsg = raster.geo.epsg;
    hdr.origin_x = raster.geo.origin_x;
    hdr.px_w = raster.geo.px_w;
    hdr.rot_x = raster.geo.rot_x;
    hdr.origin_y = raster.geo.origin_y;
    hdr.rot_y = raster.geo.rot_y;
    hdr.px_h = raster.geo.px_h;
    hdr.gsd_m = raster.geo.gsd_m;

    ofs.write(reinterpret_cast<const char*>(&hdr), sizeof(hdr));
    ofs.write(reinterpret_cast<const char*>(raster.data.data()),
              static_cast<std::streamsize>(raster.data.size() * sizeof(float)));
    if (!ofs) {
        err = "Failed writing s2bin file: " + path;
        return false;
    }
    return true;
}

float compute_ndvi(float red, float nir) {
    const float denom = nir + red;
    if (std::abs(denom) < 1e-6f) return 0.0f;
    return std::clamp((nir - red) / denom, -1.0f, 1.0f);
}

float compute_ndwi(float green, float nir) {
    const float denom = green + nir;
    if (std::abs(denom) < 1e-6f) return 0.0f;
    return std::clamp((green - nir) / denom, -1.0f, 1.0f);
}

float compute_ndbi(float nir, float swir) {
    const float denom = swir + nir;
    if (std::abs(denom) < 1e-6f) return 0.0f;
    return std::clamp((swir - nir) / denom, -1.0f, 1.0f);
}

ChangeAnalysisResult run_change_detection(
    const MultispectralRaster& t1,
    const MultispectralRaster& t2,
    const ChangeConfig& cfg) {

    const auto start_tp = std::chrono::steady_clock::now();
    ChangeAnalysisResult res{};

    const uint32_t w = std::min(t1.width, t2.width);
    const uint32_t h = std::min(t1.height, t2.height);
    const uint32_t nb = std::min<uint32_t>(5, std::min(t1.bands, t2.bands));
    if (w == 0 || h == 0 || nb < 4 || w > 16384 || h > 16384) return res;
    const size_t req_t1 = static_cast<size_t>(t1.width) * t1.height * t1.bands;
    const size_t req_t2 = static_cast<size_t>(t2.width) * t2.height * t2.bands;
    if (t1.data.size() < req_t1 || t2.data.size() < req_t2) return res;

    res.width = w;
    res.height = h;
    res.gsd_m = (t1.geo.gsd_m > 0.0) ? t1.geo.gsd_m : geo::compute_gsd_meters(t1.geo, w, h);
    const double px_area_m2 = res.gsd_m * res.gsd_m;
    const size_t n_px = static_cast<size_t>(w) * h;

    // 1. Build valid mask (excluding NoData & bright clouds)
    std::vector<uint8_t> valid(n_px, 1);
    size_t valid_count = 0;
    for (uint32_t y = 0; y < h; ++y) {
        for (uint32_t x = 0; x < w; ++x) {
            if (cfg.cloud_mask && (is_cloud_or_nodata(t1, y, x) || is_cloud_or_nodata(t2, y, x))) {
                valid[y * w + x] = 0;
            } else {
                ++valid_count;
            }
        }
    }
    res.total_valid_area_m2 = static_cast<double>(valid_count) * px_area_m2;
    if (valid_count < 16) return res;

    // 2. Radiometric normalization (per-band mean & std matching T2 -> T1)
    std::array<double, 5> gain{1.0, 1.0, 1.0, 1.0, 1.0};
    std::array<double, 5> bias{0.0, 0.0, 0.0, 0.0, 0.0};

    if (cfg.radiometric_norm) {
        for (uint32_t b = 0; b < nb; ++b) {
            double s1 = 0.0, s2 = 0.0, sq1 = 0.0, sq2 = 0.0;
            for (uint32_t y = 0; y < h; ++y) {
                for (uint32_t x = 0; x < w; ++x) {
                    if (!valid[y * w + x]) continue;
                    const double v1 = t1.at(b, y, x);
                    const double v2 = t2.at(b, y, x);
                    s1 += v1; s2 += v2;
                    sq1 += v1 * v1; sq2 += v2 * v2;
                }
            }
            const double m1 = s1 / static_cast<double>(valid_count);
            const double m2 = s2 / static_cast<double>(valid_count);
            const double std1 = std::sqrt(std::max(1e-8, sq1 / valid_count - m1 * m1));
            const double std2 = std::sqrt(std::max(1e-8, sq2 / valid_count - m2 * m2));
            // Clamp gain to [0.65, 1.55] so real large changes aren't washed out
            const double g = std::clamp(std1 / std2, 0.65, 1.55);
            gain[b] = g;
            bias[b] = m1 - g * m2;
        }
    }

    // 3. Per-pixel CVA magnitude + Spectral Indices (NDVI, NDWI, NDBI)
    std::vector<float> cva(n_px, 0.0f);
    std::vector<float> d_ndvi(n_px, 0.0f);
    std::vector<float> d_ndbi(n_px, 0.0f);
    std::vector<float> d_ndwi(n_px, 0.0f);

    double cva_sum = 0.0, cva_sq = 0.0;
    double ndvi1_sum = 0.0, ndvi2_sum = 0.0, ndbi1_sum = 0.0, ndbi2_sum = 0.0;
    double w_norm = 0.0;
    for (uint32_t b = 0; b < nb; ++b) w_norm += cfg.band_weights[b];

    for (uint32_t y = 0; y < h; ++y) {
        for (uint32_t x = 0; x < w; ++x) {
            const size_t idx = static_cast<size_t>(y) * w + x;
            if (!valid[idx]) continue;

            double acc = 0.0;
            for (uint32_t b = 0; b < nb; ++b) {
                const double v1 = t1.at(b, y, x);
                const double v2_norm = std::clamp(t2.at(b, y, x) * gain[b] + bias[b], 0.0, 1.5);
                const double diff = v2_norm - v1;
                acc += (cfg.band_weights[b] / w_norm) * diff * diff;
            }
            const float mag = static_cast<float>(std::sqrt(acc));
            cva[idx] = mag;
            cva_sum += mag;
            cva_sq += static_cast<double>(mag) * mag;

            const float r1 = t1.at(2, y, x), g1 = t1.at(1, y, x), nir1 = t1.at(3, y, x);
            const float sw1 = (nb >= 5) ? t1.at(4, y, x) : nir1;
            const float r2 = t2.at(2, y, x), g2 = t2.at(1, y, x), nir2 = t2.at(3, y, x);
            const float sw2 = (nb >= 5) ? t2.at(4, y, x) : nir2;

            const float nv1 = compute_ndvi(r1, nir1);
            const float nv2 = compute_ndvi(r2, nir2);
            const float nw1 = compute_ndwi(g1, nir1);
            const float nw2 = compute_ndwi(g2, nir2);
            const float nb1 = compute_ndbi(nir1, sw1);
            const float nb2 = compute_ndbi(nir2, sw2);

            d_ndvi[idx] = nv2 - nv1;
            d_ndwi[idx] = nw2 - nw1;
            d_ndbi[idx] = nb2 - nb1;
            ndvi1_sum += nv1; ndvi2_sum += nv2;
            ndbi1_sum += nb1; ndbi2_sum += nb2;
        }
    }

    res.cva_mean = cva_sum / static_cast<double>(valid_count);
    res.cva_std = std::sqrt(std::max(1e-9, cva_sq / valid_count - res.cva_mean * res.cva_mean));
    res.threshold_used = std::max(cfg.min_cva_threshold, res.cva_mean + cfg.z_threshold * res.cva_std);
    res.mean_ndvi_t1 = ndvi1_sum / valid_count;
    res.mean_ndvi_t2 = ndvi2_sum / valid_count;
    res.mean_ndbi_t1 = ndbi1_sum / valid_count;
    res.mean_ndbi_t2 = ndbi2_sum / valid_count;

    // 4. Generate binary change mask & visualization rasters
    res.cva_heatmap_u8.resize(n_px, 0);
    res.ndvi_diff_u8.resize(n_px, 128);
    std::vector<uint8_t> raw_mask(n_px, 0);

    const double heat_scale = std::max(0.25, res.threshold_used * 2.2);
    for (size_t i = 0; i < n_px; ++i) {
        if (!valid[i]) continue;
        res.cva_heatmap_u8[i] = static_cast<uint8_t>(std::clamp(cva[i] / heat_scale * 255.0, 0.0, 255.0));
        res.ndvi_diff_u8[i] = static_cast<uint8_t>(std::clamp((d_ndvi[i] * 0.5 + 0.5) * 255.0, 0.0, 255.0));
        if (cva[i] >= res.threshold_used) {
            raw_mask[i] = 255;
        }
    }

    // 5. Morphological opening (remove single-pixel noise) + closing (fill hotspot holes)
    if (cfg.morphology && w >= 5 && h >= 5) {
        auto opened = dilate3x3(erode3x3(raw_mask, w, h), w, h);
        res.change_mask_u8 = erode3x3(dilate3x3(opened, w, h), w, h);
    } else {
        res.change_mask_u8 = raw_mask;
    }

    // 6. 8-Connected Component Labeling (CCL) to extract structured ChangeHotspots
    std::vector<int> labels(n_px, 0);
    int next_label = 1;
    size_t total_changed_px = 0;

    static constexpr int dx8[8] = {-1, 0, 1, -1, 1, -1, 0, 1};
    static constexpr int dy8[8] = {-1, -1, -1, 0, 0, 1, 1, 1};

    for (uint32_t y = 0; y < h; ++y) {
        for (uint32_t x = 0; x < w; ++x) {
            const size_t idx = static_cast<size_t>(y) * w + x;
            if (!res.change_mask_u8[idx] || labels[idx] != 0) continue;

            const int lbl = next_label++;
            std::queue<uint32_t> q;
            q.push(static_cast<uint32_t>(idx));
            labels[idx] = lbl;

            uint32_t px_cnt = 0;
            uint32_t min_x = x, max_x = x, min_y = y, max_y = y;
            double sum_x = 0.0, sum_y = 0.0;
            double sum_cva = 0.0, max_cva = 0.0;
            double sum_dnv = 0.0, sum_dnb = 0.0, sum_dnw = 0.0;

            while (!q.empty()) {
                const uint32_t cur = q.front();
                q.pop();
                const uint32_t cy = cur / w;
                const uint32_t cx = cur % w;

                ++px_cnt;
                min_x = std::min(min_x, cx);
                max_x = std::max(max_x, cx);
                min_y = std::min(min_y, cy);
                max_y = std::max(max_y, cy);
                sum_x += cx;
                sum_y += cy;
                sum_cva += cva[cur];
                max_cva = std::max(max_cva, static_cast<double>(cva[cur]));
                sum_dnv += d_ndvi[cur];
                sum_dnb += d_ndbi[cur];
                sum_dnw += d_ndwi[cur];

                for (int k = 0; k < 8; ++k) {
                    const int nx = static_cast<int>(cx) + dx8[k];
                    const int ny = static_cast<int>(cy) + dy8[k];
                    if (nx < 0 || ny < 0 || nx >= static_cast<int>(w) || ny >= static_cast<int>(h)) continue;
                    const size_t nidx = static_cast<size_t>(ny) * w + static_cast<size_t>(nx);
                    if (res.change_mask_u8[nidx] && labels[nidx] == 0) {
                        labels[nidx] = lbl;
                        q.push(static_cast<uint32_t>(nidx));
                    }
                }
            }

            const double area_m2 = static_cast<double>(px_cnt) * px_area_m2;
            if (area_m2 < cfg.min_area_m2) continue;

            total_changed_px += px_cnt;
            ChangeHotspot hs{};
            hs.pixel_count = px_cnt;
            hs.area_m2 = area_m2;
            hs.mean_cva = sum_cva / px_cnt;
            hs.max_cva = max_cva;
            hs.delta_ndvi = sum_dnv / px_cnt;
            hs.delta_ndbi = sum_dnb / px_cnt;
            hs.delta_ndwi = sum_dnw / px_cnt;
            hs.centroid_px = Vec2{sum_x / px_cnt, sum_y / px_cnt};
            hs.centroid_geo = geo::pixel_to_latlon(t1.geo, hs.centroid_px.x, hs.centroid_px.y);
            hs.mgrs = geo::latlon_to_mgrs(hs.centroid_geo, 5);
            hs.min_x = min_x; hs.min_y = min_y; hs.max_x = max_x; hs.max_y = max_y;

            // Compute SW and NE corners in WGS84
            const LatLon c1 = geo::pixel_to_latlon(t1.geo, min_x, min_y);
            const LatLon c2 = geo::pixel_to_latlon(t1.geo, max_x + 1.0, max_y + 1.0);
            hs.bbox_sw = LatLon{std::min(c1.lat, c2.lat), std::min(c1.lon, c2.lon)};
            hs.bbox_ne = LatLon{std::max(c1.lat, c2.lat), std::max(c1.lon, c2.lon)};

            hs.category = classify_change(hs.delta_ndvi, hs.delta_ndbi, hs.delta_ndwi, hs.mean_cva);
            const double z_score = (hs.mean_cva - res.cva_mean) / std::max(1e-6, res.cva_std);
            hs.confidence = std::clamp(0.50 + 0.10 * z_score, 0.55, 0.99);

            if (hs.area_m2 >= 5000.0 || z_score >= 4.2) hs.severity = "CRITICAL";
            else if (hs.area_m2 >= 1800.0 || z_score >= 3.2) hs.severity = "HIGH";
            else hs.severity = "MODERATE";

            res.hotspots.push_back(std::move(hs));
        }
    }

    // Sort hotspots by tactical importance (severity + area * mean_cva)
    std::sort(res.hotspots.begin(), res.hotspots.end(), [](const ChangeHotspot& a, const ChangeHotspot& b) {
        return (a.area_m2 * a.mean_cva) > (b.area_m2 * b.mean_cva);
    });
    // Keep top 40 most significant hotspots to prevent UI clutter
    if (res.hotspots.size() > 40) res.hotspots.resize(40);
    for (size_t i = 0; i < res.hotspots.size(); ++i) {
        res.hotspots[i].id = static_cast<int>(i + 1);
    }

    res.changed_area_m2 = static_cast<double>(total_changed_px) * px_area_m2;
    res.changed_percent = (res.total_valid_area_m2 > 0.0)
        ? (100.0 * res.changed_area_m2 / res.total_valid_area_m2)
        : 0.0;

    const auto end_tp = std::chrono::steady_clock::now();
    res.processing_ms = std::chrono::duration<double, std::milli>(end_tp - start_tp).count();
    return res;
}

} // namespace satisr::analysis
