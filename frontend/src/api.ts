import type {
  ChangeAnalysisResult,
  ChangeParams,
  HealthStatus,
  SceneManifest,
  ScenePayload,
  TargetFusionResult,
  UploadResult,
  AerialMeta,
} from './types';

async function jsonOrThrow<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      msg = data.detail || JSON.stringify(data);
    } catch {
      msg = await res.text();
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () => fetch('/api/health').then((r) => jsonOrThrow<HealthStatus>(r)),

  scenes: () => fetch('/api/scenes').then((r) => jsonOrThrow<{ scenes: SceneManifest[] }>(r)),

  sceneDetail: (id: string) =>
    fetch(`/api/scenes/${encodeURIComponent(id)}`).then((r) => jsonOrThrow<ScenePayload>(r)),

  geodesy: (lat: number, lon: number) =>
    fetch(`/api/geodesy?lat=${lat}&lon=${lon}`).then((r) =>
      jsonOrThrow<{ lat: number; lon: number; utm: { zone: number; band: string; easting: number; northing: number }; mgrs: string }>(r)
    ),

  reanalyzeChange: (sceneId: string, params: ChangeParams) =>
    fetch('/api/change/reanalyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scene_id: sceneId, ...params }),
    }).then((r) =>
      jsonOrThrow<{ change: ChangeAnalysisResult; heatmap_url: string; ndvi_diff_url: string }>(r)
    ),

  liveSentinel2: (lat: number, lon: number, radiusKm: number, params: ChangeParams) =>
    fetch('/api/live/sentinel2-change', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lat,
        lon,
        radius_km: radiusKm,
        z_threshold: params.z_threshold,
        min_cva: params.min_cva,
        min_area_m2: params.min_area_m2,
      }),
    }).then((r) => jsonOrThrow<{ manifest: SceneManifest; base_url: string; change: ChangeAnalysisResult }>(r)),

  liveAerialDetect: (lat: number, lon: number, zoom: number, confThreshold: number) =>
    fetch('/api/live/aerial-detect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat, lon, zoom, conf_threshold: confThreshold }),
    }).then((r) =>
      jsonOrThrow<{ run_id: string; base_url: string; aerial: AerialMeta; targets: TargetFusionResult }>(r)
    ),

  uploadDetect: (file: File, lat: number, lon: number, gsdM: number, confThreshold: number) => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('anchor_lat', String(lat));
    fd.append('anchor_lon', String(lon));
    fd.append('gsd_m', String(gsdM));
    fd.append('conf_threshold', String(confThreshold));
    return fetch('/api/upload/detect', { method: 'POST', body: fd }).then((r) =>
      jsonOrThrow<UploadResult>(r)
    );
  },
};
