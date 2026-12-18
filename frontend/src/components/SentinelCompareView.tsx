import { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, Flame, Info, MoveHorizontal } from 'lucide-react';
import type { ChangeAnalysisResult, SceneManifest, SpectralBand } from '../types';

interface Props {
  manifest: SceneManifest | null;
  baseUrl: string | null;
  changeData: ChangeAnalysisResult | null;
  heatmapBust: number;
  selectedHotspotId: number | null;
}

const BANDS: { id: SpectralBand; label: string; desc: string }[] = [
  { id: 'rgb', label: 'True Color (RGB)', desc: 'İnsan gözü görünür ışık (B04-B03-B02)' },
  { id: 'fcir', label: 'False Color IR', desc: 'Kızılötesi kamuflaj kırıcı: canlı bitki parlak kırmızı, beton/metal gri' },
  { id: 'ndvi', label: 'NDVI (Bitki)', desc: 'Bitki yoğunluğu indeksi — yeni açılan yol ve temizlenen ormanı gösterir' },
  { id: 'ndbi', label: 'NDBI (Yapı/Metal)', desc: 'SWIR yapılaşma indeksi — beton, tesis, hangar ve hafriyatı parlatır' },
];

const SEV_COLORS: Record<string, string> = {
  CRITICAL: '#f43f5e',
  HIGH: '#f59e0b',
  MODERATE: '#22d3ee',
};

export function SentinelCompareView({
  manifest,
  baseUrl,
  changeData,
  heatmapBust,
  selectedHotspotId,
}: Props) {
  const [band, setBand] = useState<SpectralBand>('rgb');
  const [swipePct, setSwipePct] = useState(50);
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [showBoxes, setShowBoxes] = useState(true);
  const [dragging, setDragging] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const imgT2Ref = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const drawBoxes = useCallback(() => {
    const img = imgT2Ref.current;
    const canvas = canvasRef.current;
    if (!img || !canvas || !img.clientWidth) return;
    canvas.width = img.clientWidth;
    canvas.height = img.clientHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (!showBoxes || !changeData) return;
    const sx = canvas.width / changeData.width;
    const sy = canvas.height / changeData.height;

    for (const h of changeData.hotspots || []) {
      const [x1, y1, x2, y2] = h.bbox_px;
      const isSel = h.id === selectedHotspotId;
      const col = SEV_COLORS[h.severity] || '#22d3ee';
      ctx.strokeStyle = isSel ? '#ffffff' : col;
      ctx.lineWidth = isSel ? 2.6 : 1.5;
      ctx.strokeRect(x1 * sx, y1 * sy, (x2 - x1 + 1) * sx, (y2 - y1 + 1) * sy);

      ctx.font = '600 10px "JetBrains Mono", monospace';
      const lbl = `#${h.id} ${Math.round(h.area_m2).toLocaleString('tr-TR')}m²`;
      const tw = ctx.measureText(lbl).width;
      const lx = x1 * sx;
      const ly = Math.max(12, y1 * sy - 3);
      ctx.fillStyle = 'rgba(5, 10, 18, 0.8)';
      ctx.fillRect(lx, ly - 10, tw + 6, 12);
      ctx.fillStyle = isSel ? '#ffffff' : col;
      ctx.fillText(lbl, lx + 3, ly);
    }
  }, [changeData, showBoxes, selectedHotspotId]);

  useEffect(() => {
    drawBoxes();
    window.addEventListener('resize', drawBoxes);
    return () => window.removeEventListener('resize', drawBoxes);
  }, [drawBoxes]);

  const updateSwipeFromClientX = (clientX: number) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    setSwipePct(pct);
  };

  if (!manifest?.t1 || !manifest?.t2 || !baseUrl) {
    return (
      <div className="flex-1 flex items-center justify-center text-slate-400 text-sm tactical-grid-bg">
        Sentinel-2 çok-zamanlı sahne seçilmedi.
      </div>
    );
  }

  const activeBandInfo = BANDS.find((b) => b.id === band)!;

  return (
    <div className="flex-1 flex flex-col overflow-hidden tactical-grid-bg">
      {/* Spectral Toolbar */}
      <div className="px-3.5 py-2.5 border-b border-slate-800/80 bg-slate-950/85 backdrop-blur-lg flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          {BANDS.map((b) => (
            <button
              key={b.id}
              onClick={() => setBand(b.id)}
              title={b.desc}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                band === b.id
                  ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200 shadow-[0_0_12px_rgba(34,211,238,0.16)]'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
              }`}
            >
              {b.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={() => setShowHeatmap((s) => !s)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
              showHeatmap
                ? 'bg-orange-500/15 border-orange-400/50 text-orange-300'
                : 'bg-slate-900 border-slate-800 text-slate-400'
            }`}
          >
            <Flame className="h-3.5 w-3.5" /> CVA Isı Haritası
          </button>
          <button
            onClick={() => setShowBoxes((s) => !s)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
              showBoxes
                ? 'bg-cyan-500/15 border-cyan-400/50 text-cyan-300'
                : 'bg-slate-900 border-slate-800 text-slate-400'
            }`}
          >
            <Eye className="h-3.5 w-3.5" /> Kutular
          </button>
          <div className="hidden xl:flex items-center gap-2 text-[11px] text-slate-400">
            <span className="font-mono">T1↔T2</span>
            <input
              type="range"
              min={0}
              max={100}
              value={swipePct}
              onChange={(e) => setSwipePct(Number(e.target.value))}
              className="tactical-slider w-24"
            />
          </div>
        </div>
      </div>

      {/* Band Explanation Strip */}
      <div className="px-3.5 py-1.5 bg-cyan-950/25 border-b border-slate-800/60 flex items-center gap-2 text-[11px] text-cyan-200/90">
        <Info className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
        <span>
          <strong>{activeBandInfo.label}:</strong> {activeBandInfo.desc} · Görüntü üzerindeki mavi çizgiyi farenle sürükleyerek T1/T2 tarihlerini karşılaştır.
        </span>
      </div>

      {/* Interactive Split-Screen Curtain */}
      <div className="flex-1 flex items-center justify-center p-4 overflow-hidden">
        <div
          ref={stageRef}
          onMouseDown={(e) => {
            setDragging(true);
            updateSwipeFromClientX(e.clientX);
          }}
          onMouseMove={(e) => dragging && updateSwipeFromClientX(e.clientX)}
          onMouseUp={() => setDragging(false)}
          onMouseLeave={() => setDragging(false)}
          className="relative inline-block rounded-xl overflow-hidden border border-slate-700/80 shadow-[0_20px_60px_rgba(0,0,0,0.75)] select-none cursor-ew-resize"
          style={{ maxHeight: 'calc(100vh - 210px)' }}
        >
          <img
            ref={imgT2Ref}
            src={`${baseUrl}/${manifest.t2.views[band]}`}
            alt="Sentinel-2 T2"
            onLoad={drawBoxes}
            draggable={false}
            className="block max-w-full w-auto h-auto"
            style={{ maxHeight: 'calc(100vh - 212px)' }}
          />

          {/* T1 Clipped Overlay */}
          <div
            className="absolute inset-0 overflow-hidden pointer-events-none"
            style={{ clipPath: `inset(0 ${100 - swipePct}% 0 0)` }}
          >
            <img
              src={`${baseUrl}/${manifest.t1.views[band]}`}
              alt="Sentinel-2 T1"
              draggable={false}
              className="w-full h-full object-contain"
            />
          </div>

          {/* CVA Heatmap */}
          {showHeatmap && (
            <img
              src={`${baseUrl}/cva_heatmap.png?t=${heatmapBust}`}
              alt="CVA Heatmap"
              draggable={false}
              className="absolute inset-0 w-full h-full pointer-events-none"
            />
          )}

          {/* Hotspot Bounding Boxes */}
          <canvas ref={canvasRef} className="absolute inset-0 w-full h-full pointer-events-none" />

          {/* Glowing Swipe Divider + Handle */}
          <div
            className="absolute top-0 bottom-0 w-0.5 bg-cyan-400 shadow-[0_0_14px_#22d3ee] pointer-events-none"
            style={{ left: `${swipePct}%` }}
          >
            <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 h-8 w-8 rounded-full bg-slate-950/90 border border-cyan-400 flex items-center justify-center shadow-[0_0_16px_rgba(34,211,238,0.5)]">
              <MoveHorizontal className="h-4 w-4 text-cyan-300" />
            </div>
          </div>

          {/* Epoch Badges */}
          <div className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-lg bg-slate-950/85 backdrop-blur-md border border-cyan-500/40 font-mono text-[11px] text-cyan-300 pointer-events-none">
            T1: {manifest.t1.date} · {manifest.t1.platform} (bulut %{manifest.t1.cloud_cover})
          </div>
          <div className="absolute top-2.5 right-2.5 px-2.5 py-1 rounded-lg bg-slate-950/85 backdrop-blur-md border border-amber-500/40 font-mono text-[11px] text-amber-300 pointer-events-none">
            T2: {manifest.t2.date} · {manifest.t2.platform} (bulut %{manifest.t2.cloud_cover})
          </div>
        </div>
      </div>

      {/* Metadata Footer */}
      <div className="px-3.5 py-2 border-t border-slate-800/80 bg-slate-950/90 font-mono text-[10.5px] text-slate-400 flex flex-wrap justify-between gap-2">
        <span>T1: <strong className="text-slate-200">{manifest.t1.scene_id}</strong></span>
        <span>T2: <strong className="text-slate-200">{manifest.t2.scene_id}</strong></span>
        <span>
          MGRS: <strong className="text-cyan-300">{manifest.t2.mgrs_tile}</strong> · GSD:{' '}
          <strong className="text-slate-200">{manifest.t1.geo_transform.gsd_m.toFixed(1)}m</strong> ·{' '}
          {manifest.t1.width}×{manifest.t1.height}px
        </span>
      </div>
    </div>
  );
}
