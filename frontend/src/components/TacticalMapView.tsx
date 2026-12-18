import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { Eye, EyeOff, Map as MapIcon, Satellite } from 'lucide-react';
import type { ChangeAnalysisResult, SceneManifest, TargetFusionResult } from '../types';
import { api } from '../api';

interface Props {
  manifest: SceneManifest | null;
  baseUrl: string | null;
  changeData: ChangeAnalysisResult | null;
  targetData: TargetFusionResult | null;
  panTarget: [number, number] | null;
  onCursorMove: (hud: string) => void;
  onPickCoord: (lat: number, lon: number, mgrs?: string) => void;
}

const DOMAIN_COLORS: Record<string, string> = {
  AIR: '#22d3ee',
  MARITIME: '#3b82f6',
  GROUND: '#f59e0b',
  INFRASTRUCTURE: '#a78bfa',
};

const SEV_COLORS: Record<string, string> = {
  CRITICAL: '#f43f5e',
  HIGH: '#f59e0b',
  MODERATE: '#22d3ee',
};

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function quickCoordText(lat: number, lon: number) {
  const zone = Math.floor((lon + 180) / 6) + 1;
  const bands = 'CDEFGHJKLMNPQRSTUVWX';
  const idx = Math.max(0, Math.min(19, Math.floor((lat + 80) / 8)));
  return `${zone}${bands[idx]} · ${lat.toFixed(5)}°N, ${lon.toFixed(5)}°E`;
}

export function TacticalMapView({
  manifest,
  baseUrl,
  changeData,
  targetData,
  panTarget,
  onCursorMove,
  onPickCoord,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const satLayerRef = useRef<L.TileLayer | null>(null);
  const topoLayerRef = useRef<L.TileLayer | null>(null);
  const overlayRef = useRef<L.LayerGroup | null>(null);
  const pickMarkerRef = useRef<L.CircleMarker | null>(null);

  const [baseMode, setBaseMode] = useState<'sat' | 'topo'>('sat');
  const [showOverlays, setShowOverlays] = useState(true);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, { zoomControl: true }).setView([39.5, 29.2], 6);

    const sat = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { attribution: 'Esri World Imagery', maxZoom: 19 }
    ).addTo(map);

    const topo = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
      attribution: 'OpenTopoMap',
      maxZoom: 17,
    });

    const overlays = L.layerGroup().addTo(map);

    map.on('mousemove', (e: L.LeafletMouseEvent) => {
      onCursorMove(quickCoordText(e.latlng.lat, e.latlng.lng));
    });

    map.on('click', async (e: L.LeafletMouseEvent) => {
      const { lat, lng } = e.latlng;
      if (pickMarkerRef.current) map.removeLayer(pickMarkerRef.current);
      pickMarkerRef.current = L.circleMarker([lat, lng], {
        radius: 7,
        color: '#22d3ee',
        fillColor: '#22d3ee',
        fillOpacity: 0.45,
        weight: 2,
      }).addTo(map);

      try {
        const g = await api.geodesy(lat, lng);
        onPickCoord(lat, lng, g.mgrs);
        pickMarkerRef.current
          .bindPopup(
            `<div style="font-size:12px;line-height:1.5">
              <div style="font-weight:700;color:#22d3ee;margin-bottom:3px">Seçilen AOI Noktası</div>
              <div><b>NATO MGRS:</b> <code style="color:#67e8f9">${escapeHtml(g.mgrs)}</code></div>
              <div><b>UTM:</b> ${escapeHtml(g.utm.zone)}${escapeHtml(g.utm.band)} E:${escapeHtml(g.utm.easting)} N:${escapeHtml(g.utm.northing)}</div>
              <div style="color:#94a3b8;font-size:11px;margin-top:3px">Sol panelden canlı Sentinel-2 veya EO analizi başlatabilirsin.</div>
            </div>`
          )
          .openPopup();
      } catch {
        onPickCoord(lat, lng);
      }
    });

    mapRef.current = map;
    satLayerRef.current = sat;
    topoLayerRef.current = topo;
    overlayRef.current = overlays;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Switch satellite / topo layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !satLayerRef.current || !topoLayerRef.current) return;
    if (baseMode === 'sat') {
      map.removeLayer(topoLayerRef.current);
      satLayerRef.current.addTo(map);
    } else {
      map.removeLayer(satLayerRef.current);
      topoLayerRef.current.addTo(map);
    }
  }, [baseMode]);

  // Toggle overlay group
  useEffect(() => {
    const map = mapRef.current;
    const grp = overlayRef.current;
    if (!map || !grp) return;
    if (showOverlays) grp.addTo(map);
    else map.removeLayer(grp);
  }, [showOverlays]);

  // Render AOI bounds, Sentinel-2 heatmap, hotspots & OBB targets
  useEffect(() => {
    const map = mapRef.current;
    const grp = overlayRef.current;
    if (!map || !grp) return;
    grp.clearLayers();
    if (!manifest) return;

    if (manifest.t1?.bounds_wgs84) {
      const bounds = manifest.t1.bounds_wgs84;
      L.rectangle(bounds, {
        color: '#22d3ee',
        weight: 1.5,
        fillOpacity: 0.03,
        dashArray: '6,5',
      }).addTo(grp);

      if (changeData && baseUrl) {
        L.imageOverlay(`${baseUrl}/cva_heatmap.png?t=${Date.now()}`, bounds, { opacity: 0.72 }).addTo(grp);
        for (const h of changeData.hotspots || []) {
          const col = SEV_COLORS[h.severity] || '#22d3ee';
          L.rectangle([h.bbox_geo.sw, h.bbox_geo.ne], {
            color: col,
            weight: 1.5,
            fillOpacity: 0.16,
          })
            .bindPopup(
              `<div style="font-size:12px;line-height:1.5">
                <div style="font-weight:700;color:${col}">Değişiklik #${escapeHtml(h.id)} (${escapeHtml(h.severity)})</div>
                <div><b>Kategori:</b> ${escapeHtml(h.category.replaceAll('_', ' '))}</div>
                <div><b>NATO MGRS:</b> <code style="color:#67e8f9">${escapeHtml(h.mgrs)}</code></div>
                <div><b>Alan:</b> ${escapeHtml(Math.round(h.area_m2).toLocaleString('tr-TR'))} m²</div>
                <div style="color:#cbd5e1;font-family:monospace;font-size:11px">ΔNDVI: ${escapeHtml(h.delta_ndvi.toFixed(2))} · ΔNDBI: ${escapeHtml(h.delta_ndbi.toFixed(2))}</div>
              </div>`
            )
            .addTo(grp);
        }
      }
      map.fitBounds(bounds, { padding: [40, 40] });
    }

    if (targetData?.targets) {
      for (const t of targetData.targets) {
        const col = DOMAIN_COLORS[t.tactical_domain] || '#f59e0b';
        L.circleMarker([t.centroid_geo.lat, t.centroid_geo.lon], {
          radius: 5,
          color: col,
          fillColor: col,
          fillOpacity: 0.88,
          weight: 1.5,
        })
          .bindPopup(
            `<div style="font-size:12px;line-height:1.5">
              <div style="font-weight:700;color:${col}">Hedef #${escapeHtml(t.id)}: ${escapeHtml(t.class_name.toUpperCase())}</div>
              <div><b>Domain:</b> ${escapeHtml(t.tactical_domain)} · <b>Güven:</b> ${escapeHtml((t.confidence * 100).toFixed(1))}%</div>
              <div><b>Boyut:</b> ${escapeHtml(t.length_m.toFixed(1))}m × ${escapeHtml(t.width_m.toFixed(1))}m · <b>Baş:</b> ${escapeHtml(t.heading_deg.toFixed(0))}°</div>
              <div><b>NATO MGRS:</b> <code style="color:#67e8f9">${escapeHtml(t.mgrs)}</code></div>
              <div style="color:#94a3b8;font-family:monospace;font-size:10.5px">${escapeHtml(t.mil_symbol)}</div>
            </div>`
          )
          .addTo(grp);
      }
    }
  }, [manifest, baseUrl, changeData, targetData]);

  // Pan when user clicks an item in RightIntelPanel
  useEffect(() => {
    if (panTarget && mapRef.current) {
      mapRef.current.panTo(panTarget, { animate: true });
    }
  }, [panTarget]);

  return (
    <div className="relative flex-1 w-full h-full overflow-hidden">
      <div ref={containerRef} className="w-full h-full" />

      {/* Tactical HUD Corner Brackets */}
      <div className="pointer-events-none absolute inset-3 z-[400]">
        <div className="absolute top-0 left-0 w-5 h-5 border-t-2 border-l-2 border-cyan-400/50 rounded-tl-sm" />
        <div className="absolute top-0 right-0 w-5 h-5 border-t-2 border-r-2 border-cyan-400/50 rounded-tr-sm" />
        <div className="absolute bottom-0 left-0 w-5 h-5 border-b-2 border-l-2 border-cyan-400/50 rounded-bl-sm" />
        <div className="absolute bottom-0 right-0 w-5 h-5 border-b-2 border-r-2 border-cyan-400/50 rounded-br-sm" />
      </div>

      {/* Floating Glass Status & Layer Bar */}
      <div className="absolute bottom-4 left-4 right-4 z-[500] flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-slate-950/85 backdrop-blur-xl border border-slate-700/70 shadow-2xl">
        <div className="flex items-center gap-2 text-xs min-w-0">
          <span className="h-2 w-2 rounded-full bg-cyan-400 animate-pulse shrink-0" />
          <span className="font-semibold text-slate-100 truncate">
            {manifest ? manifest.name : 'Harita Hazır — Sorgulamak için herhangi bir noktaya tıkla'}
          </span>
          {manifest && (
            <span className="hidden md:inline font-mono text-[11px] text-slate-400 shrink-0">
              · {changeData?.hotspots?.length ?? 0} Hotspot · {targetData?.fused_count ?? 0} OBB Hedef
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setBaseMode('sat')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
              baseMode === 'sat'
                ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                : 'bg-slate-900/80 border-slate-700 text-slate-400 hover:text-slate-200'
            }`}
          >
            <Satellite className="h-3 w-3" /> Uydu
          </button>
          <button
            onClick={() => setBaseMode('topo')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
              baseMode === 'topo'
                ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                : 'bg-slate-900/80 border-slate-700 text-slate-400 hover:text-slate-200'
            }`}
          >
            <MapIcon className="h-3 w-3" /> Topo
          </button>
          <button
            onClick={() => setShowOverlays((s) => !s)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
              showOverlays
                ? 'bg-emerald-500/15 border-emerald-400/50 text-emerald-300'
                : 'bg-slate-900/80 border-slate-700 text-slate-400'
            }`}
          >
            {showOverlays ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            ISR Katmanı
          </button>
        </div>
      </div>
    </div>
  );
}
