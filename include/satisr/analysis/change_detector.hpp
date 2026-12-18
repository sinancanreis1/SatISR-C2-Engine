#pragma once

#include "satisr/core/types.hpp"
#include <string>

namespace satisr::analysis {

// Load & save compact binary multi-band float32 raster (.s2bin)
bool load_s2bin(const std::string& path, MultispectralRaster& out_raster, std::string& err);
bool save_s2bin(const std::string& path, const MultispectralRaster& raster, std::string& err);

// Spectral indices
float compute_ndvi(float red, float nir);
float compute_ndwi(float green, float nir);
float compute_ndbi(float nir, float swir);

// Full multi-temporal Sentinel-2 CVA + spectral index + morphology + CCL pipeline
ChangeAnalysisResult run_change_detection(
    const MultispectralRaster& t1,
    const MultispectralRaster& t2,
    const ChangeConfig& cfg = ChangeConfig{});

} // namespace satisr::analysis
