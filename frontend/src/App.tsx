import { useEffect, useMemo, useState } from 'react';
import { Loader2, AlertTriangle, X } from 'lucide-react';
import { api } from './api';
import type {
  ChangeAnalysisResult,
  ChangeHotspot,
  ChangeParams,
  FusedTarget,
  HealthStatus,
  SceneManifest,
  TabMode,
  TacticalDomain,
  TargetFusionResult,
  UploadResult,
} from './types';
import { TopCommandBar } from './components/TopCommandBar';
import { LeftSidebar } from './components/LeftSidebar';
import { TacticalMapView } from './components/TacticalMapView';
import { SentinelCompareView } from './components/SentinelCompareView';
import { TargetDetectionView } from './components/TargetDetectionView';
import { UploadAnalyzeView } from './components/UploadAnalyzeView';
import { RightIntelPanel } from './components/RightIntelPanel';

export default function App() {
  const [activeTab, setActiveTab] = useState<TabMode>('map');
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [cursorHud, setCursorHud] = useState('MGRS: -- · WGS84: --');

  const [scenes, setScenes] = useState<SceneManifest[]>([]);
  const [manifest, setManifest] = useState<SceneManifest | null>(null);
  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  const [changeData, setChangeData] = useState<ChangeAnalysisResult | null>(null);
  const [targetData, setTargetData] = useState<TargetFusionResult | null>(null);
  const [uploadResult, setUploadResult] = useState<UploadResult | null>(null);
  const [heatmapBust, setHeatmapBust] = useState(Date.now());

  const [liveLat, setLiveLat] = useState(38.8035);
  const [liveLon, setLiveLon] = useState(26.942);
  const [liveRadius, setLiveRadius] = useState(2.2);
  const [liveZoom, setLiveZoom] = useState(17);

  const [changeParams, setChangeParams] = useState<ChangeParams>({
    z_threshold: 2.3,
    min_cva: 0.11,
    min_area_m2: 600,
    radiometric_norm: true,
  });

  const [domainFilter, setDomainFilter] = useState<TacticalDomain>('ALL');
  const [confFilter, setConfFilter] = useState(0.22);
  const [intelTab, setIntelTab] = useState<'hotspots' | 'targets'>('hotspots');
  const [selectedHotspotId, setSelectedHotspotId] = useState<number | null>(null);
  const [selectedTargetId, setSelectedTargetId] = useState<number | null>(null);
  const [panTarget, setPanTarget] = useState<[number, number] | null>(null);

  const [loadingMsg, setLoadingMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const filteredTargets = useMemo(() => {
    const all = targetData?.targets ?? [];
    return all.filter(
      (t) =>
        (domainFilter === 'ALL' || t.tactical_domain === domainFilter) &&
        t.confidence >= confFilter
    );
  }, [targetData, domainFilter, confFilter]);

  const loadScene = async (id: string) => {
    setLoadingMsg(`Gerçek uydu sahnesi yükleniyor (${id})...`);
    setErrorMsg(null);
    try {
      const payload = await api.sceneDetail(id);
      setManifest(payload.manifest);
      setBaseUrl(payload.base_url);
      setChangeData(payload.change);
      setTargetData(payload.targets);
      setHeatmapBust(Date.now());
      setSelectedHotspotId(null);
      setSelectedTargetId(null);
      if (payload.manifest.center) {
        setLiveLat(Number(payload.manifest.center[0].toFixed(5)));
        setLiveLon(Number(payload.manifest.center[1].toFixed(5)));
      }
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Sahne yüklenemedi');
    } finally {
      setLoadingMsg(null);
    }
  };

  useEffect(() => {
    (async () => {
      try {
        const [h, sc] = await Promise.all([api.health(), api.scenes()]);
        setHealth(h);
        setScenes(sc.scenes);
        if (sc.scenes.length > 0) {
          await loadScene(sc.scenes[0].id);
        }
      } catch (e) {
        setErrorMsg(e instanceof Error ? e.message : 'Sunucu bağlantısı başarısız');
      }
    })();
  }, []);

  const handleTabChange = (tab: TabMode) => {
    setActiveTab(tab);
    if (tab === 'change') setIntelTab('hotspots');
    if (tab === 'targets' || tab === 'upload') setIntelTab('targets');
  };

  const handleReanalyze = async () => {
    if (!manifest) return;
    setLoadingMsg('C++20 5-Bantlı CVA + CCL motoru yeniden hesaplıyor...');
    setErrorMsg(null);
    try {
      const res = await api.reanalyzeChange(manifest.id, changeParams);
      setChangeData(res.change);
      setHeatmapBust(Date.now());
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Yeniden analiz başarısız');
    } finally {
      setLoadingMsg(null);
    }
  };

  const handleLiveS2 = async () => {
    setLoadingMsg(`ESA Sentinel-2 L2A STAC sorgulanıyor (${liveLat.toFixed(4)}, ${liveLon.toFixed(4)})...`);
    setErrorMsg(null);
    try {
      const res = await api.liveSentinel2(liveLat, liveLon, liveRadius, changeParams);
      setManifest(res.manifest);
      setBaseUrl(res.base_url);
      setChangeData(res.change);
      setHeatmapBust(Date.now());
      setActiveTab('change');
      setIntelTab('hotspots');
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Canlı Sentinel-2 sorgusu başarısız');
    } finally {
      setLoadingMsg(null);
    }
  };

  const handleLiveEO = async () => {
    setLoadingMsg('Yüksek çözünürlüklü uydu mozaiği indiriliyor ve YOLO11-OBB + C++20 çalışıyor...');
    setErrorMsg(null);
    try {
      const res = await api.liveAerialDetect(liveLat, liveLon, liveZoom, confFilter);
      setManifest((prev) => ({
        ...(prev ?? {
          id: res.run_id,
          name: `Canlı EO (${liveLat.toFixed(4)}°N, ${liveLon.toFixed(4)}°E)`,
          region: 'Canlı EO Sorgusu',
          type: 'LIVE_EO',
          center: [liveLat, liveLon],
        }),
        aerial: res.aerial,
      }));
      setBaseUrl(res.base_url);
      setTargetData(res.targets);
      setActiveTab('targets');
      setIntelTab('targets');
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Canlı EO tespiti başarısız');
    } finally {
      setLoadingMsg(null);
    }
  };

  const handleRunUpload = async (file: File, lat: number, lon: number, gsd: number, conf: number) => {
    setLoadingMsg('Yüklenen görüntü üzerinde YOLO11-OBB + C++20 füzyonu çalışıyor...');
    setErrorMsg(null);
    try {
      const res = await api.uploadDetect(file, lat, lon, gsd, conf);
      setUploadResult(res);
      setTargetData(res.targets);
      setDomainFilter('ALL');
      setConfFilter(conf);
      setIntelTab('targets');
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Yükleme analizi başarısız');
    } finally {
      setLoadingMsg(null);
    }
  };

  const handleSelectHotspot = (h: ChangeHotspot) => {
    setSelectedHotspotId(h.id);
    setPanTarget([h.centroid_geo.lat, h.centroid_geo.lon]);
  };

  const handleSelectTarget = (t: FusedTarget) => {
    setSelectedTargetId(t.id);
    setPanTarget([t.centroid_geo.lat, t.centroid_geo.lon]);
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-[#050910] text-slate-100 overflow-hidden">
      <TopCommandBar
        activeTab={activeTab}
        onTabChange={handleTabChange}
        health={health}
        cursorHud={cursorHud}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <LeftSidebar
          scenes={scenes}
          currentSceneId={manifest?.id ?? null}
          onSelectScene={loadScene}
          liveLat={liveLat}
          liveLon={liveLon}
          liveRadius={liveRadius}
          liveZoom={liveZoom}
          onChangeLiveLat={setLiveLat}
          onChangeLiveLon={setLiveLon}
          onChangeLiveRadius={setLiveRadius}
          onChangeLiveZoom={setLiveZoom}
          onRunLiveS2={handleLiveS2}
          onRunLiveEO={handleLiveEO}
          changeParams={changeParams}
          onChangeParams={setChangeParams}
          onReanalyze={handleReanalyze}
        />

        <main className="flex-1 min-w-0 relative flex flex-col overflow-hidden bg-[#04080f]">
          {/* Keep Leaflet mounted so zooming/panning persists across tab switches */}
          <div className={activeTab === 'map' ? 'flex-1 flex' : 'hidden'}>
            <TacticalMapView
              manifest={manifest}
              baseUrl={baseUrl}
              changeData={changeData}
              targetData={targetData}
              panTarget={panTarget}
              onCursorMove={setCursorHud}
              onPickCoord={(lat, lon, mgrs) => {
                setLiveLat(Number(lat.toFixed(5)));
                setLiveLon(Number(lon.toFixed(5)));
                if (mgrs) setCursorHud(`MGRS: ${mgrs}`);
              }}
            />
          </div>

          {activeTab === 'change' && (
            <SentinelCompareView
              manifest={manifest}
              baseUrl={baseUrl}
              changeData={changeData}
              heatmapBust={heatmapBust}
              selectedHotspotId={selectedHotspotId}
            />
          )}

          {activeTab === 'targets' && (
            <TargetDetectionView
              aerial={manifest?.aerial ?? null}
              baseUrl={baseUrl}
              targets={targetData?.targets ?? []}
              domainFilter={domainFilter}
              confFilter={confFilter}
              selectedTargetId={selectedTargetId}
              onDomainChange={setDomainFilter}
              onConfChange={setConfFilter}
              onSelectTarget={handleSelectTarget}
            />
          )}

          {activeTab === 'upload' && (
            <UploadAnalyzeView
              defaultLat={liveLat}
              defaultLon={liveLon}
              uploadResult={uploadResult}
              onRunUpload={handleRunUpload}
            />
          )}

          {/* Error Toast */}
          {errorMsg && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-[900] max-w-lg flex items-center gap-2.5 px-4 py-2.5 rounded-xl bg-rose-950/95 border border-rose-500/60 text-rose-100 text-xs shadow-2xl backdrop-blur-md">
              <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
              <span className="leading-snug">{errorMsg}</span>
              <button onClick={() => setErrorMsg(null)} className="p-0.5 hover:bg-rose-900 rounded cursor-pointer">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Loading Overlay */}
          {loadingMsg && (
            <div className="absolute inset-0 z-[950] bg-slate-950/80 backdrop-blur-sm flex flex-col items-center justify-center gap-3">
              <div className="h-12 w-12 rounded-2xl bg-cyan-950/70 border border-cyan-400/50 flex items-center justify-center shadow-[0_0_30px_rgba(34,211,238,0.25)]">
                <Loader2 className="h-6 w-6 text-cyan-300 animate-spin" />
              </div>
              <div className="font-mono text-xs text-cyan-200 px-4 text-center max-w-md">{loadingMsg}</div>
            </div>
          )}
        </main>

        <RightIntelPanel
          sceneId={manifest?.id ?? null}
          changeData={changeData}
          targetData={targetData}
          filteredTargets={filteredTargets}
          intelTab={intelTab}
          onIntelTabChange={setIntelTab}
          selectedHotspotId={selectedHotspotId}
          selectedTargetId={selectedTargetId}
          onSelectHotspot={handleSelectHotspot}
          onSelectTarget={handleSelectTarget}
        />
      </div>
    </div>
  );
}
