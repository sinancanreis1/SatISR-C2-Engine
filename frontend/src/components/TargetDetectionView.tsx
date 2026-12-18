import { useCallback, useEffect, useRef, useState } from 'react';
import { Crosshair, Tag } from 'lucide-react';
import type { AerialMeta, FusedTarget, TacticalDomain } from '../types';

interface Props {
  aerial: AerialMeta | null;
  baseUrl: string | null;
  targets: FusedTarget[];
  domainFilter: TacticalDomain;
  confFilter: number;
  selectedTargetId: number | null;
  onDomainChange: (d: TacticalDomain) => void;
  onConfChange: (c: number) => void;
  onSelectTarget: (t: FusedTarget) => void;
}

const DOMAIN_COLORS: Record<string, string> = {
  AIR: '#22d3ee',
  MARITIME: '#3b82f6',
  GROUND: '#f59e0b',
  INFRASTRUCTURE: '#a78bfa',
};

const DOMAINS: { id: TacticalDomain; label: string }[] = [
  { id: 'ALL', label: 'TÜMÜ' },
  { id: 'AIR', label: 'HAVA' },
  { id: 'MARITIME', label: 'DENİZ' },
  { id: 'GROUND', label: 'KARA' },
  { id: 'INFRASTRUCTURE', label: 'ALTYAPI' },
];

export function TargetDetectionView({
  aerial,
  baseUrl,
  targets,
  domainFilter,
  confFilter,
  selectedTargetId,
  onDomainChange,
  onConfChange,
  onSelectTarget,
}: Props) {
  const [showLabels, setShowLabels] = useState(true);
  const imgRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const filtered = targets.filter(
    (t) =>
      (domainFilter === 'ALL' || t.tactical_domain === domainFilter) &&
      t.confidence >= confFilter
  );

  const drawOBBs = useCallback(() => {
    const img = imgRef.current;
    const canvas = canvasRef.current;
    if (!img || !canvas || !aerial || !img.clientWidth) return;

    canvas.width = img.clientWidth;
    canvas.height = img.clientHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const sx = canvas.width / aerial.width;
    const sy = canvas.height / aerial.height;

    for (const t of filtered) {
      const col = DOMAIN_COLORS[t.tactical_domain] || '#22d3ee';
      const isSel = t.id === selectedTargetId;
      const pts = t.corners_px;
      if (!pts || pts.length !== 4) continue;

      ctx.beginPath();
      ctx.moveTo(pts[0][0] * sx, pts[0][1] * sy);
      for (let i = 1; i < 4; i++) ctx.lineTo(pts[i][0] * sx, pts[i][1] * sy);
      ctx.closePath();

      ctx.fillStyle = isSel ? 'rgba(255,255,255,0.24)' : `${col}24`;
      ctx.fill();
      ctx.strokeStyle = isSel ? '#ffffff' : col;
      ctx.lineWidth = isSel ? 2.8 : 1.7;
      ctx.stroke();

      if (showLabels || isSel) {
        const lx = Math.min(...pts.map((p) => p[0])) * sx;
        const ly = Math.max(13, Math.min(...pts.map((p) => p[1])) * sy - 4);
        const label = `#${t.id} ${t.class_name} ${Math.round(t.confidence * 100)}% · ${t.length_m.toFixed(0)}m`;
        ctx.font = '600 10px "JetBrains Mono", monospace';
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = 'rgba(5, 10, 18, 0.86)';
        ctx.fillRect(lx - 2, ly - 10, tw + 6, 13);
        ctx.fillStyle = isSel ? '#ffffff' : col;
        ctx.fillText(label, lx + 1, ly);
      }
    }
  }, [aerial, filtered, selectedTargetId, showLabels]);

  useEffect(() => {
    drawOBBs();
    window.addEventListener('resize', drawOBBs);
    return () => window.removeEventListener('resize', drawOBBs);
  }, [drawOBBs]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || !aerial) return;
    const rect = canvas.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * aerial.width;
    const py = ((e.clientY - rect.top) / rect.height) * aerial.height;

    let closest: FusedTarget | null = null;
    let bestD = 45;
    for (const t of filtered) {
      const d = Math.hypot(t.obb.cx - px, t.obb.cy - py);
      if (d < bestD) {
        bestD = d;
        closest = t;
      }
    }
    if (closest) onSelectTarget(closest);
  };

  if (!aerial || !baseUrl) {
    return (
      <div className="flex-1 flex items-center justify-center text-slate-400 text-sm tactical-grid-bg">
        Yüksek çözünürlüklü EO hedef görüntüsü bulunamadı.
      </div>
    );
  }

  const selectedObj = filtered.find((t) => t.id === selectedTargetId) || null;

  return (
    <div className="flex-1 flex flex-col overflow-hidden tactical-grid-bg">
      {/* Toolbar */}
      <div className="px-3.5 py-2.5 border-b border-slate-800/80 bg-slate-950/85 backdrop-blur-lg flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          {DOMAINS.map((d) => {
            const count =
              d.id === 'ALL'
                ? targets.filter((t) => t.confidence >= confFilter).length
                : targets.filter((t) => t.tactical_domain === d.id && t.confidence >= confFilter).length;
            const active = domainFilter === d.id;
            return (
              <button
                key={d.id}
                onClick={() => onDomainChange(d.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer flex items-center gap-1.5 ${
                  active
                    ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                    : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                <span>{d.label}</span>
                <span className="font-mono text-[10px] opacity-75">{count}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 text-[11px] text-slate-300">
            <span className="text-slate-400">Min Güven:</span>
            <span className="font-mono font-semibold text-cyan-300 w-8">{confFilter.toFixed(2)}</span>
            <input
              type="range"
              min={0.15}
              max={0.85}
              step={0.02}
              value={confFilter}
              onChange={(e) => onConfChange(Number(e.target.value))}
              className="tactical-slider w-28"
            />
          </div>
          <button
            onClick={() => setShowLabels((s) => !s)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
              showLabels
                ? 'bg-cyan-500/15 border-cyan-400/50 text-cyan-300'
                : 'bg-slate-900 border-slate-800 text-slate-400'
            }`}
          >
            <Tag className="h-3 w-3" /> Etiketler
          </button>
        </div>
      </div>

      {/* Main High-Res EO Stage */}
      <div className="flex-1 flex items-center justify-center p-4 overflow-hidden relative">
        <div
          className="relative inline-block rounded-xl overflow-hidden border border-slate-700/80 shadow-[0_20px_60px_rgba(0,0,0,0.75)]"
          style={{ maxHeight: 'calc(100vh - 190px)' }}
        >
          <img
            ref={imgRef}
            src={`${baseUrl}/${aerial.image}`}
            alt="High-Res Satellite EO"
            onLoad={drawOBBs}
            className="block max-w-full w-auto h-auto"
            style={{ maxHeight: 'calc(100vh - 192px)' }}
          />
          <canvas
            ref={canvasRef}
            onClick={handleCanvasClick}
            className="absolute inset-0 w-full h-full cursor-crosshair"
          />

          {/* Selected Target HUD Card */}
          {selectedObj && (
            <div className="absolute bottom-3 left-3 px-3 py-2 rounded-xl bg-slate-950/90 backdrop-blur-md border border-cyan-400/50 shadow-2xl text-xs flex items-center gap-3">
              <Crosshair className="h-4 w-4 text-cyan-400 shrink-0" />
              <div className="font-mono text-[11px] leading-snug">
                <div className="text-slate-100 font-semibold">
                  #{selectedObj.id} {selectedObj.class_name.toUpperCase()} ({(selectedObj.confidence * 100).toFixed(1)}%)
                </div>
                <div className="text-cyan-300">{selectedObj.mgrs}</div>
                <div className="text-slate-400">
                  {selectedObj.length_m.toFixed(1)}m × {selectedObj.width_m.toFixed(1)}m · Baş {selectedObj.heading_deg.toFixed(0)}° · {selectedObj.mil_symbol}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Footer Metadata */}
      <div className="px-3.5 py-2 border-t border-slate-800/80 bg-slate-950/90 font-mono text-[10.5px] text-slate-400 flex flex-wrap justify-between gap-2">
        <span>Kaynak: <strong className="text-slate-200">{aerial.source}</strong></span>
        <span>
          GSD: <strong className="text-cyan-300">{aerial.gsd_m} m/px</strong> · Z{aerial.zoom} · {aerial.width}×{aerial.height}px
        </span>
        <span>
          Merkez: <strong className="text-slate-200">{aerial.center.lat.toFixed(5)}°N, {aerial.center.lon.toFixed(5)}°E</strong>
        </span>
      </div>
    </div>
  );
}
