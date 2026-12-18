import { useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  Cpu,
  Crosshair,
  Download,
  Flame,
  Maximize2,
  ShieldAlert,
} from 'lucide-react';
import type { ChangeAnalysisResult, ChangeHotspot, FusedTarget, TargetFusionResult } from '../types';

interface Props {
  sceneId: string | null;
  changeData: ChangeAnalysisResult | null;
  targetData: TargetFusionResult | null;
  filteredTargets: FusedTarget[];
  intelTab: 'hotspots' | 'targets';
  onIntelTabChange: (t: 'hotspots' | 'targets') => void;
  selectedHotspotId: number | null;
  selectedTargetId: number | null;
  onSelectHotspot: (h: ChangeHotspot) => void;
  onSelectTarget: (t: FusedTarget) => void;
}

const DOMAIN_BADGE: Record<string, string> = {
  AIR: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  MARITIME: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
  GROUND: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  INFRASTRUCTURE: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
};

const SEV_BADGE: Record<string, string> = {
  CRITICAL: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  HIGH: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  MODERATE: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
};

export function RightIntelPanel({
  sceneId,
  changeData,
  targetData,
  filteredTargets,
  intelTab,
  onIntelTabChange,
  selectedHotspotId,
  selectedTargetId,
  onSelectHotspot,
  onSelectTarget,
}: Props) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyMgrs = (e: React.MouseEvent, mgrs: string, key: string) => {
    e.stopPropagation();
    navigator.clipboard?.writeText(mgrs);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1200);
  };

  const cppMs = (changeData?.processing_ms ?? 0) + (targetData?.processing_ms ?? 0);
  const onnxMs = targetData?.onnx_ms;
  const changedArea = changeData?.stats?.changed_area_m2 ?? 0;
  const hsList = changeData?.hotspots ?? [];

  return (
    <aside className="w-[300px] xl:w-[324px] shrink-0 border-l border-slate-800/80 bg-[#080e18]/95 flex flex-col gap-3 p-3 overflow-hidden">
      {/* Telemetry KPI Grid */}
      <section className="rounded-xl border border-slate-800/80 bg-slate-900/50 p-2.5 flex flex-col gap-2.5 shrink-0">
        <div className="flex items-center gap-1.5 text-[11px] font-mono font-semibold uppercase tracking-wider text-cyan-400 px-0.5">
          <Activity className="h-3.5 w-3.5" />
          <span>Motor Telemetrisi</span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg bg-slate-950/80 border border-slate-800/80 p-2">
            <div className="flex items-center gap-1 text-[10px] text-slate-400">
              <Cpu className="h-3 w-3 text-emerald-400" /> C++20 SÜRESİ
            </div>
            <div className="font-mono text-sm font-bold text-emerald-300 mt-0.5">
              {cppMs.toFixed(2)} ms
            </div>
          </div>

          <div className="rounded-lg bg-slate-950/80 border border-slate-800/80 p-2">
            <div className="flex items-center gap-1 text-[10px] text-slate-400">
              <Crosshair className="h-3 w-3 text-cyan-400" /> ONNX SÜRESİ
            </div>
            <div className="font-mono text-sm font-bold text-cyan-300 mt-0.5">
              {onnxMs ? `${onnxMs.toFixed(0)} ms` : '--'}
            </div>
          </div>

          <div className="rounded-lg bg-slate-950/80 border border-slate-800/80 p-2">
            <div className="flex items-center gap-1 text-[10px] text-slate-400">
              <Maximize2 className="h-3 w-3 text-amber-400" /> DEĞİŞEN ALAN
            </div>
            <div className="font-mono text-sm font-bold text-amber-300 mt-0.5">
              {Math.round(changedArea).toLocaleString('tr-TR')} m²
            </div>
          </div>

          <div className="rounded-lg bg-slate-950/80 border border-slate-800/80 p-2">
            <div className="flex items-center gap-1 text-[10px] text-slate-400">
              <ShieldAlert className="h-3 w-3 text-violet-400" /> TESPİT ÖZETİ
            </div>
            <div className="font-mono text-sm font-bold text-slate-100 mt-0.5">
              {hsList.length} HS · {filteredTargets.length} OBB
            </div>
          </div>
        </div>

        {/* GeoJSON Export Buttons */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            disabled={!sceneId}
            onClick={() => sceneId && window.open(`/api/export/geojson/${sceneId}/change`, '_blank')}
            className="flex items-center justify-center gap-1.5 rounded-lg py-1.5 px-2 text-[11px] font-medium bg-slate-950 hover:bg-slate-800 border border-slate-800 hover:border-cyan-500/50 text-slate-300 hover:text-cyan-200 disabled:opacity-40 transition cursor-pointer"
          >
            <Download className="h-3 w-3" /> Değişiklik JSON
          </button>
          <button
            disabled={!sceneId}
            onClick={() => sceneId && window.open(`/api/export/geojson/${sceneId}/targets`, '_blank')}
            className="flex items-center justify-center gap-1.5 rounded-lg py-1.5 px-2 text-[11px] font-medium bg-slate-950 hover:bg-slate-800 border border-slate-800 hover:border-cyan-500/50 text-slate-300 hover:text-cyan-200 disabled:opacity-40 transition cursor-pointer"
          >
            <Download className="h-3 w-3" /> Hedef GeoJSON
          </button>
        </div>
      </section>

      {/* INTREP List */}
      <section className="flex-1 min-h-0 rounded-xl border border-slate-800/80 bg-slate-900/50 p-2.5 flex flex-col gap-2">
        <div className="flex items-center justify-between px-0.5">
          <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-cyan-400">
            İstihbarat Raporu (INTREP)
          </span>
        </div>

        <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-950/90 border border-slate-800">
          <button
            onClick={() => onIntelTabChange('hotspots')}
            className={`flex items-center justify-center gap-1.5 py-1 rounded-md text-[11px] font-medium transition cursor-pointer ${
              intelTab === 'hotspots'
                ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Flame className="h-3 w-3" /> Hotspot ({hsList.length})
          </button>
          <button
            onClick={() => onIntelTabChange('targets')}
            className={`flex items-center justify-center gap-1.5 py-1 rounded-md text-[11px] font-medium transition cursor-pointer ${
              intelTab === 'targets'
                ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Crosshair className="h-3 w-3" /> OBB ({filteredTargets.length})
          </button>
        </div>

        <div className="flex-1 overflow-y-auto flex flex-col gap-1.5 pr-0.5">
          {intelTab === 'hotspots' ? (
            hsList.length ? (
              hsList.map((h) => {
                const selected = h.id === selectedHotspotId;
                const cKey = `hs-${h.id}`;
                return (
                  <div
                    key={h.id}
                    onClick={() => onSelectHotspot(h)}
                    className={`rounded-lg p-2.5 border transition cursor-pointer ${
                      selected
                        ? 'bg-cyan-950/45 border-cyan-400/70'
                        : 'bg-slate-950/75 border-slate-800/80 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <span className="text-[11.5px] font-semibold text-slate-100 leading-tight">
                        #{h.id} {h.category.replaceAll('_', ' ')}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono font-semibold border shrink-0 ${
                          SEV_BADGE[h.severity] || SEV_BADGE.MODERATE
                        }`}
                      >
                        {h.severity}
                      </span>
                    </div>

                    <div className="mt-1.5 flex items-center justify-between gap-1">
                      <code className="text-[10.5px] text-cyan-300">{h.mgrs}</code>
                      <button
                        onClick={(e) => copyMgrs(e, h.mgrs, cKey)}
                        title="MGRS Kopyala"
                        className="p-1 rounded hover:bg-slate-800 text-slate-500 hover:text-cyan-300 cursor-pointer"
                      >
                        {copiedKey === cKey ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      </button>
                    </div>

                    <div className="mt-1 text-[10px] font-mono text-slate-400 flex flex-wrap gap-x-2">
                      <span>{Math.round(h.area_m2).toLocaleString('tr-TR')} m²</span>
                      <span>ΔNDVI {h.delta_ndvi.toFixed(2)}</span>
                      <span>ΔNDBI {h.delta_ndbi.toFixed(2)}</span>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="text-xs text-slate-500 text-center py-8">Değişiklik hotspotu yok.</div>
            )
          ) : filteredTargets.length ? (
            filteredTargets.map((t) => {
              const selected = t.id === selectedTargetId;
              const cKey = `tg-${t.id}`;
              return (
                <div
                  key={t.id}
                  onClick={() => onSelectTarget(t)}
                  className={`rounded-lg p-2.5 border transition cursor-pointer ${
                    selected
                      ? 'bg-cyan-950/45 border-cyan-400/70'
                      : 'bg-slate-950/75 border-slate-800/80 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <span className="text-[11.5px] font-semibold text-slate-100 leading-tight">
                      #{t.id} {t.class_name.toUpperCase()} · {Math.round(t.confidence * 100)}%
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono font-semibold border shrink-0 ${
                        DOMAIN_BADGE[t.tactical_domain] || DOMAIN_BADGE.INFRASTRUCTURE
                      }`}
                    >
                      {t.tactical_domain}
                    </span>
                  </div>

                  <div className="mt-1.5 flex items-center justify-between gap-1">
                    <code className="text-[10.5px] text-cyan-300">{t.mgrs}</code>
                    <button
                      onClick={(e) => copyMgrs(e, t.mgrs, cKey)}
                      title="MGRS Kopyala"
                      className="p-1 rounded hover:bg-slate-800 text-slate-500 hover:text-cyan-300 cursor-pointer"
                    >
                      {copiedKey === cKey ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                    </button>
                  </div>

                  <div className="mt-1 text-[10px] font-mono text-slate-400">
                    {t.length_m.toFixed(1)}m × {t.width_m.toFixed(1)}m · Baş {t.heading_deg.toFixed(0)}°
                  </div>
                </div>
              );
            })
          ) : (
            <div className="text-xs text-slate-500 text-center py-8">Mevcut filtrede OBB hedef yok.</div>
          )}
        </div>
      </section>
    </aside>
  );
}
