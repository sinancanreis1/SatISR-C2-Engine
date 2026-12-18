#include "satisr/report/intrep.hpp"

#include <cctype>
#include <iomanip>
#include <sstream>

namespace satisr::report {

namespace {

// Minimal self-contained JSON cursor parser for raw detections input
struct JsonCursor {
    const std::string& s;
    size_t pos{0};

    void skip_ws() {
        while (pos < s.size() && std::isspace(static_cast<unsigned char>(s[pos]))) ++pos;
    }
    bool consume(char ch) {
        skip_ws();
        if (pos < s.size() && s[pos] == ch) { ++pos; return true; }
        return false;
    }
    bool parse_string(std::string& out) {
        skip_ws();
        if (pos >= s.size() || s[pos] != '"') return false;
        ++pos;
        out.clear();
        while (pos < s.size()) {
            char c = s[pos++];
            if (c == '\\' && pos < s.size()) {
                char n = s[pos++];
                if (n == 'n') out.push_back('\n');
                else if (n == 't') out.push_back('\t');
                else out.push_back(n);
            } else if (c == '"') {
                return true;
            } else {
                out.push_back(c);
            }
        }
        return false;
    }
    bool parse_number(double& out) {
        skip_ws();
        size_t start = pos;
        if (pos < s.size() && (s[pos] == '-' || s[pos] == '+')) ++pos;
        while (pos < s.size() && (std::isdigit(static_cast<unsigned char>(s[pos])) ||
                                  s[pos] == '.' || s[pos] == 'e' || s[pos] == 'E' ||
                                  s[pos] == '+' || s[pos] == '-')) {
            ++pos;
        }
        if (pos == start) return false;
        try {
            out = std::stod(s.substr(start, pos - start));
            return true;
        } catch (...) {
            return false;
        }
    }
    void skip_value() {
        skip_ws();
        if (pos >= s.size()) return;
        if (s[pos] == '"') { std::string tmp; parse_string(tmp); return; }
        if (s[pos] == '{') {
            int depth = 0;
            do {
                if (s[pos] == '{') ++depth;
                else if (s[pos] == '}') --depth;
                ++pos;
            } while (pos < s.size() && depth > 0);
            return;
        }
        if (s[pos] == '[') {
            int depth = 0;
            do {
                if (s[pos] == '[') ++depth;
                else if (s[pos] == ']') --depth;
                ++pos;
            } while (pos < s.size() && depth > 0);
            return;
        }
        while (pos < s.size() && s[pos] != ',' && s[pos] != '}' && s[pos] != ']') ++pos;
    }
};

} // namespace

std::string json_escape(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 8);
    for (char c : s) {
        switch (c) {
            case '"':  out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:   out.push_back(c); break;
        }
    }
    return out;
}

bool parse_raw_detections_json(
    const std::string& json_text,
    GeoTransform& out_gt,
    uint32_t& out_width,
    uint32_t& out_height,
    std::vector<RawOBBDetection>& out_dets,
    std::string& err) {

    constexpr size_t MAX_DETECTIONS = 50000;
    JsonCursor cur{json_text, 0};
    if (!cur.consume('{')) { err = "Expected top-level JSON object"; return false; }

    while (cur.pos < json_text.size()) {
        cur.skip_ws();
        if (cur.consume('}')) return true;
        std::string key;
        if (!cur.parse_string(key) || !cur.consume(':')) {
            err = "Malformed JSON key at pos " + std::to_string(cur.pos);
            return false;
        }

        if (key == "width") {
            double v = 0;
            if (!cur.parse_number(v) || v < 0 || v > 65536) { err = "Invalid width"; return false; }
            out_width = static_cast<uint32_t>(v);
        } else if (key == "height") {
            double v = 0;
            if (!cur.parse_number(v) || v < 0 || v > 65536) { err = "Invalid height"; return false; }
            out_height = static_cast<uint32_t>(v);
        } else if (key == "geo_transform") {
            if (!cur.consume('{')) { err = "Expected geo_transform object"; return false; }
            bool closed = false;
            while (cur.pos < json_text.size()) {
                cur.skip_ws();
                if (cur.consume('}')) { closed = true; break; }
                std::string gk;
                double gv = 0;
                if (!cur.parse_string(gk) || !cur.consume(':') || !cur.parse_number(gv)) {
                    err = "Malformed geo_transform entry at pos " + std::to_string(cur.pos);
                    return false;
                }
                if (gk == "epsg") out_gt.epsg = static_cast<int>(gv);
                else if (gk == "origin_x") out_gt.origin_x = gv;
                else if (gk == "px_w") out_gt.px_w = gv;
                else if (gk == "rot_x") out_gt.rot_x = gv;
                else if (gk == "origin_y") out_gt.origin_y = gv;
                else if (gk == "rot_y") out_gt.rot_y = gv;
                else if (gk == "px_h") out_gt.px_h = gv;
                else if (gk == "gsd_m") out_gt.gsd_m = gv;
                cur.consume(',');
            }
            if (!closed) { err = "Unterminated geo_transform object"; return false; }
        } else if (key == "detections") {
            if (!cur.consume('[')) { err = "Expected detections array"; return false; }
            bool arr_closed = false;
            while (cur.pos < json_text.size()) {
                cur.skip_ws();
                if (cur.consume(']')) { arr_closed = true; break; }
                if (out_dets.size() >= MAX_DETECTIONS) {
                    err = "Detections count exceeds safe limit";
                    return false;
                }
                if (!cur.consume('{')) { err = "Expected detection object"; return false; }
                RawOBBDetection det{};
                bool obj_closed = false;
                while (cur.pos < json_text.size()) {
                    cur.skip_ws();
                    if (cur.consume('}')) { obj_closed = true; break; }
                    std::string dk;
                    if (!cur.parse_string(dk) || !cur.consume(':')) {
                        err = "Malformed detection key at pos " + std::to_string(cur.pos);
                        return false;
                    }
                    if (dk == "class_name") {
                        if (!cur.parse_string(det.class_name)) {
                            err = "Malformed class_name string";
                            return false;
                        }
                    } else {
                        double dv = 0;
                        if (!cur.parse_number(dv)) {
                            err = "Malformed detection number for key: " + dk;
                            return false;
                        }
                        if (dk == "cx") det.cx = dv;
                        else if (dk == "cy") det.cy = dv;
                        else if (dk == "w") det.w = dv;
                        else if (dk == "h") det.h = dv;
                        else if (dk == "angle_rad") det.angle_rad = dv;
                        else if (dk == "class_id") det.class_id = static_cast<int>(dv);
                        else if (dk == "confidence") det.confidence = dv;
                    }
                    cur.consume(',');
                }
                if (!obj_closed) { err = "Unterminated detection object"; return false; }
                out_dets.push_back(std::move(det));
                cur.consume(',');
            }
            if (!arr_closed) { err = "Unterminated detections array"; return false; }
        } else {
            const size_t before = cur.pos;
            cur.skip_value();
            if (cur.pos == before) { err = "Malformed JSON value at pos " + std::to_string(cur.pos); return false; }
        }
        cur.consume(',');
    }
    err = "Unterminated top-level JSON object";
    return false;
}

std::string change_hotspots_to_geojson(const ChangeAnalysisResult& res) {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(6);
    oss << "{\"type\":\"FeatureCollection\",\"features\":[";
    for (size_t i = 0; i < res.hotspots.size(); ++i) {
        const auto& h = res.hotspots[i];
        if (i > 0) oss << ",";
        oss << "{\"type\":\"Feature\","
            << "\"properties\":{"
            << "\"id\":" << h.id << ","
            << "\"category\":\"" << json_escape(h.category) << "\","
            << "\"severity\":\"" << json_escape(h.severity) << "\","
            << "\"mgrs\":\"" << json_escape(h.mgrs.formatted) << "\","
            << "\"area_m2\":" << std::setprecision(1) << h.area_m2 << ","
            << "\"mean_cva\":" << std::setprecision(4) << h.mean_cva << ","
            << "\"delta_ndvi\":" << h.delta_ndvi << ","
            << "\"delta_ndbi\":" << h.delta_ndbi << ","
            << "\"delta_ndwi\":" << h.delta_ndwi << ","
            << "\"confidence\":" << std::setprecision(3) << h.confidence
            << "},"
            << std::setprecision(6)
            << "\"geometry\":{\"type\":\"Polygon\",\"coordinates\":[[["
            << h.bbox_sw.lon << "," << h.bbox_sw.lat << "],["
            << h.bbox_ne.lon << "," << h.bbox_sw.lat << "],["
            << h.bbox_ne.lon << "," << h.bbox_ne.lat << "],["
            << h.bbox_sw.lon << "," << h.bbox_ne.lat << "],["
            << h.bbox_sw.lon << "," << h.bbox_sw.lat << "]]]}}";
    }
    oss << "]}";
    return oss.str();
}

std::string change_result_to_json(const ChangeAnalysisResult& res, const std::string& scene_meta_json) {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(4);
    oss << "{"
        << "\"engine\":\"SatISR-C++20\","
        << "\"width\":" << res.width << ","
        << "\"height\":" << res.height << ","
        << "\"gsd_m\":" << std::setprecision(2) << res.gsd_m << ","
        << "\"processing_ms\":" << std::setprecision(3) << res.processing_ms << ","
        << "\"stats\":{"
        << "\"cva_mean\":" << std::setprecision(5) << res.cva_mean << ","
        << "\"cva_std\":" << res.cva_std << ","
        << "\"threshold_used\":" << res.threshold_used << ","
        << "\"changed_area_m2\":" << std::setprecision(1) << res.changed_area_m2 << ","
        << "\"total_valid_area_m2\":" << res.total_valid_area_m2 << ","
        << "\"changed_percent\":" << std::setprecision(3) << res.changed_percent << ","
        << "\"mean_ndvi_t1\":" << std::setprecision(4) << res.mean_ndvi_t1 << ","
        << "\"mean_ndvi_t2\":" << res.mean_ndvi_t2 << ","
        << "\"mean_ndbi_t1\":" << res.mean_ndbi_t1 << ","
        << "\"mean_ndbi_t2\":" << res.mean_ndbi_t2
        << "},"
        << "\"scene_meta\":" << scene_meta_json << ","
        << "\"hotspots\":[";

    for (size_t i = 0; i < res.hotspots.size(); ++i) {
        const auto& h = res.hotspots[i];
        if (i > 0) oss << ",";
        oss << "{"
            << "\"id\":" << h.id << ","
            << "\"pixel_count\":" << h.pixel_count << ","
            << "\"area_m2\":" << std::setprecision(1) << h.area_m2 << ","
            << "\"mean_cva\":" << std::setprecision(4) << h.mean_cva << ","
            << "\"max_cva\":" << h.max_cva << ","
            << "\"delta_ndvi\":" << h.delta_ndvi << ","
            << "\"delta_ndbi\":" << h.delta_ndbi << ","
            << "\"delta_ndwi\":" << h.delta_ndwi << ","
            << "\"centroid_px\":[" << std::setprecision(1) << h.centroid_px.x << "," << h.centroid_px.y << "],"
            << "\"centroid_geo\":{\"lat\":" << std::setprecision(6) << h.centroid_geo.lat
            << ",\"lon\":" << h.centroid_geo.lon << "},"
            << "\"mgrs\":\"" << json_escape(h.mgrs.formatted) << "\","
            << "\"bbox_px\":[" << h.min_x << "," << h.min_y << "," << h.max_x << "," << h.max_y << "],"
            << "\"bbox_geo\":{\"sw\":[" << h.bbox_sw.lat << "," << h.bbox_sw.lon
            << "],\"ne\":[" << h.bbox_ne.lat << "," << h.bbox_ne.lon << "]},"
            << "\"category\":\"" << json_escape(h.category) << "\","
            << "\"severity\":\"" << json_escape(h.severity) << "\","
            << "\"confidence\":" << std::setprecision(3) << h.confidence
            << "}";
    }
    oss << "],"
        << "\"geojson\":" << change_hotspots_to_geojson(res)
        << "}";
    return oss.str();
}

std::string targets_to_geojson(const std::vector<FusedTarget>& targets) {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(6);
    oss << "{\"type\":\"FeatureCollection\",\"features\":[";
    for (size_t i = 0; i < targets.size(); ++i) {
        const auto& t = targets[i];
        if (i > 0) oss << ",";
        oss << "{\"type\":\"Feature\","
            << "\"properties\":{"
            << "\"id\":" << t.id << ","
            << "\"class_name\":\"" << json_escape(t.obb.class_name) << "\","
            << "\"tactical_domain\":\"" << json_escape(t.tactical_domain) << "\","
            << "\"mil_symbol\":\"" << json_escape(t.mil_symbol_code) << "\","
            << "\"priority\":\"" << json_escape(t.priority) << "\","
            << "\"temporal_status\":\"" << json_escape(t.temporal_status) << "\","
            << "\"confidence\":" << std::setprecision(3) << t.obb.confidence << ","
            << "\"length_m\":" << std::setprecision(1) << t.length_m << ","
            << "\"width_m\":" << t.width_m << ","
            << "\"heading_deg\":" << t.heading_deg << ","
            << "\"mgrs\":\"" << json_escape(t.mgrs.formatted) << "\""
            << "},"
            << std::setprecision(6)
            << "\"geometry\":{\"type\":\"Polygon\",\"coordinates\":[[";
        for (size_t k = 0; k < 4; ++k) {
            oss << "[" << t.corners_geo[k].lon << "," << t.corners_geo[k].lat << "],";
        }
        oss << "[" << t.corners_geo[0].lon << "," << t.corners_geo[0].lat << "]]]}}";
    }
    oss << "]}";
    return oss.str();
}

std::string target_fusion_to_json(const TargetFusionResult& res) {
    std::ostringstream oss;
    oss << std::fixed;
    oss << "{"
        << "\"engine\":\"SatISR-C++20\","
        << "\"raw_count\":" << res.raw_count << ","
        << "\"fused_count\":" << res.fused_count << ","
        << "\"processing_ms\":" << std::setprecision(3) << res.processing_ms << ","
        << "\"targets\":[";
    for (size_t i = 0; i < res.targets.size(); ++i) {
        const auto& t = res.targets[i];
        if (i > 0) oss << ",";
        oss << "{"
            << "\"id\":" << t.id << ","
            << "\"class_id\":" << t.obb.class_id << ","
            << "\"class_name\":\"" << json_escape(t.obb.class_name) << "\","
            << "\"confidence\":" << std::setprecision(4) << t.obb.confidence << ","
            << "\"obb\":{\"cx\":" << std::setprecision(2) << t.obb.cx
            << ",\"cy\":" << t.obb.cy << ",\"w\":" << t.obb.w
            << ",\"h\":" << t.obb.h << ",\"angle_rad\":" << std::setprecision(5) << t.obb.angle_rad << "},"
            << "\"corners_px\":[";
        for (size_t k = 0; k < 4; ++k) {
            if (k > 0) oss << ",";
            oss << "[" << std::setprecision(2) << t.corners_px[k].x << "," << t.corners_px[k].y << "]";
        }
        oss << "],\"centroid_geo\":{\"lat\":" << std::setprecision(6) << t.centroid_geo.lat
            << ",\"lon\":" << t.centroid_geo.lon << "},"
            << "\"utm\":{\"zone\":" << t.utm.zone << ",\"band\":\"" << t.utm.band
            << "\",\"easting\":" << std::setprecision(2) << t.utm.easting
            << ",\"northing\":" << t.utm.northing << "},"
            << "\"mgrs\":\"" << json_escape(t.mgrs.formatted) << "\","
            << "\"length_m\":" << std::setprecision(2) << t.length_m << ","
            << "\"width_m\":" << t.width_m << ","
            << "\"heading_deg\":" << std::setprecision(1) << t.heading_deg << ","
            << "\"tactical_domain\":\"" << json_escape(t.tactical_domain) << "\","
            << "\"mil_symbol\":\"" << json_escape(t.mil_symbol_code) << "\","
            << "\"priority\":\"" << json_escape(t.priority) << "\","
            << "\"temporal_status\":\"" << json_escape(t.temporal_status) << "\","
            << "\"displacement_m\":" << std::setprecision(2) << t.displacement_m
            << "}";
    }
    oss << "],"
        << "\"geojson\":" << targets_to_geojson(res.targets)
        << "}";
    return oss.str();
}

std::string geodesy_to_json(LatLon ll, const UTMCoord& utm, const MGRSCoord& mgrs) {
    std::ostringstream oss;
    oss << std::fixed;
    oss << "{"
        << "\"lat\":" << std::setprecision(6) << ll.lat << ","
        << "\"lon\":" << ll.lon << ","
        << "\"utm\":{\"zone\":" << utm.zone << ",\"band\":\"" << utm.band
        << "\",\"easting\":" << std::setprecision(2) << utm.easting
        << ",\"northing\":" << utm.northing << "},"
        << "\"mgrs\":\"" << json_escape(mgrs.formatted) << "\""
        << "}";
    return oss.str();
}

} // namespace satisr::report
