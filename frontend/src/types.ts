export type TabMode = 'map' | 'change' | 'targets' | 'upload';
export type SpectralBand = 'rgb' | 'fcir' | 'ndvi' | 'ndbi';
export type TacticalDomain = 'ALL' | 'AIR' | 'MARITIME' | 'GROUND' | 'INFRASTRUCTURE';

export interface HealthStatus {
  status: string;
  cpp_engine_ready: boolean;
  onnx_model_ready: boolean;
  onnx_model: string;
  scenes_available: number;
}

export interface GeoTransform {
  epsg: number;
  origin_x: number;
  px_w: number;
  rot_x: number;
  origin_y: number;
  rot_y: number;
  px_h: number;
  gsd_m: number;
}

export interface SentinelEpochMeta {
  scene_id: string;
  datetime: string;
  date: string;
  platform: string;
  cloud_cover: number;
  sun_elevation: number;
  mgrs_tile: string;
  width: number;
  height: number;
  geo_transform: GeoTransform;
  bounds_wgs84: [[number, number], [number, number]];
  s2bin: string;
  views: Record<SpectralBand, string>;
}

export interface AerialMeta {
  source: string;
  zoom: number;
  width: number;
  height: number;
  center: { lat: number; lon: number };
  gsd_m: number;
  geo_transform: GeoTransform;
  bounds_wgs84: [[number, number], [number, number]];
  image: string;
}

export interface SceneManifest {
  id: string;
  name: string;
  region: string;
  type: string;
  center: [number, number];
  s2_bbox?: number[];
  t1?: SentinelEpochMeta;
  t2?: SentinelEpochMeta;
  aerial?: AerialMeta;
  summary?: {
    hotspot_count: number;
    changed_area_m2: number;
    target_count: number;
  };
}

export interface ChangeHotspot {
  id: number;
  pixel_count: number;
  area_m2: number;
  mean_cva: number;
  max_cva: number;
  delta_ndvi: number;
  delta_ndbi: number;
  delta_ndwi: number;
  centroid_px: [number, number];
  centroid_geo: { lat: number; lon: number };
  mgrs: string;
  bbox_px: [number, number, number, number];
  bbox_geo: { sw: [number, number]; ne: [number, number] };
  category: string;
  severity: 'CRITICAL' | 'HIGH' | 'MODERATE' | string;
  confidence: number;
}

export interface ChangeAnalysisResult {
  engine: string;
  width: number;
  height: number;
  gsd_m: number;
  processing_ms: number;
  stats: {
    cva_mean: number;
    cva_std: number;
    threshold_used: number;
    changed_area_m2: number;
    total_valid_area_m2: number;
    changed_percent: number;
    mean_ndvi_t1: number;
    mean_ndvi_t2: number;
    mean_ndbi_t1: number;
    mean_ndbi_t2: number;
  };
  hotspots: ChangeHotspot[];
}

export interface FusedTarget {
  id: number;
  class_id: number;
  class_name: string;
  confidence: number;
  obb: { cx: number; cy: number; w: number; h: number; angle_rad: number };
  corners_px: [number, number][];
  centroid_geo: { lat: number; lon: number };
  utm: { zone: number; band: string; easting: number; northing: number };
  mgrs: string;
  length_m: number;
  width_m: number;
  heading_deg: number;
  tactical_domain: 'AIR' | 'MARITIME' | 'GROUND' | 'INFRASTRUCTURE' | string;
  mil_symbol: string;
  priority: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | string;
  temporal_status: string;
  displacement_m: number;
}

export interface TargetFusionResult {
  engine: string;
  raw_count: number;
  fused_count: number;
  processing_ms: number;
  onnx_ms?: number;
  targets: FusedTarget[];
}

export interface ScenePayload {
  manifest: SceneManifest;
  base_url: string;
  change: ChangeAnalysisResult | null;
  targets: TargetFusionResult | null;
}

export interface UploadResult {
  run_id: string;
  filename: string;
  is_geotiff: boolean;
  width: number;
  height: number;
  gsd_m: number;
  image_url: string;
  targets: TargetFusionResult;
}

export interface ChangeParams {
  z_threshold: number;
  min_cva: number;
  min_area_m2: number;
  radiometric_norm: boolean;
}
