#pragma once

#include "satisr/core/types.hpp"
#include <string>
#include <vector>

namespace satisr::geo {

// WGS84 ellipsoid constants
constexpr double WGS84_A = 6378137.0;
constexpr double WGS84_F = 1.0 / 298.257223563;
constexpr double WGS84_E2 = WGS84_F * (2.0 - WGS84_F);
constexpr double WGS84_EP2 = WGS84_E2 / (1.0 - WGS84_E2);
constexpr double UTM_K0 = 0.9996;
constexpr double PI = 3.14159265358979323846;

// Geodetic conversions
UTMCoord latlon_to_utm(LatLon ll, int forced_zone = 0);
LatLon utm_to_latlon(const UTMCoord& utm);
MGRSCoord utm_to_mgrs(const UTMCoord& utm, int precision = 5);
MGRSCoord latlon_to_mgrs(LatLon ll, int precision = 5);

// Raster pixel <-> geographic conversions
LatLon pixel_to_latlon(const GeoTransform& gt, double col, double row);
Vec2 latlon_to_pixel(const GeoTransform& gt, LatLon ll);
double compute_gsd_meters(const GeoTransform& gt, uint32_t width, uint32_t height);

// Geodesic distance and initial bearing (Haversine + spherical forward azimuth)
double haversine_distance_m(LatLon a, LatLon b);
double initial_bearing_deg(LatLon a, LatLon b);

} // namespace satisr::geo
