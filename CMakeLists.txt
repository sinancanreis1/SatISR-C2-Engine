cmake_minimum_required(VERSION 3.20)
project(SatISR_GeoIntel VERSION 1.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
    add_compile_options(-Wall -Wextra -Wpedantic -O3)
elseif(MSVC)
    add_compile_options(/W4 /O2)
endif()

add_library(satisr_core STATIC
    src/geo/geodesy.cpp
    src/analysis/change_detector.cpp
    src/analysis/target_fusion.cpp
    src/report/intrep.cpp
)

target_include_directories(satisr_core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)

add_executable(sat_isr_engine src/main_cli.cpp)
target_link_libraries(sat_isr_engine PRIVATE satisr_core)

enable_testing()
add_executable(sat_isr_tests tests/test_suite.cpp)
target_link_libraries(sat_isr_tests PRIVATE satisr_core)

add_test(NAME VV_001_WGS84_UTM_MGRS_Roundtrip COMMAND sat_isr_tests --test vv001)
add_test(NAME VV_002_NATO_MGRS_KnownReference COMMAND sat_isr_tests --test vv002)
add_test(NAME VV_003_GeoTransform_PixelToMGRS COMMAND sat_isr_tests --test vv003)
add_test(NAME VV_004_SpectralIndices_CVA_Math COMMAND sat_isr_tests --test vv004)
add_test(NAME VV_005_ChangeDetection_CCL_Pipeline COMMAND sat_isr_tests --test vv005)
add_test(NAME VV_006_OBB_SkewIoU_RotatedNMS COMMAND sat_isr_tests --test vv006)
add_test(NAME VV_007_Temporal_Target_Correlator COMMAND sat_isr_tests --test vv007)
add_test(NAME VV_008_INTREP_GeoJSON_Export COMMAND sat_isr_tests --test vv008)
add_test(NAME VV_009_Security_CorruptS2Bin_Bounds COMMAND sat_isr_tests --test vv009)
add_test(NAME VV_010_Security_MalformedJSON_NoHang COMMAND sat_isr_tests --test vv010)
