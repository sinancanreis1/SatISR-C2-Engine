import { useCallback, useEffect, useRef, useState } from 'react';
import { FileImage, Sparkles, UploadCloud } from 'lucide-react';
import type { UploadResult } from '../types';

interface Props {
  defaultLat: number;
  defaultLon: number;
  uploadResult: UploadResult | null;
  onRunUpload: (file: File, lat: number, lon: number, gsdM: number, conf: number) => void;
}

const DOMAIN_COLORS: Record<string, string> = {
  AIR: '#22d3ee',
  MARITIME: '#3b82f6',
  GROUND: '#f59e0b',
  INFRASTRUCTURE: '#a78bfa',
};

const GSD_PRESETS = [
  { label: 'İHA / Drone (0.15m)', val: 0.15 },
  { label: 'Yakın Sokak (0.20m)', val: 0.2 },
  { label: 'Yüksek Uydu (0.45m)', val: 0.45 },
  { label: 'Uydu Z17 (0.90m)', val: 0.9 },
];

export function UploadAnalyzeView({ defaultLat, defaultLon, uploadResult, onRunUpload }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [lat, setLat] = useState(defaultLat);
  const [lon, setLon] = useState(defaultLon);
  const [gsd, setGsd] = useState(0.2);
  const [conf, setConf] = useState(0.22);

  const imgRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const drawOBBs = useCallback(() => {
    const img = imgRef.current;
    const canvas = canvasRef.current;
    if (!img || !canvas || !uploadResult || !img.clientWidth) return;

    canvas.width = img.clientWidth;
    canvas.height = img.clientHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const sx = canvas.width / uploadResult.width;
    const sy = canvas.height / uploadResult.height;

    for (const t of uploadResult.targets.targets || []) {
      const col = DOMAIN_COLORS[t.tactical_domain] || '#22d3ee';
      const pts = t.corners_px;
      if (!pts || pts.length !== 4) continue;

      ctx.beginPath();
      ctx.moveTo(pts[0][0] * sx, pts[0][1] * sy);
      for (let i = 1; i < 4; i++) ctx.lineTo(pts[i][0] * sx, pts[i][1] * sy);
      ctx.closePath();

      ctx.fillStyle = `${col}24`;
      ctx.fill();
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.8;
      ctx.stroke();

      const lx = Math.min(...pts.map((p) => p[0])) * sx;
      const ly = Math.max(13, Math.min(...pts.map((p) => p[1])) * sy - 4);
      const label = `#${t.id} ${t.class_name} ${Math.round(t.confidence * 100)}% (${t.length_m.toFixed(1)}m)`;
      ctx.font = '600 10px "JetBrains Mono", monospace';
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(5, 10, 18, 0.85)';
      ctx.fillRect(lx - 2, ly - 10, tw + 6, 13);
      ctx.fillStyle = col;
      ctx.fillText(label, lx + 1, ly);
    }
  }, [uploadResult]);

  useEffect(() => {
    drawOBBs();
    window.addEventListener('resize', drawOBBs);
    return () => window.removeEventListener('resize', drawOBBs);
  }, [drawOBBs]);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) setFile(f);
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 tactical-grid-bg">
      <div className="max-w-4xl mx-auto flex flex-col gap-4">
        {/* Upload & Parameters Card */}
        <div className="rounded-2xl border border-slate-800/90 bg-slate-950/85 backdrop-blur-xl p-5 shadow-2xl">
          <div className="flex items-start justify-between gap-3 mb-4">
            <div>
              <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
                <UploadCloud className="h-5 w-5 text-cyan-400" />
                <span>Gerçek İHA / Uydu Görüntüsü veya GeoTIFF Analizi</span>
              </h2>
              <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                Kuşbakışı İHA fotoğrafı (<code className="text-cyan-300">.jpg</code>,{' '}
                <code className="text-cyan-300">.png</code>) veya coğrafi referanslı{' '}
                <code className="text-cyan-300">.tif / .tiff</code> (GeoTIFF) yükle. YOLO11n-OBB + C++20 Skew-IoU Rotated NMS &amp; NATO MGRS motoru anında hedefleri tespit eder.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Drag & Drop Zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`lg:col-span-5 rounded-xl border-2 border-dashed p-5 flex flex-col items-center justify-center text-center cursor-pointer transition ${
                dragOver
                  ? 'border-cyan-400 bg-cyan-950/35'
                  : file
                  ? 'border-emerald-500/60 bg-emerald-950/20'
                  : 'border-slate-700 hover:border-cyan-500/60 bg-slate-900/50'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".png,.jpg,.jpeg,.tif,.tiff,.webp"
                onChange={(e) => setFile(e.target.files?.[0] || null)}
                className="hidden"
              />
              {file ? (
                <>
                  <FileImage className="h-9 w-9 text-emerald-400 mb-2" />
                  <div className="text-xs font-semibold text-emerald-200 break-all">{file.name}</div>
                  <div className="text-[11px] font-mono text-slate-400 mt-1">
                    {(file.size / 1024).toFixed(1)} KB · Değiştirmek için tıkla
                  </div>
                </>
              ) : (
                <>
                  <UploadCloud className="h-9 w-9 text-cyan-400 mb-2" />
                  <div className="text-xs font-semibold text-slate-200">
                    Dosyayı buraya sürükle veya tıkla
                  </div>
                  <div className="text-[11px] text-slate-500 mt-1">
                    PNG, JPG, WEBP veya coğrafi GeoTIFF (.tif)
                  </div>
                </>
              )}
            </div>

            {/* Parameters */}
            <div className="lg:col-span-7 flex flex-col justify-between gap-3">
              <div className="grid grid-cols-2 gap-2.5">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-400">Referans Enlem (GeoTIFF değilse)</span>
                  <input
                    type="number"
                    step="0.0001"
                    value={lat}
                    onChange={(e) => setLat(Number(e.target.value))}
                    className="rounded-lg bg-slate-900 border border-slate-700/80 focus:border-cyan-400 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-400">Referans Boylam</span>
                  <input
                    type="number"
                    step="0.0001"
                    value={lon}
                    onChange={(e) => setLon(Number(e.target.value))}
                    className="rounded-lg bg-slate-900 border border-slate-700/80 focus:border-cyan-400 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-400">Tahmini GSD (m/piksel)</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.05"
                    max="20"
                    value={gsd}
                    onChange={(e) => setGsd(Number(e.target.value))}
                    className="rounded-lg bg-slate-900 border border-slate-700/80 focus:border-cyan-400 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-400">Güven Eşiği</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.10"
                    max="0.90"
                    value={conf}
                    onChange={(e) => setConf(Number(e.target.value))}
                    className="rounded-lg bg-slate-900 border border-slate-700/80 focus:border-cyan-400 px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none"
                  />
                </label>
              </div>

              {/* Quick GSD presets */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10.5px] text-slate-500">Hızlı GSD:</span>
                {GSD_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => setGsd(p.val)}
                    className={`px-2 py-0.5 rounded-md text-[10.5px] font-mono border transition cursor-pointer ${
                      gsd === p.val
                        ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              <button
                disabled={!file}
                onClick={() => file && onRunUpload(file, lat, lon, gsd, conf)}
                className="w-full flex items-center justify-center gap-2 rounded-xl py-2.5 px-4 text-xs font-semibold text-white bg-gradient-to-r from-cyan-600 to-sky-600 hover:from-cyan-500 hover:to-sky-500 disabled:opacity-40 disabled:cursor-not-allowed border border-cyan-400/40 shadow-[0_6px_22px_rgba(8,145,178,0.3)] transition cursor-pointer"
              >
                <Sparkles className="h-4 w-4" />
                <span>YOLO11-OBB + C++20 Analizini Çalıştır</span>
              </button>
            </div>
          </div>
        </div>

        {/* Result Preview */}
        {uploadResult && (
          <div className="rounded-2xl border border-slate-800/90 bg-slate-950/85 p-4 shadow-2xl flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="font-semibold text-slate-100">
                Analiz Sonucu: <span className="text-cyan-300 font-mono">{uploadResult.filename}</span>
              </div>
              <div className="flex items-center gap-2 font-mono text-[11px]">
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  {uploadResult.targets.fused_count} OBB Hedef
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-900 text-slate-300 border border-slate-700">
                  {uploadResult.width}×{uploadResult.height}px · GSD {uploadResult.gsd_m}m
                </span>
                {uploadResult.is_geotiff && (
                  <span className="px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                    GeoTIFF CRS
                  </span>
                )}
              </div>
            </div>

            <div className="flex justify-center">
              <div className="relative inline-block rounded-xl overflow-hidden border border-slate-700/80">
                <img
                  ref={imgRef}
                  src={uploadResult.image_url}
                  alt="Upload Result"
                  onLoad={drawOBBs}
                  className="block max-w-full max-h-[58vh] w-auto h-auto"
                />
                <canvas ref={canvasRef} className="absolute inset-0 w-full h-full pointer-events-none" />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
