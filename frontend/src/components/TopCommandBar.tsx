import { Crosshair, Globe2, Layers, Radar, UploadCloud } from 'lucide-react';
import type { HealthStatus, TabMode } from '../types';

interface Props {
  activeTab: TabMode;
  onTabChange: (tab: TabMode) => void;
  health: HealthStatus | null;
  cursorHud: string;
}

const TABS: { id: TabMode; label: string; icon: typeof Globe2 }[] = [
  { id: 'map', label: 'Taktik Harita', icon: Globe2 },
  { id: 'change', label: 'Değişiklik (T1/T2)', icon: Layers },
  { id: 'targets', label: 'EO Hedef (OBB)', icon: Crosshair },
  { id: 'upload', label: 'Görüntü Yükle', icon: UploadCloud },
];

export function TopCommandBar({ activeTab, onTabChange, health, cursorHud }: Props) {
  return (
    <header className="h-[54px] shrink-0 border-b border-slate-800/90 bg-slate-950/90 backdrop-blur-xl px-3.5 flex items-center justify-between gap-3 z-40">
      {/* Brand */}
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="relative h-9 w-9 shrink-0 rounded-lg bg-gradient-to-br from-cyan-500/20 to-sky-900/40 border border-cyan-400/50 flex items-center justify-center shadow-[0_0_16px_rgba(34,211,238,0.2)]">
          <Radar className="h-5 w-5 text-cyan-300" />
          <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-emerald-400 ring-2 ring-slate-950 animate-pulse" />
        </div>
        <div className="leading-tight truncate">
          <div className="flex items-center gap-1.5">
            <span className="font-bold text-sm tracking-wide text-slate-100">SatISR-GeoIntel</span>
            <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
              v2.0
            </span>
          </div>
          <div className="text-[10.5px] text-slate-400 truncate hidden xl:block">
            C++20 Füzyon · ESA Sentinel-2 L2A · YOLO11-OBB
          </div>
        </div>
      </div>

      {/* Segmented Navigation */}
      <nav className="flex items-center gap-1 p-1 rounded-xl bg-slate-900/90 border border-slate-800/90">
        {TABS.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              onClick={() => onTabChange(id)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-gradient-to-r from-cyan-500/25 to-sky-500/20 text-cyan-200 border border-cyan-400/50 shadow-[0_0_14px_rgba(34,211,238,0.18)]'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/70 border border-transparent'
              }`}
            >
              <Icon className={`h-3.5 w-3.5 ${active ? 'text-cyan-300' : 'text-slate-500'}`} />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      {/* Live Telemetry Status */}
      <div className="flex items-center gap-2 shrink-0">
        <div className="hidden lg:flex items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-[10.5px] font-mono border ${
              health?.cpp_engine_ready
                ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                : 'bg-amber-950/60 border-amber-500/40 text-amber-300'
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${health?.cpp_engine_ready ? 'bg-emerald-400' : 'bg-amber-400'}`} />
            C++20
          </span>
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-[10.5px] font-mono border ${
              health?.onnx_model_ready
                ? 'bg-cyan-950/60 border-cyan-500/40 text-cyan-300'
                : 'bg-amber-950/60 border-amber-500/40 text-amber-300'
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${health?.onnx_model_ready ? 'bg-cyan-400' : 'bg-amber-400'}`} />
            YOLO11-OBB
          </span>
        </div>

        <div className="px-2.5 py-1 rounded-lg bg-slate-900/90 border border-slate-800 font-mono text-[11px] text-cyan-300 min-w-[205px] text-center truncate">
          {cursorHud}
        </div>
      </div>
    </header>
  );
}
