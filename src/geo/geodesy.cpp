#include "satisr/geo/geodesy.hpp"

#include <algorithm>
#include <cmath>
#include <iomanip>
#include <sstream>

namespace satisr::geo {

namespace {

constexpr double DEG2RAD = PI / 180.0;
constexpr double RAD2DEG = 180.0 / PI;

char utm_latitude_band(double lat) {
    static const char bands[] = "CDEFGHJKLMNPQRSTUVWX";
    if (lat < -80.0 || lat > 84.0) return 'Z';
    if (lat >= 72.0) return 'X';
    int idx = static_cast<int>(std::floor((lat + 80.0) / 8.0));
    idx = std::clamp(idx, 0, 19);
    return bands[idx];
}

int compute_utm_zone(double lat, double lon) {
    double norm_lon = lon;
    while (norm_lon < -180.0) norm_lon += 360.0;
    while (norm_lon >= 180.0) norm_lon -= 360.0;

    int zone = static_cast<int>(std::floor((norm_lon + 180.0) / 6.0)) + 1;
    // Norway special zone
    if (lat >= 56.0 && lat < 64.0 && norm_lon >= 3.0 && norm_lon < 12.0) {
        zone = 32;
    }
    // Svalbard special zones
    if (lat >= 72.0 && lat < 84.0) {
        if (norm_lon >= 0.0 && norm_lon < 9.0) zone = 31;
        else if (norm_lon >= 9.0 && norm_lon < 21.0) zone = 33;
        else if (norm_lon >= 21.0 && norm_lon < 33.0) zone = 35;
        else if (norm_lon >= 33.0 && norm_lon < 42.0) zone = 37;
    }
    return std::clamp(zone, 1, 60);
}

} // namespace

UTMCoord latlon_to_utm(LatLon ll, int forced_zone) {
    UTMCoord out{};
    out.zone = (forced_zone >= 1 && forced_zone <= 60) ? forced_zone : compute_utm_zone(ll.lat, ll.lon);
    out.band = utm_latitude_band(ll.lat);
    out.northern = (ll.lat >= 0.0);

    const double lat_rad = ll.lat * DEG2RAD;
    const double lon_rad = ll.lon * DEG2RAD;
    const double lon0_deg = (out.zone - 1) * 6.0 - 180.0 + 3.0;
    const double lon0_rad = lon0_deg * DEG2RAD;

    const double e2 = WGS84_E2;
    const double ep2 = WGS84_EP2;
    const double sin_lat = std::sin(lat_rad);
    const double cos_lat = std::cos(lat_rad);
    const double tan_lat = std::tan(lat_rad);

    const double N = WGS84_A / std::sqrt(1.0 - e2 * sin_lat * sin_lat);
    const double T = tan_lat * tan_lat;
    const double C = ep2 * cos_lat * cos_lat;
    const double A = cos_lat * (lon_rad - lon0_rad);

    const double e4 = e2 * e2;
    const double e6 = e4 * e2;
    const double M = WGS84_A * (
        (1.0 - e2 / 4.0 - 3.0 * e4 / 64.0 - 5.0 * e6 / 256.0) * lat_rad
        - (3.0 * e2 / 8.0 + 3.0 * e4 / 32.0 + 45.0 * e6 / 1024.0) * std::sin(2.0 * lat_rad)
        + (15.0 * e4 / 256.0 + 45.0 * e6 / 1024.0) * std::sin(4.0 * lat_rad)
        - (35.0 * e6 / 3072.0) * std::sin(6.0 * lat_rad)
    );

    const double A2 = A * A;
    const double A3 = A2 * A;
    const double A4 = A2 * A2;
    const double A5 = A4 * A;
    const double A6 = A4 * A2;

    out.easting = UTM_K0 * N * (
        A
        + (1.0 - T + C) * A3 / 6.0
        + (5.0 - 18.0 * T + T * T + 72.0 * C - 58.0 * ep2) * A5 / 120.0
    ) + 500000.0;

    out.northing = UTM_K0 * (
        M + N * tan_lat * (
            A2 / 2.0
            + (5.0 - T + 9.0 * C + 4.0 * C * C) * A4 / 24.0
            + (61.0 - 58.0 * T + T * T + 600.0 * C - 330.0 * ep2) * A6 / 720.0
        )
    );

    if (!out.northern) {
        out.northing += 10000000.0;
    }
    return out;
}

LatLon utm_to_latlon(const UTMCoord& utm) {
    const double e2 = WGS84_E2;
    const double ep2 = WGS84_EP2;
    const double e1 = (1.0 - std::sqrt(1.0 - e2)) / (1.0 + std::sqrt(1.0 - e2));

    const double x = utm.easting - 500000.0;
    const double y = utm.northern ? utm.northing : (utm.northing - 10000000.0);

    const double lon0_deg = (utm.zone - 1) * 6.0 - 180.0 + 3.0;
    const double M = y / UTM_K0;
    const double e4 = e2 * e2;
    const double e6 = e4 * e2;
    const double mu = M / (WGS84_A * (1.0 - e2 / 4.0 - 3.0 * e4 / 64.0 - 5.0 * e6 / 256.0));

    const double e1_2 = e1 * e1;
    const double e1_3 = e1_2 * e1;
    const double e1_4 = e1_2 * e1_2;

    const double phi1 = mu
        + (3.0 * e1 / 2.0 - 27.0 * e1_3 / 32.0) * std::sin(2.0 * mu)
        + (21.0 * e1_2 / 16.0 - 55.0 * e1_4 / 32.0) * std::sin(4.0 * mu)
        + (151.0 * e1_3 / 96.0) * std::sin(6.0 * mu)
        + (1097.0 * e1_4 / 512.0) * std::sin(8.0 * mu);

    const double sin_p = std::sin(phi1);
    const double cos_p = std::cos(phi1);
    const double tan_p = std::tan(phi1);

    const double N1 = WGS84_A / std::sqrt(1.0 - e2 * sin_p * sin_p);
    const double T1 = tan_p * tan_p;
    const double C1 = ep2 * cos_p * cos_p;
    const double R1 = WGS84_A * (1.0 - e2) / std::pow(1.0 - e2 * sin_p * sin_p, 1.5);
    const double D = x / (N1 * UTM_K0);

    const double D2 = D * D;
    const double D3 = D2 * D;
    const double D4 = D2 * D2;
    const double D5 = D4 * D;
    const double D6 = D4 * D2;

    const double lat_rad = phi1 - (N1 * tan_p / R1) * (
        D2 / 2.0
        - (5.0 + 3.0 * T1 + 10.0 * C1 - 4.0 * C1 * C1 - 9.0 * ep2) * D4 / 24.0
        + (61.0 + 90.0 * T1 + 298.0 * C1 + 45.0 * T1 * T1 - 252.0 * ep2 - 3.0 * C1 * C1) * D6 / 720.0
    );

    const double lon_rad = (
        D
        - (1.0 + 2.0 * T1 + C1) * D3 / 6.0
        + (5.0 - 2.0 * C1 + 28.0 * T1 - 3.0 * C1 * C1 + 8.0 * ep2 + 24.0 * T1 * T1) * D5 / 120.0
    ) / cos_p;

    return LatLon{lat_rad * RAD2DEG, lon0_deg + lon_rad * RAD2DEG};
}

MGRSCoord utm_to_mgrs(const UTMCoord& utm, int precision) {
    precision = std::clamp(precision, 1, 5);
    MGRSCoord out{};
    out.zone = utm.zone;
    out.band = utm.band;

    static const char* col_sets[3] = {
        "ABCDEFGH", // zone % 3 == 1
        "JKLMNPQR", // zone % 3 == 2
        "STUVWXYZ"  // zone % 3 == 0
    };
    static const char* row_sets[2] = {
        "ABCDEFGHJKLMNPQRSTUV", // odd zones
        "FGHJKLMNPQRSTUVABCDE"  // even zones
    };

    const int col_set_idx = (utm.zone - 1) % 3;
    const int row_set_idx = (utm.zone % 2 == 1) ? 0 : 1;

    int col_100k = static_cast<int>(std::floor(utm.easting / 100000.0));
    col_100k = std::clamp(col_100k, 1, 8);
    int row_100k = static_cast<int>(std::floor(utm.northing / 100000.0)) % 20;
    if (row_100k < 0) row_100k += 20;

    out.grid_square.push_back(col_sets[col_set_idx][col_100k - 1]);
    out.grid_square.push_back(row_sets[row_set_idx][row_100k]);

    double rem_e = std::fmod(utm.easting, 100000.0);
    if (rem_e < 0.0) rem_e += 100000.0;
    double rem_n = std::fmod(utm.northing, 100000.0);
    if (rem_n < 0.0) rem_n += 100000.0;

    int scale = 1;
    for (int i = 0; i < 5 - precision; ++i) scale *= 10;

    int e_val = static_cast<int>(std::floor(rem_e / scale));
    int n_val = static_cast<int>(std::floor(rem_n / scale));
    int max_val = 1;
    for (int i = 0; i < precision; ++i) max_val *= 10;
    e_val = std::clamp(e_val, 0, max_val - 1);
    n_val = std::clamp(n_val, 0, max_val - 1);

    std::ostringstream oss_e, oss_n;
    oss_e << std::setw(precision) << std::setfill('0') << e_val;
    oss_n << std::setw(precision) << std::setfill('0') << n_val;
    out.easting_str = oss_e.str();
    out.northing_str = oss_n.str();

    std::ostringstream full;
    full << out.zone << out.band << " " << out.grid_square << " "
         << out.easting_str << " " << out.northing_str;
    out.formatted = full.str();
    return out;
}

MGRSCoord latlon_to_mgrs(LatLon ll, int precision) {
    return utm_to_mgrs(latlon_to_utm(ll), precision);
}

LatLon pixel_to_latlon(const GeoTransform& gt, double col, double row) {
    const double gx = gt.origin_x + col * gt.px_w + row * gt.rot_x;
    const double gy = gt.origin_y + col * gt.rot_y + row * gt.px_h;

    if (gt.epsg == 4326) {
        return LatLon{gy, gx};
    }
    // UTM Northern: 32601..32660, UTM Southern: 32701..32760
    if (gt.epsg >= 32601 && gt.epsg <= 32660) {
        UTMCoord u{};
        u.zone = gt.epsg - 32600;
        u.northern = true;
        u.easting = gx;
        u.northing = gy;
        return utm_to_latlon(u);
    }
    if (gt.epsg >= 32701 && gt.epsg <= 32760) {
        UTMCoord u{};
        u.zone = gt.epsg - 32700;
        u.northern = false;
        u.easting = gx;
        u.northing = gy;
        return utm_to_latlon(u);
    }
    // Web Mercator EPSG:3857
    if (gt.epsg == 3857) {
        constexpr double R = 6378137.0;
        double lon = (gx / R) * RAD2DEG;
        double lat = (2.0 * std::atan(std::exp(gy / R)) - PI / 2.0) * RAD2DEG;
        return LatLon{lat, lon};
    }
    return LatLon{gy, gx};
}

Vec2 latlon_to_pixel(const GeoTransform& gt, LatLon ll) {
    double gx = ll.lon;
    double gy = ll.lat;
    if (gt.epsg >= 32601 && gt.epsg <= 32660) {
        UTMCoord u = latlon_to_utm(ll, gt.epsg - 32600);
        gx = u.easting;
        gy = u.northing;
    } else if (gt.epsg >= 32701 && gt.epsg <= 32760) {
        UTMCoord u = latlon_to_utm(ll, gt.epsg - 32700);
        gx = u.easting;
        gy = u.northing;
    } else if (gt.epsg == 3857) {
        constexpr double R = 6378137.0;
        gx = R * ll.lon * DEG2RAD;
        gy = R * std::log(std::tan(PI / 4.0 + (ll.lat * DEG2RAD) / 2.0));
    }

    const double det = gt.px_w * gt.px_h - gt.rot_x * gt.rot_y;
    if (std::abs(det) < 1e-18) return Vec2{0.0, 0.0};
    const double dx = gx - gt.origin_x;
    const double dy = gy - gt.origin_y;
    const double col = (dx * gt.px_h - dy * gt.rot_x) / det;
    const double row = (-dx * gt.rot_y + dy * gt.px_w) / det;
    return Vec2{col, row};
}

double compute_gsd_meters(const GeoTransform& gt, uint32_t width, uint32_t height) {
    if (gt.epsg >= 32601 && gt.epsg <= 32760) {
        return std::hypot(gt.px_w, gt.rot_y);
    }
    const double cx = width * 0.5;
    const double cy = height * 0.5;
    LatLon p0 = pixel_to_latlon(gt, cx, cy);
    LatLon px = pixel_to_latlon(gt, cx + 1.0, cy);
    LatLon py = pixel_to_latlon(gt, cx, cy + 1.0);
    return 0.5 * (haversine_distance_m(p0, px) + haversine_distance_m(p0, py));
}

double haversine_distance_m(LatLon a, LatLon b) {
    constexpr double R = 6371008.8;
    const double dlat = (b.lat - a.lat) * DEG2RAD;
    const double dlon = (b.lon - a.lon) * DEG2RAD;
    const double lat1 = a.lat * DEG2RAD;
    const double lat2 = b.lat * DEG2RAD;
    const double s1 = std::sin(dlat * 0.5);
    const double s2 = std::sin(dlon * 0.5);
    const double h = s1 * s1 + std::cos(lat1) * std::cos(lat2) * s2 * s2;
    return 2.0 * R * std::asin(std::min(1.0, std::sqrt(h)));
}

double initial_bearing_deg(LatLon a, LatLon b) {
    const double lat1 = a.lat * DEG2RAD;
    const double lat2 = b.lat * DEG2RAD;
    const double dlon = (b.lon - a.lon) * DEG2RAD;
    const double y = std::sin(dlon) * std::cos(lat2);
    const double x = std::cos(lat1) * std::sin(lat2) - std::sin(lat1) * std::cos(lat2) * std::cos(dlon);
    double deg = std::atan2(y, x) * RAD2DEG;
    if (deg < 0.0) deg += 360.0;
    return deg;
}

} // namespace satisr::geo
