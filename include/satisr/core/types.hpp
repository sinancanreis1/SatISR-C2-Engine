#pragma once

#include <array>
#include <cstdint>
#include <string>
#include <vector>

namespace satisr {

struct Vec2 {
    double x{0.0};
    double y{0.0};
};

struct LatLon {
    double lat{0.0}; // degrees [-90, 90]
    double lon{0.0}; // degrees [-180, 180]
};

struct UTMCoord {
    int zone{0};
    char band{'N'};
    bool northern{true};
    double easting{0.0};  // meters
    double northing{0.0}; // meters
};

struct MGRSCoord {
    int zone{0};
    char band{'N'};
    std::string grid_square; // 2 letters, e.g., "NC"
    std::string easting_str; // 5 digits (1m precision)
    std::string northing_str;// 5 digits (1m precision)
    std::string formatted;   // e.g., "35S NC 12345 67890"
};

// GDAL-compatible 6-parameter affine geotransform:
// X_geo = origin_x + col * px_w + row * rot_x
// Y_geo = origin_y + col * rot_y + row * px_h
struct GeoTransform {
    int epsg{4326};         // 4326 (WGS84 lon/lat) or 326xx/327xx (UTM)
    double origin_x{0.0};
    double px_w{1.0};
    double rot_x{0.0};
    double origin_y{0.0};
    double rot_y{0.0};
    double px_h{-1.0};
    double gsd_m{10.0};     // Ground sample distance in meters/pixel
};

struct MultispectralRaster {
    uint32_t width{0};
    uint32_t height{0};
    uint32_t bands{5};      // Expected order: B02(Blue), B03(Green), B04(Red), B08(NIR), B11(SWIR)
    GeoTransform geo{};
    // Band-major layout: data[b * width * height + y * width + x]
    std::vector<float> data;

    inline float at(uint32_t b, uint32_t y, uint32_t x) const {
        return data[static_cast<size_t>(b) * width * height + static_cast<size_t>(y) * width + x];
    }
    inline float& at(uint32_t b, uint32_t y, uint32_t x) {
        return data[static_cast<size_t>(b) * width * height + static_cast<size_t>(y) * width + x];
    }
};

struct ChangeConfig {
    double z_threshold{2.3};          // Adaptive threshold mu + z * sigma
    double min_cva_threshold{0.11};   // Minimum physical reflectance change magnitude
    double min_area_m2{600.0};        // Minimum hotspot area in square meters
    bool radiometric_norm{true};      // Match T2 mean/std to T1
    bool cloud_mask{true};            // Mask bright clouds & zero nodata
    bool morphology{true};            // 3x3 morphological opening + closing
    std::array<double, 5> band_weights{0.8, 0.9, 1.1, 1.3, 1.4}; // Emphasize Red/NIR/SWIR
};

struct ChangeHotspot {
    int id{0};
    uint32_t pixel_count{0};
    double area_m2{0.0};
    double mean_cva{0.0};
    double max_cva{0.0};
    double delta_ndvi{0.0};
    double delta_ndbi{0.0};
    double delta_ndwi{0.0};
    Vec2 centroid_px{};
    LatLon centroid_geo{};
    MGRSCoord mgrs{};
    uint32_t min_x{0}, min_y{0}, max_x{0}, max_y{0};
    LatLon bbox_sw{};
    LatLon bbox_ne{};
    std::string category;
    std::string severity; // CRITICAL, HIGH, MODERATE
    double confidence{0.0};
};

struct ChangeAnalysisResult {
    uint32_t width{0};
    uint32_t height{0};
    double gsd_m{10.0};
    double cva_mean{0.0};
    double cva_std{0.0};
    double threshold_used{0.0};
    double changed_area_m2{0.0};
    double total_valid_area_m2{0.0};
    double changed_percent{0.0};
    double mean_ndvi_t1{0.0};
    double mean_ndvi_t2{0.0};
    double mean_ndbi_t1{0.0};
    double mean_ndbi_t2{0.0};
    double processing_ms{0.0};
    std::vector<ChangeHotspot> hotspots;
    std::vector<uint8_t> cva_heatmap_u8;  // width * height
    std::vector<uint8_t> change_mask_u8;  // width * height (0 or 255)
    std::vector<uint8_t> ndvi_diff_u8;    // width * height (128 = 0)
};

struct RawOBBDetection {
    double cx{0.0};         // pixel center x
    double cy{0.0};         // pixel center y
    double w{0.0};          // pixel width
    double h{0.0};          // pixel height
    double angle_rad{0.0};  // orientation in radians
    int class_id{0};
    std::string class_name;
    double confidence{0.0};
};

struct FusedTarget {
    int id{0};
    RawOBBDetection obb{};
    std::array<Vec2, 4> corners_px{};
    std::array<LatLon, 4> corners_geo{};
    LatLon centroid_geo{};
    UTMCoord utm{};
    MGRSCoord mgrs{};
    double length_m{0.0};
    double width_m{0.0};
    double heading_deg{0.0};
    std::string tactical_domain;   // AIR, MARITIME, GROUND, INFRASTRUCTURE
    std::string mil_symbol_code;   // Simplified MIL-STD-2525 tag
    std::string priority;          // CRITICAL, HIGH, MEDIUM, LOW
    std::string temporal_status;   // DETECTED, ARRIVED, DEPARTED, PERSISTENT
    double displacement_m{0.0};
};

struct TargetFusionResult {
    int raw_count{0};
    int fused_count{0};
    double processing_ms{0.0};
    std::vector<FusedTarget> targets;
};

} // namespace satisr
