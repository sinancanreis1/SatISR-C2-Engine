#pragma once

#include "satisr/core/types.hpp"
#include <string>
#include <vector>

namespace satisr::report {

std::string json_escape(const std::string& s);

// Parse raw OBB JSON array from Python ONNX detector
bool parse_raw_detections_json(
    const std::string& json_text,
    GeoTransform& out_gt,
    uint32_t& out_width,
    uint32_t& out_height,
    std::vector<RawOBBDetection>& out_dets,
    std::string& err);

// Serialize ChangeAnalysisResult to JSON + RFC 7946 GeoJSON
std::string change_result_to_json(const ChangeAnalysisResult& res, const std::string& scene_meta_json = "{}");
std::string change_hotspots_to_geojson(const ChangeAnalysisResult& res);

// Serialize TargetFusionResult to JSON + RFC 7946 GeoJSON
std::string target_fusion_to_json(const TargetFusionResult& res);
std::string targets_to_geojson(const std::vector<FusedTarget>& targets);

// Geodesy conversion JSON helper
std::string geodesy_to_json(LatLon ll, const UTMCoord& utm, const MGRSCoord& mgrs);

} // namespace satisr::report
