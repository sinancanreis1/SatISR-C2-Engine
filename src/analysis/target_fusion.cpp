#include "satisr/analysis/target_fusion.hpp"
#include "satisr/geo/geodesy.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <limits>
#include <map>

namespace satisr::analysis {

namespace {

double cross2d(Vec2 a, Vec2 b, Vec2 c) {
    return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

Vec2 line_intersect(Vec2 p1, Vec2 p2, Vec2 p3, Vec2 p4) {
    const double x1 = p1.x, y1 = p1.y, x2 = p2.x, y2 = p2.y;
    const double x3 = p3.x, y3 = p3.y, x4 = p4.x, y4 = p4.y;
    const double denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
    if (std::abs(denom) < 1e-12) return p1;
    const double det1 = x1 * y2 - y1 * x2;
    const double det2 = x3 * y4 - y3 * x4;
    return Vec2{
        (det1 * (x3 - x4) - (x1 - x2) * det2) / denom,
        (det1 * (y3 - y4) - (y1 - y2) * det2) / denom
    };
}

double polygon_area(const std::vector<Vec2>& poly) {
    if (poly.size() < 3) return 0.0;
    double area2 = 0.0;
    for (size_t i = 0; i < poly.size(); ++i) {
        const Vec2& a = poly[i];
        const Vec2& b = poly[(i + 1) % poly.size()];
        area2 += (a.x * b.y - b.x * a.y);
    }
    return std::abs(area2) * 0.5;
}

std::vector<Vec2> clip_polygon_convex(const std::vector<Vec2>& subject, const std::vector<Vec2>& clip) {
    std::vector<Vec2> output = subject;
    if (output.empty() || clip.size() < 3) return {};

    // Ensure clip polygon is counter-clockwise
    double signed_area = 0.0;
    for (size_t i = 0; i < clip.size(); ++i) {
        const Vec2& p = clip[i];
        const Vec2& q = clip[(i + 1) % clip.size()];
        signed_area += (p.x * q.y - q.x * p.y);
    }
    std::vector<Vec2> ccw_clip = clip;
    if (signed_area < 0.0) std::reverse(ccw_clip.begin(), ccw_clip.end());

    for (size_t i = 0; i < ccw_clip.size(); ++i) {
        const Vec2 edge_a = ccw_clip[i];
        const Vec2 edge_b = ccw_clip[(i + 1) % ccw_clip.size()];
        std::vector<Vec2> input = output;
        output.clear();
        if (input.empty()) break;

        Vec2 s = input.back();
        for (const Vec2& e : input) {
            const bool e_inside = cross2d(edge_a, edge_b, e) >= -1e-9;
            const bool s_inside = cross2d(edge_a, edge_b, s) >= -1e-9;
            if (e_inside) {
                if (!s_inside) output.push_back(line_intersect(s, e, edge_a, edge_b));
                output.push_back(e);
            } else if (s_inside) {
                output.push_back(line_intersect(s, e, edge_a, edge_b));
            }
            s = e;
        }
    }
    return output;
}

struct TacticalProfile {
    std::string domain;
    std::string mil_code;
    std::string priority;
};

TacticalProfile classify_tactical_target(const std::string& cls) {
    if (cls == "plane" || cls == "aircraft")
        return {"AIR", "SHAPMF----*****", "CRITICAL"};
    if (cls == "helicopter")
        return {"AIR", "SHAPMH----*****", "CRITICAL"};
    if (cls == "ship" || cls == "vessel")
        return {"MARITIME", "SHSPCL----*****", "CRITICAL"};
    if (cls == "large-vehicle" || cls == "truck" || cls == "armored-vehicle")
        return {"GROUND", "SHGPEVA---*****", "HIGH"};
    if (cls == "small-vehicle" || cls == "car")
        return {"GROUND", "SHGPEVU---*****", "MEDIUM"};
    if (cls == "storage-tank")
        return {"INFRASTRUCTURE", "SHGPIBF---*****", "HIGH"};
    if (cls == "harbor" || cls == "bridge")
        return {"INFRASTRUCTURE", "SHGPIM----*****", "HIGH"};
    return {"INFRASTRUCTURE", "SHGP------*****", "LOW"};
}

} // namespace

std::array<Vec2, 4> obb_corners(const RawOBBDetection& det) {
    const double hw = det.w * 0.5;
    const double hh = det.h * 0.5;
    const double c = std::cos(det.angle_rad);
    const double s = std::sin(det.angle_rad);

    // Local corners in CCW order (standard image math: x right, y down)
    const std::array<Vec2, 4> local = {{
        {-hw, -hh},
        { hw, -hh},
        { hw,  hh},
        {-hw,  hh}
    }};

    std::array<Vec2, 4> out{};
    for (size_t i = 0; i < 4; ++i) {
        out[i].x = det.cx + local[i].x * c - local[i].y * s;
        out[i].y = det.cy + local[i].x * s + local[i].y * c;
    }
    return out;
}

double obb_intersection_area(const RawOBBDetection& a, const RawOBBDetection& b) {
    // Fast bounding-circle rejection
    const double ra = 0.5 * std::hypot(a.w, a.h);
    const double rb = 0.5 * std::hypot(b.w, b.h);
    if (std::hypot(a.cx - b.cx, a.cy - b.cy) >= (ra + rb)) return 0.0;

    const auto ca = obb_corners(a);
    const auto cb = obb_corners(b);
    const std::vector<Vec2> poly_a(ca.begin(), ca.end());
    const std::vector<Vec2> poly_b(cb.begin(), cb.end());
    const auto inter = clip_polygon_convex(poly_a, poly_b);
    return polygon_area(inter);
}

double obb_skew_iou(const RawOBBDetection& a, const RawOBBDetection& b) {
    const double area_a = std::max(0.0, a.w * a.h);
    const double area_b = std::max(0.0, b.w * b.h);
    if (area_a <= 1e-9 || area_b <= 1e-9) return 0.0;
    const double inter = obb_intersection_area(a, b);
    if (inter <= 0.0) return 0.0;
    const double uni = area_a + area_b - inter;
    return (uni > 1e-9) ? std::clamp(inter / uni, 0.0, 1.0) : 0.0;
}

std::vector<RawOBBDetection> rotated_nms(
    const std::vector<RawOBBDetection>& raw,
    double iou_threshold,
    double conf_threshold,
    bool class_agnostic) {

    std::vector<RawOBBDetection> filtered;
    filtered.reserve(raw.size());
    for (const auto& d : raw) {
        if (d.confidence >= conf_threshold && d.w > 1.0 && d.h > 1.0) {
            filtered.push_back(d);
        }
    }

    std::sort(filtered.begin(), filtered.end(), [](const RawOBBDetection& a, const RawOBBDetection& b) {
        return a.confidence > b.confidence;
    });

    std::vector<RawOBBDetection> kept;
    std::vector<uint8_t> suppressed(filtered.size(), 0);

    for (size_t i = 0; i < filtered.size(); ++i) {
        if (suppressed[i]) continue;
        kept.push_back(filtered[i]);
        for (size_t j = i + 1; j < filtered.size(); ++j) {
            if (suppressed[j]) continue;
            if (!class_agnostic && filtered[i].class_id != filtered[j].class_id) continue;
            if (obb_skew_iou(filtered[i], filtered[j]) >= iou_threshold) {
                suppressed[j] = 1;
            }
        }
    }
    return kept;
}

TargetFusionResult fuse_and_georeference_targets(
    const std::vector<RawOBBDetection>& raw,
    const GeoTransform& gt,
    uint32_t img_width,
    uint32_t img_height,
    double iou_threshold,
    double conf_threshold) {

    const auto start_tp = std::chrono::steady_clock::now();
    TargetFusionResult res{};
    res.raw_count = static_cast<int>(raw.size());

    const auto kept = rotated_nms(raw, iou_threshold, conf_threshold, false);
    const double gsd = (gt.gsd_m > 0.0) ? gt.gsd_m : geo::compute_gsd_meters(gt, img_width, img_height);

    res.targets.reserve(kept.size());
    int next_id = 1;
    for (const auto& det : kept) {
        FusedTarget t{};
        t.id = next_id++;
        t.obb = det;
        t.corners_px = obb_corners(det);
        for (size_t k = 0; k < 4; ++k) {
            t.corners_geo[k] = geo::pixel_to_latlon(gt, t.corners_px[k].x, t.corners_px[k].y);
        }
        t.centroid_geo = geo::pixel_to_latlon(gt, det.cx, det.cy);
        t.utm = geo::latlon_to_utm(t.centroid_geo);
        t.mgrs = geo::utm_to_mgrs(t.utm, 5);

        const double side_a = det.w * gsd;
        const double side_b = det.h * gsd;
        t.length_m = std::max(side_a, side_b);
        t.width_m = std::min(side_a, side_b);

        // Compute compass heading along the major axis of the OBB (0=North, 90=East)
        double major_angle = det.angle_rad;
        if (det.h > det.w) major_angle += geo::PI * 0.5;
        // Convert image angle (x right, y down) to compass bearing
        double heading = std::fmod((major_angle * 180.0 / geo::PI) + 90.0 + 360.0, 360.0);
        if (heading >= 180.0) heading -= 180.0; // 180-deg axial ambiguity for overhead OBB
        t.heading_deg = heading;

        const auto prof = classify_tactical_target(det.class_name);
        t.tactical_domain = prof.domain;
        t.mil_symbol_code = prof.mil_code;
        t.priority = prof.priority;
        t.temporal_status = "DETECTED";
        t.displacement_m = 0.0;

        res.targets.push_back(std::move(t));
    }

    res.fused_count = static_cast<int>(res.targets.size());
    const auto end_tp = std::chrono::steady_clock::now();
    res.processing_ms = std::chrono::duration<double, std::milli>(end_tp - start_tp).count();
    return res;
}

std::vector<FusedTarget> correlate_temporal_targets(
    const std::vector<FusedTarget>& t1_targets,
    const std::vector<FusedTarget>& t2_targets,
    double max_match_distance_m) {

    std::vector<uint8_t> t1_matched(t1_targets.size(), 0);
    std::vector<FusedTarget> out;
    out.reserve(t1_targets.size() + t2_targets.size());

    int id_counter = 1;
    // Match each T2 target to closest compatible T1 target
    for (const auto& t2 : t2_targets) {
        int best_idx = -1;
        double best_dist = max_match_distance_m;
        for (size_t i = 0; i < t1_targets.size(); ++i) {
            if (t1_matched[i]) continue;
            if (t1_targets[i].obb.class_name != t2.obb.class_name) continue;
            const double d = geo::haversine_distance_m(t1_targets[i].centroid_geo, t2.centroid_geo);
            if (d <= best_dist) {
                best_dist = d;
                best_idx = static_cast<int>(i);
            }
        }

        FusedTarget item = t2;
        item.id = id_counter++;
        if (best_idx >= 0) {
            t1_matched[best_idx] = 1;
            item.temporal_status = "PERSISTENT";
            item.displacement_m = best_dist;
        } else {
            item.temporal_status = "ARRIVED";
            item.displacement_m = 0.0;
        }
        out.push_back(std::move(item));
    }

    // Any unmatched T1 targets have departed
    for (size_t i = 0; i < t1_targets.size(); ++i) {
        if (!t1_matched[i]) {
            FusedTarget dep = t1_targets[i];
            dep.id = id_counter++;
            dep.temporal_status = "DEPARTED";
            dep.displacement_m = 0.0;
            out.push_back(std::move(dep));
        }
    }
    return out;
}

} // namespace satisr::analysis
