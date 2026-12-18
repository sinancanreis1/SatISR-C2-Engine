import { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Compass,
  Crosshair,
  MapPin,
  RefreshCw,
  Satellite,
  SlidersHorizontal,
} from 'lucide-react';
import type { ChangeParams, SceneManifest } from '../types';

interface Props {
  scenes: SceneManifest[];
  currentSceneId: string | null;
  onSelectScene: (id: string) => void;
  liveLat: number;
  liveLon: number;
  liveRadius: number;
  liveZoom: number;
  onChangeLiveLat: (v: number) => void;
  onChangeLiveLon: (v: number) => void;
  onChangeLiveRadius: (v: number) => void;
  onChangeLiveZoom: (v: number) => void;
  onRunLiveS2: () => void;
  onRunLiveEO: () => void;
  changeParams: ChangeParams;
  onChangeParams: (p: ChangeParams) => void;
  onReanalyze: () => void;
}

const QUICK_POINTS = [
  { label: 'Sabiha Gökçen', lat: 40.8986, lon: 29.3092, zoom: 17 },
  { label: 'Tuzla Tersane', lat: 40.8225, lon: 29.2915, zoom: 17 },
  { label: 'Aliağa Liman', lat: 38.7985, lon: 26.9375, zoom: 17 },
  { label: 'Karasu Liman', lat: 41.1060, lon: 30.6920, zoom: 17 },
];

export function LeftSidebar({
  scenes,
  currentSceneId,
  onSelectScene,
  liveLat,
  liveLon,
  liveRadius,
  liveZoom,
  onChangeLiveLat,
  onChangeLiveLon,
  onChangeLiveRadius,
  onChangeLiveZoom,
  onRunLiveS2,
  onRunLiveEO,
  changeParams,
  onChangeParams,
  onReanalyze,
}: Props) {
  const [tuningOpen, setTuningOpen] = useState(true);

  return (
    <aside className="w-[276px] xl:w-[292px] shrink-0 border-r border-slate-800/80 bg-[#080e18]/95 flex flex-col gap-3 p-3 overflow-y-auto">
      {/* 1. Strategic AOI Scenes */}
      <section className="rounded-xl border border-slate-800/80 bg-slate-900/50 p-2.5 flex flex-col gap-2">
        <div className="flex items-center justify-between px-0.5">
          <div className="flex items-center gap-1.5 text-[11px] font-mono font-semibold uppercase tracking-wider text-cyan-400">
            <Satellite className="h-3.5 w-3.5" />
            <span>Stratejik AOI Sahneleri</span>
          </div>
          <span className="text-[10px] font-mono text-slate-500">{scenes.length} GERÇEK</span>
        </div>

        <div className="flex flex-col gap-1.5">
          {scenes.map((sc) => {
            const active = sc.id === currentSceneId;
            return (
              <button
                key={sc.id}
                onClick={() => onSelectScene(sc.id)}
                className={`group text-left rounded-lg p-2.5 border transition-all cursor-pointer relative overflow-hidden ${
                  active
                    ? 'bg-cyan-950/40 border-cyan-400/60 shadow-[0_0_20px_rgba(34,211,238,0.12)]'
                    : 'bg-slate-950/60 border-slate-800/70 hover:border-slate-700 hover:bg-slate-900/70'
                }`}
              >
                {active && (
                  <span className="absolute left-0 top-0 bottom-0 w-1 bg-gradient-to-b from-cyan-400 to-sky-500" />
                )}
                <div className="text-xs font-semibold text-slate-100 leading-snug line-clamp-1">
                  {sc.name}
                </div>
                <div className="text-[10.5px] text-slate-400 mt-0.5 flex items-center justify-between">
                  <span className="truncate">{sc.t1?.date} → {sc.t2?.date}</span>
                  <span className="font-mono text-[10px] text-slate-500 ml-1 shrink-0">{sc.t2?.mgrs_tile}</span>
                </div>
                <div className="flex items-center gap-1.5 mt-2">
                  <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 font-mono text-[10px] border border-cyan-500/20">
                    {sc.summary?.hotspot_count ?? 0} Hotspot
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 font-mono text-[10px] border border-amber-500/20">
                    {sc.summary?.target_count ?? 0} OBB Hedef
                  </span>
                </div>
              </button>
            );
          })}
          {!scenes.length && (
            <div className="text-xs text-slate-500 text-center py-4">Gerçek sahneler yükleniyor...</div>
          )}
        </div>
      </section>

      {/* 2. Live STAC / EO Query */}
      <section className="rounded-xl border border-slate-800/80 bg-slate-900/50 p-2.5 flex flex-col gap-2.5">
        <div className="flex items-center gap-1.5 text-[11px] font-mono font-semibold uppercase tracking-wider text-cyan-400 px-0.5">
          <Compass className="h-3.5 w-3.5" />
          <span>Canlı Koordinat Sorgusu</span>
        </div>

        {/* Quick presets */}
        <div className="flex flex-wrap gap-1">
          {QUICK_POINTS.map((qp) => (
            <button
              key={qp.label}
              onClick={() => {
                onChangeLiveLat(qp.lat);
                onChangeLiveLon(qp.lon);
                onChangeLiveZoom(qp.zoom);
              }}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-950/80 hover:bg-slate-800 border border-slate-800 hover:border-cyan-500/40 text-[10px] text-slate-300 transition cursor-pointer"
            >
              <MapPin className="h-2.5 w-2.5 text-cyan-400" />
              {qp.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-[10px] text-slate-400">Enlem (Lat)</span>
            <input
              type="number"
              step="0.0001"
              value={liveLat}
              onChange={(e) => onChangeLiveLat(Number(e.target.value))}
              className="w-full rounded-lg bg-slate-950 border border-slate-800 focus:border-cyan-500/60 px-2 py-1.5 font-mono text-[11px] text-slate-100 outline-none"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[10px] text-slate-400">Boylam (Lon)</span>
            <input
              type="number"
              step="0.0001"
              value={liveLon}
              onChange={(e) => onChangeLiveLon(Number(e.target.value))}
              className="w-full rounded-lg bg-slate-950 border border-slate-800 focus:border-cyan-500/60 px-2 py-1.5 font-mono text-[11px] text-slate-100 outline-none"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[10px] text-slate-400">Yarıçap (km)</span>
            <input
              type="number"
              step="0.5"
              min="1"
              max="6"
              value={liveRadius}
              onChange={(e) => onChangeLiveRadius(Number(e.target.value))}
              className="w-full rounded-lg bg-slate-950 border border-slate-800 focus:border-cyan-500/60 px-2 py-1.5 font-mono text-[11px] text-slate-100 outline-none"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[10px] text-slate-400">EO Çözünürlük</span>
            <select
              value={liveZoom}
              onChange={(e) => onChangeLiveZoom(Number(e.target.value))}
              className="w-full rounded-lg bg-slate-950 border border-slate-800 focus:border-cyan-500/60 px-1.5 py-1.5 font-mono text-[11px] text-slate-100 outline-none"
            >
              <option value={18}>Z18 (0.45m)</option>
              <option value={17}>Z17 (0.90m)</option>
              <option value={16}>Z16 (1.80m)</option>
            </select>
          </label>
        </div>

        <div className="flex flex-col gap-1.5 pt-0.5">
          <button
            onClick={onRunLiveS2}
            className="w-full flex items-center justify-center gap-1.5 rounded-lg py-2 px-3 text-xs font-semibold text-cyan-50 bg-gradient-to-r from-cyan-600 to-sky-600 hover:from-cyan-500 hover:to-sky-500 border border-cyan-400/40 shadow-[0_4px_16px_rgba(8,145,178,0.28)] transition cursor-pointer"
          >
            <Satellite className="h-3.5 w-3.5" />
            <span>Canlı Sentinel-2 (T1/T2) Çek</span>
          </button>
          <button
            onClick={onRunLiveEO}
            className="w-full flex items-center justify-center gap-1.5 rounded-lg py-2 px-3 text-xs font-semibold text-amber-50 bg-gradient-to-r from-amber-700/90 to-orange-700/90 hover:from-amber-600 hover:to-orange-600 border border-amber-400/40 shadow-[0_4px_16px_rgba(217,119,6,0.22)] transition cursor-pointer"
          >
            <Crosshair className="h-3.5 w-3.5" />
            <span>Canlı Yüksek Çöz. EO Tespit</span>
          </button>
        </div>
      </section>

      {/* 3. C++20 Engine Tuning */}
      <section className="rounded-xl border border-slate-800/80 bg-slate-900/50 p-2.5 flex flex-col gap-2">
        <button
          onClick={() => setTuningOpen(!tuningOpen)}
          className="flex items-center justify-between w-full text-[11px] font-mono font-semibold uppercase tracking-wider text-cyan-400 px-0.5 cursor-pointer"
        >
          <span className="flex items-center gap-1.5">
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>C++20 Motor Ayarları</span>
          </span>
          {tuningOpen ? <ChevronUp className="h-3.5 w-3.5 text-slate-400" /> : <ChevronDown className="h-3.5 w-3.5 text-slate-400" />}
        </button>

        {tuningOpen && (
          <div className="flex flex-col gap-2.5 pt-1">
            <div className="flex flex-col gap-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-400">Z-Skoru Eşiği</span>
                <span className="font-mono font-semibold text-cyan-300">{changeParams.z_threshold.toFixed(1)}σ</span>
              </div>
              <input
                type="range"
                min="1.2"
                max="4.0"
                step="0.1"
                value={changeParams.z_threshold}
                onChange={(e) => onChangeParams({ ...changeParams, z_threshold: Number(e.target.value) })}
                className="tactical-slider w-full"
              />
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-400">Min CVA Şiddeti</span>
                <span className="font-mono font-semibold text-cyan-300">{changeParams.min_cva.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min="0.05"
                max="0.30"
                step="0.01"
                value={changeParams.min_cva}
                onChange={(e) => onChangeParams({ ...changeParams, min_cva: Number(e.target.value) })}
                className="tactical-slider w-full"
              />
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-400">Min Hotspot Alanı</span>
                <span className="font-mono font-semibold text-cyan-300">{changeParams.min_area_m2} m²</span>
              </div>
              <input
                type="range"
                min="200"
                max="5000"
                step="200"
                value={changeParams.min_area_m2}
                onChange={(e) => onChangeParams({ ...changeParams, min_area_m2: Number(e.target.value) })}
                className="tactical-slider w-full"
              />
            </div>

            <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={changeParams.radiometric_norm}
                onChange={(e) => onChangeParams({ ...changeParams, radiometric_norm: e.target.checked })}
                className="accent-cyan-400 h-3.5 w-3.5 rounded"
              />
              <span>Radyometrik Normalizasyon (T2 → T1)</span>
            </label>

            <button
              onClick={onReanalyze}
              className="w-full flex items-center justify-center gap-1.5 rounded-lg py-1.5 px-3 text-xs font-medium text-cyan-200 bg-slate-800/90 hover:bg-slate-700/90 border border-slate-700 hover:border-cyan-500/50 transition cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>C++20 Yeniden Hesapla</span>
            </button>
          </div>
        )}
      </section>
    </aside>
  );
}
