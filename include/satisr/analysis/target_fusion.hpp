#pragma once

#include "satisr/core/types.hpp"
#include <vector>

namespace satisr::analysis {

// Returns the 4 corners of an oriented bounding box in counter-clockwise pixel order
std::array<Vec2, 4> obb_corners(const RawOBBDetection& det);

// Exact intersection area and Skew-IoU between two rotated rectangles via Sutherland-Hodgman clipping
double obb_intersection_area(const RawOBBDetection& a, const RawOBBDetection& b);
double obb_skew_iou(const RawOBBDetection& a, const RawOBBDetection& b);

// Class-aware Rotated NMS (critical for SAHI tiled aerial inference)
std::vector<RawOBBDetection> rotated_nms(
    const std::vector<RawOBBDetection>& raw,
    double iou_threshold = 0.45,
    double conf_threshold = 0.20,
    bool class_agnostic = false);

// Full pipeline: Rotated NMS -> Georeferencing (WGS84/UTM/MGRS) -> Physical Size -> MIL-STD-2525 Classification
TargetFusionResult fuse_and_georeference_targets(
    const std::vector<RawOBBDetection>& raw,
    const GeoTransform& gt,
    uint32_t img_width,
    uint32_t img_height,
    double iou_threshold = 0.45,
    double conf_threshold = 0.20);

// Correlate targets across T1 and T2 to identify ARRIVED, DEPARTED, and PERSISTENT targets
std::vector<FusedTarget> correlate_temporal_targets(
    const std::vector<FusedTarget>& t1_targets,
    const std::vector<FusedTarget>& t2_targets,
    double max_match_distance_m = 25.0);

} // namespace satisr::analysis
