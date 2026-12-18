// SatISR-GeoIntel Tactical C2 Console Logic

const state = {
  scenes: [],
  currentSceneId: null,
  currentBaseUrl: null,
  manifest: null,
  changeData: null,
  targetData: null,
  bandMode: "rgb",
  domainFilter: "ALL",
  confFilter: 0.22,
  intelTab: "hotspots",
  selectedHotspotId: null,
  selectedTargetId: null,
  uploadTargets: null,
  map: null,
  layers: { sat: null, topo: null, overlayGroup: null, pickMarker: null },
};

const DOMAIN_COLORS = {
  AIR: "#22d3ee",
  MARITIME: "#3b82f6",
  GROUND: "#f59e0b",
  INFRASTRUCTURE: "#a78bfa",
};

const SEV_COLORS = {
  CRITICAL: "#ef4444",
  HIGH: "#f59e0b",
  MODERATE: "#22d3ee",
};

function escapeHtml(v) {
  return String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// Lightweight client-side WGS84 -> MGRS for smooth 60fps cursor HUD
function approxMgrsString(lat, lon) {
  const zone = Math.floor((lon + 180) / 6) + 1;
  const bands = "CDEFGHJKLMNPQRSTUVWX";
  const bIdx = Math.max(0, Math.min(19, Math.floor((lat + 80) / 8)));
  return `${zone}${bands[bIdx]} · ${lat.toFixed(5)}°N, ${lon.toFixed(5)}°E`;
}

function setLoading(show, text = "İşleniyor...") {
  const el = document.getElementById("loading-overlay");
  document.getElementById("loading-text").textContent = text;
  el.classList.toggle("hidden", !show);
}

function switchTab(tabName) {
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabName));
  document.querySelectorAll(".tab-view").forEach((v) => v.classList.toggle("active", v.id === `view-${tabName}`));
  if (tabName === "map" && state.map) {
    setTimeout(() => state.map.invalidateSize(), 60);
  }
  if (tabName === "change") {
    state.intelTab = "hotspots";
    syncIntelTabs();
    setTimeout(drawHotspotsOverlay, 60);
  }
  if (tabName === "targets") {
    state.intelTab = "targets";
    syncIntelTabs();
    setTimeout(drawTargetsOverlay, 60);
  }
}

function syncIntelTabs() {
  document.getElementById("btn-intel-hotspots").classList.toggle("active", state.intelTab === "hotspots");
  document.getElementById("btn-intel-targets").classList.toggle("active", state.intelTab === "targets");
  renderIntelList();
}

function initMap() {
  state.map = L.map("leaflet-map", { zoomControl: true }).setView([39.5, 29.2], 6);

  state.layers.sat = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    { attribution: "Esri World Imagery", maxZoom: 19 }
  ).addTo(state.map);

  state.layers.topo = L.tileLayer(
    "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
    { attribution: "OpenTopoMap", maxZoom: 17 }
  );

  state.layers.overlayGroup = L.layerGroup().addTo(state.map);

  state.map.on("mousemove", (e) => {
    document.getElementById("cursor-hud").textContent = approxMgrsString(e.latlng.lat, e.latlng.lng);
  });

  state.map.on("click", async (e) => {
    const { lat, lng } = e.latlng;
    document.getElementById("live-lat").value = lat.toFixed(5);
    document.getElementById("live-lon").value = lng.toFixed(5);
    if (state.layers.pickMarker) state.map.removeLayer(state.layers.pickMarker);
    state.layers.pickMarker = L.circleMarker([lat, lng], {
      radius: 7, color: "#22d3ee", fillColor: "#22d3ee", fillOpacity: 0.45, weight: 2,
    }).addTo(state.map);

    try {
      const r = await fetch(`/api/geodesy?lat=${lat}&lon=${lng}`);
      if (r.ok) {
        const g = await r.json();
        document.getElementById("cursor-hud").textContent = `MGRS: ${g.mgrs}`;
        state.layers.pickMarker.bindPopup(
          `<b>Seçilen AOI Merkezi</b><br>NATO MGRS: <code>${escapeHtml(g.mgrs)}</code><br>UTM: ${escapeHtml(g.utm.zone)}${escapeHtml(g.utm.band)} E:${escapeHtml(g.utm.easting)} N:${escapeHtml(g.utm.northing)}`
        ).openPopup();
      }
    } catch (_) {}
  });
}

async function checkHealth() {
  try {
    const res = await fetch("/api/health");
    const h = await res.json();
    const pCpp = document.getElementById("pill-cpp");
    const pOnnx = document.getElementById("pill-onnx");
    pCpp.textContent = h.cpp_engine_ready ? "C++20: ONLINE" : "C++20: MISSING";
    pCpp.classList.toggle("warn", !h.cpp_engine_ready);
    pOnnx.textContent = h.onnx_model_ready ? `ONNX: ${h.onnx_model}` : "ONNX: MISSING";
    pOnnx.classList.toggle("warn", !h.onnx_model_ready);
  } catch (_) {}
}

async function loadSceneList() {
  const res = await fetch("/api/scenes");
  const data = await res.json();
  state.scenes = data.scenes || [];
  const box = document.getElementById("scene-list");
  if (!state.scenes.length) {
    box.innerHTML = `<div class="empty-msg">Henüz önyüklü sahne yok. Haritadan canlı sorgu başlatabilirsin.</div>`;
    return;
  }
  box.innerHTML = state.scenes.map((s) => `
    <div class="scene-card" data-id="${s.id}">
      <div class="sc-title">${s.name}</div>
      <div class="sc-meta">${s.region} · ${s.t1?.date || "?"} → ${s.t2?.date || "?"}</div>
      <div class="sc-badges">
        <span class="badge cyan">${s.summary?.hotspot_count ?? 0} Hotspot</span>
        <span class="badge amber">${s.summary?.target_count ?? 0} OBB Hedef</span>
        <span class="badge">${s.t2?.mgrs_tile || "S2-L2A"}</span>
      </div>
    </div>
  `).join("");

  box.querySelectorAll(".scene-card").forEach((card) => {
    card.addEventListener("click", () => selectScene(card.dataset.id));
  });

  await selectScene(state.scenes[0].id);
}

async function selectScene(sceneId) {
  setLoading(true, `Gerçek ISR sahnesi yükleniyor (${sceneId})...`);
  try {
    const res = await fetch(`/api/scenes/${sceneId}`);
    if (!res.ok) throw new Error("Sahne okunamadı");
    const payload = await res.json();
    applyScenePayload(payload);
  } catch (err) {
    alert(err.message);
  } finally {
    setLoading(false);
  }
}

function applyScenePayload(payload) {
  state.manifest = payload.manifest;
  state.currentSceneId = payload.manifest.id;
  state.currentBaseUrl = payload.base_url;
  state.changeData = payload.change || null;
  state.targetData = payload.targets || null;
  state.selectedHotspotId = null;
  state.selectedTargetId = null;

  document.querySelectorAll(".scene-card").forEach((c) => {
    c.classList.toggle("active", c.dataset.id === state.currentSceneId);
  });

  if (state.manifest.center) {
    document.getElementById("live-lat").value = state.manifest.center[0].toFixed(5);
    document.getElementById("live-lon").value = state.manifest.center[1].toFixed(5);
  }

  updateSentinelView();
  updateAerialView();
  updateMapOverlays();
  updateKPIs();
  renderIntelList();
}

function updateSentinelView() {
  const m = state.manifest;
  if (!m || !m.t1 || !m.t2) return;
  const base = state.currentBaseUrl;
  const b = state.bandMode;

  const imgT1 = document.getElementById("img-t1");
  const imgT2 = document.getElementById("img-t2");
  const imgHeat = document.getElementById("img-heatmap");

  imgT1.src = `${base}/${m.t1.views[b]}`;
  imgT2.src = `${base}/${m.t2.views[b]}`;
  imgHeat.src = `${base}/cva_heatmap.png?t=${Date.now()}`;
  imgHeat.style.display = document.getElementById("chk-heatmap").checked ? "block" : "none";

  document.getElementById("tag-t1").textContent = `T1: ${m.t1.date} (${m.t1.platform}, bulut %${m.t1.cloud_cover})`;
  document.getElementById("tag-t2").textContent = `T2: ${m.t2.date} (${m.t2.platform}, bulut %${m.t2.cloud_cover})`;

  document.getElementById("s2-meta-bar").innerHTML = `
    <span><b>T1 Scene:</b> ${m.t1.scene_id}</span>
    <span><b>T2 Scene:</b> ${m.t2.scene_id}</span>
    <span><b>MGRS Tile:</b> ${m.t2.mgrs_tile} · <b>GSD:</b> ${m.t1.geo_transform.gsd_m.toFixed(1)}m · <b>Boyut:</b> ${m.t1.width}×${m.t1.height}px</span>
  `;

  imgT2.onload = () => drawHotspotsOverlay();
}

function drawHotspotsOverlay() {
  const img = document.getElementById("img-t2");
  const canvas = document.getElementById("canvas-hotspots");
  if (!img || !canvas || !img.clientWidth) return;
  canvas.width = img.clientWidth;
  canvas.height = img.clientHeight;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (!document.getElementById("chk-boxes").checked || !state.changeData) return;

  const sx = canvas.width / state.changeData.width;
  const sy = canvas.height / state.changeData.height;

  for (const h of state.changeData.hotspots || []) {
    const [x1, y1, x2, y2] = h.bbox_px;
    const isSel = h.id === state.selectedHotspotId;
    const col = SEV_COLORS[h.severity] || "#22d3ee";
    ctx.strokeStyle = isSel ? "#ffffff" : col;
    ctx.lineWidth = isSel ? 2.6 : 1.5;
    ctx.strokeRect(x1 * sx, y1 * sy, (x2 - x1 + 1) * sx, (y2 - y1 + 1) * sy);

    ctx.fillStyle = col;
    ctx.font = "bold 10px monospace";
    ctx.fillText(`#${h.id} ${Math.round(h.area_m2)}m²`, x1 * sx + 2, Math.max(10, y1 * sy - 3));
  }
}

function updateAerialView() {
  const m = state.manifest;
  if (!m || !m.aerial) return;
  const img = document.getElementById("img-aerial");
  img.src = `${state.currentBaseUrl}/${m.aerial.image}`;
  document.getElementById("eo-meta-bar").innerHTML = `
    <span><b>Kaynak:</b> ${m.aerial.source}</span>
    <span><b>GSD:</b> ${m.aerial.gsd_m} m/px · <b>Zoom:</b> Z${m.aerial.zoom} · <b>Boyut:</b> ${m.aerial.width}×${m.aerial.height}px</span>
    <span><b>Merkez:</b> ${m.aerial.center.lat.toFixed(5)}°N, ${m.aerial.center.lon.toFixed(5)}°E</span>
  `;
  img.onload = () => drawTargetsOverlay();
}

function drawOBBSet(imgEl, canvasEl, targetList, natW, natH, selectedId) {
  if (!imgEl || !canvasEl || !imgEl.clientWidth) return;
  canvasEl.width = imgEl.clientWidth;
  canvasEl.height = imgEl.clientHeight;
  const ctx = canvasEl.getContext("2d");
  ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);

  const sx = canvasEl.width / natW;
  const sy = canvasEl.height / natH;
  const showLabels = document.getElementById("chk-labels")?.checked ?? true;

  for (const t of targetList) {
    const col = DOMAIN_COLORS[t.tactical_domain] || "#22d3ee";
    const isSel = t.id === selectedId;
    const pts = t.corners_px;
    if (!pts || pts.length !== 4) continue;

    ctx.beginPath();
    ctx.moveTo(pts[0][0] * sx, pts[0][1] * sy);
    for (let i = 1; i < 4; i++) ctx.lineTo(pts[i][0] * sx, pts[i][1] * sy);
    ctx.closePath();

    ctx.fillStyle = isSel ? "rgba(255,255,255,0.22)" : `${col}22`;
    ctx.fill();
    ctx.strokeStyle = isSel ? "#ffffff" : col;
    ctx.lineWidth = isSel ? 2.8 : 1.6;
    ctx.stroke();

    if (showLabels || isSel) {
      const lx = Math.min(...pts.map((p) => p[0])) * sx;
      const ly = Math.max(12, Math.min(...pts.map((p) => p[1])) * sy - 4);
      const label = `#${t.id} ${t.class_name} ${Math.round(t.confidence * 100)}% (${t.length_m.toFixed(0)}m)`;
      ctx.font = "bold 10px monospace";
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = "rgba(8, 13, 20, 0.82)";
      ctx.fillRect(lx - 2, ly - 10, tw + 4, 12);
      ctx.fillStyle = isSel ? "#ffffff" : col;
      ctx.fillText(label, lx, ly);
    }
  }
}

function getFilteredTargets() {
  const all = state.targetData?.targets || [];
  return all.filter((t) => {
    if (state.domainFilter !== "ALL" && t.tactical_domain !== state.domainFilter) return false;
    if (t.confidence < state.confFilter) return false;
    return true;
  });
}

function drawTargetsOverlay() {
  if (!state.manifest?.aerial || !state.targetData) return;
  const img = document.getElementById("img-aerial");
  const canvas = document.getElementById("canvas-obb");
  drawOBBSet(img, canvas, getFilteredTargets(), state.manifest.aerial.width, state.manifest.aerial.height, state.selectedTargetId);
}

function updateMapOverlays() {
  if (!state.map || !state.layers.overlayGroup) return;
  state.layers.overlayGroup.clearLayers();
  const m = state.manifest;
  if (!m) return;

  if (m.t1?.bounds_wgs84) {
    const bounds = m.t1.bounds_wgs84;
    L.rectangle(bounds, { color: "#22d3ee", weight: 1.5, fillOpacity: 0.04, dashArray: "6,4" })
      .bindPopup(`<b>Sentinel-2 AOI</b><br>${m.name}`)
      .addTo(state.layers.overlayGroup);

    // Overlay real Sentinel-2 CVA heatmap on Leaflet!
    if (state.changeData) {
      L.imageOverlay(`${state.currentBaseUrl}/cva_heatmap.png`, bounds, { opacity: 0.72 }).addTo(state.layers.overlayGroup);
      for (const h of state.changeData.hotspots || []) {
        const col = SEV_COLORS[h.severity] || "#22d3ee";
        L.rectangle([h.bbox_geo.sw, h.bbox_geo.ne], { color: col, weight: 1.5, fillOpacity: 0.16 })
          .bindPopup(
            `<b>Değişiklik #${escapeHtml(h.id)} (${escapeHtml(h.severity)})</b><br>` +
            `Kategori: ${escapeHtml(h.category)}<br>` +
            `NATO MGRS: <code>${escapeHtml(h.mgrs)}</code><br>` +
            `Alan: ${escapeHtml(Math.round(h.area_m2).toLocaleString())} m² · ΔNDVI: ${escapeHtml(h.delta_ndvi.toFixed(2))} · ΔNDBI: ${escapeHtml(h.delta_ndbi.toFixed(2))}`
          )
          .addTo(state.layers.overlayGroup);
      }
    }
    state.map.fitBounds(bounds, { padding: [30, 30] });
  }

  // Plot detected OBB targets as real georeferenced polygons on the map
  if (state.targetData?.targets) {
    for (const t of state.targetData.targets) {
      const col = DOMAIN_COLORS[t.tactical_domain] || "#f59e0b";
      L.circleMarker([t.centroid_geo.lat, t.centroid_geo.lon], {
        radius: 5, color: col, fillColor: col, fillOpacity: 0.85, weight: 1.5,
      })
        .bindPopup(
          `<b>Hedef #${escapeHtml(t.id)}: ${escapeHtml(t.class_name.toUpperCase())}</b><br>` +
          `Domain: ${escapeHtml(t.tactical_domain)} · Öncelik: ${escapeHtml(t.priority)}<br>` +
          `Güven: ${escapeHtml((t.confidence * 100).toFixed(1))}% · Boyut: ${escapeHtml(t.length_m.toFixed(1))}m × ${escapeHtml(t.width_m.toFixed(1))}m<br>` +
          `Baş Açısı: ${escapeHtml(t.heading_deg.toFixed(1))}°<br>` +
          `NATO MGRS: <code>${escapeHtml(t.mgrs)}</code><br>` +
          `MIL-STD-2525: <code>${escapeHtml(t.mil_symbol)}</code>`
        )
        .addTo(state.layers.overlayGroup);
    }
  }

  document.getElementById("map-aoi-label").textContent =
    `${m.name} · ${state.changeData?.hotspots?.length || 0} Değişiklik · ${state.targetData?.fused_count || 0} OBB Hedef`;
}

function updateKPIs() {
  const cMs = state.changeData?.processing_ms ?? 0;
  const fMs = state.targetData?.processing_ms ?? 0;
  document.getElementById("kpi-cpp-ms").textContent = `${(cMs + fMs).toFixed(2)} ms`;
  document.getElementById("kpi-onnx-ms").textContent = state.targetData?.onnx_ms ? `${state.targetData.onnx_ms.toFixed(0)} ms` : "--";
  const area = state.changeData?.stats?.changed_area_m2 ?? 0;
  document.getElementById("kpi-area").textContent = `${Math.round(area).toLocaleString()} m²`;
  document.getElementById("kpi-count").textContent =
    `${state.changeData?.hotspots?.length ?? 0} HS / ${state.targetData?.fused_count ?? 0} OBB`;
}

function renderIntelList() {
  const list = document.getElementById("intel-list");
  if (state.intelTab === "hotspots") {
    const hs = state.changeData?.hotspots || [];
    if (!hs.length) {
      list.innerHTML = `<div class="empty-msg">Değişiklik hotspotu tespit edilmedi.</div>`;
      return;
    }
    list.innerHTML = hs.map((h) => `
      <div class="intel-item sev-${h.severity} ${h.id === state.selectedHotspotId ? "selected" : ""}" data-hid="${h.id}">
        <div class="intel-top">
          <span class="intel-name">#${h.id} ${h.category.replaceAll("_", " ")}</span>
          <span class="badge ${h.severity === "CRITICAL" ? "red" : h.severity === "HIGH" ? "amber" : "cyan"}">${h.severity}</span>
        </div>
        <div class="intel-mgrs">${h.mgrs}</div>
        <div class="intel-sub">Alan: ${Math.round(h.area_m2).toLocaleString()} m² · CVA: ${h.mean_cva.toFixed(3)} · ΔNDVI: ${h.delta_ndvi.toFixed(2)} · ΔNDBI: ${h.delta_ndbi.toFixed(2)}</div>
      </div>
    `).join("");

    list.querySelectorAll(".intel-item").forEach((el) => {
      el.addEventListener("click", () => {
        state.selectedHotspotId = Number(el.dataset.hid);
        renderIntelList();
        drawHotspotsOverlay();
        const item = hs.find((x) => x.id === state.selectedHotspotId);
        if (item && state.map) {
          state.map.panTo([item.centroid_geo.lat, item.centroid_geo.lon]);
        }
      });
    });
  } else {
    const targets = getFilteredTargets();
    if (!targets.length) {
      list.innerHTML = `<div class="empty-msg">Mevcut filtrede OBB hedef yok.</div>`;
      return;
    }
    list.innerHTML = targets.map((t) => `
      <div class="intel-item dom-${t.tactical_domain} ${t.id === state.selectedTargetId ? "selected" : ""}" data-tid="${t.id}">
        <div class="intel-top">
          <span class="intel-name">#${t.id} ${t.class_name.toUpperCase()} (${(t.confidence * 100).toFixed(0)}%)</span>
          <span class="badge ${t.priority === "CRITICAL" ? "red" : t.priority === "HIGH" ? "amber" : "cyan"}">${t.tactical_domain}</span>
        </div>
        <div class="intel-mgrs">${t.mgrs}</div>
        <div class="intel-sub">Boyut: ${t.length_m.toFixed(1)}m × ${t.width_m.toFixed(1)}m · Baş: ${t.heading_deg.toFixed(0)}° · ${t.mil_symbol}</div>
      </div>
    `).join("");

    list.querySelectorAll(".intel-item").forEach((el) => {
      el.addEventListener("click", () => {
        state.selectedTargetId = Number(el.dataset.tid);
        renderIntelList();
        drawTargetsOverlay();
        const item = targets.find((x) => x.id === state.selectedTargetId);
        if (item && state.map) {
          state.map.panTo([item.centroid_geo.lat, item.centroid_geo.lon]);
        }
      });
    });
  }
}

// EVENT WIRING
function bindEvents() {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Band buttons
  document.querySelectorAll("[data-band]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-band]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.bandMode = btn.dataset.band;
      updateSentinelView();
    });
  });

  // Swipe slider
  document.getElementById("swipe-slider").addEventListener("input", (e) => {
    const pct = Number(e.target.value);
    document.getElementById("clip-t1").style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
    document.getElementById("swipe-divider").style.left = `${pct}%`;
  });

  document.getElementById("chk-heatmap").addEventListener("change", (e) => {
    document.getElementById("img-heatmap").style.display = e.target.checked ? "block" : "none";
  });
  document.getElementById("chk-boxes").addEventListener("change", drawHotspotsOverlay);
  document.getElementById("chk-labels").addEventListener("change", drawTargetsOverlay);

  // Domain filter buttons
  document.querySelectorAll("[data-domain]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-domain]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.domainFilter = btn.dataset.domain;
      drawTargetsOverlay();
      renderIntelList();
    });
  });

  document.getElementById("filter-conf").addEventListener("input", (e) => {
    state.confFilter = Number(e.target.value);
    document.getElementById("val-conf-filter").textContent = state.confFilter.toFixed(2);
    drawTargetsOverlay();
    renderIntelList();
  });

  // Parameter readouts
  document.getElementById("param-z").addEventListener("input", (e) => (document.getElementById("val-z").textContent = e.target.value));
  document.getElementById("param-cva").addEventListener("input", (e) => (document.getElementById("val-cva").textContent = e.target.value));
  document.getElementById("param-area").addEventListener("input", (e) => (document.getElementById("val-area").textContent = e.target.value));

  // Reanalyze with C++20 engine
  document.getElementById("btn-reanalyze").addEventListener("click", async () => {
    if (!state.currentSceneId) return;
    setLoading(true, "C++20 CVA + CCL motoru yeniden çalıştırılıyor...");
    try {
      const res = await fetch("/api/change/reanalyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scene_id: state.currentSceneId,
          z_threshold: Number(document.getElementById("param-z").value),
          min_cva: Number(document.getElementById("param-cva").value),
          min_area_m2: Number(document.getElementById("param-area").value),
          radiometric_norm: document.getElementById("param-norm").checked,
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      state.changeData = data.change;
      document.getElementById("img-heatmap").src = data.heatmap_url;
      drawHotspotsOverlay();
      updateMapOverlays();
      updateKPIs();
      renderIntelList();
    } catch (err) {
      alert("Yeniden analiz hatası: " + err.message);
    } finally {
      setLoading(false);
    }
  });

  // Live Sentinel-2 STAC Fetch
  document.getElementById("btn-live-s2").addEventListener("click", async () => {
    const lat = Number(document.getElementById("live-lat").value);
    const lon = Number(document.getElementById("live-lon").value);
    const radius_km = Number(document.getElementById("live-radius").value);
    setLoading(true, `ESA Copernicus Sentinel-2 L2A STAC sorgulanıyor (${lat.toFixed(4)}, ${lon.toFixed(4)})...`);
    try {
      const res = await fetch("/api/live/sentinel2-change", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lat, lon, radius_km,
          z_threshold: Number(document.getElementById("param-z").value),
          min_cva: Number(document.getElementById("param-cva").value),
          min_area_m2: Number(document.getElementById("param-area").value),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: "STAC sorgusu başarısız" }));
        throw new Error(err.detail);
      }
      const data = await res.json();
      applyScenePayload({ manifest: data.manifest, base_url: data.base_url, change: data.change, targets: state.targetData });
      switchTab("change");
    } catch (err) {
      alert("Canlı Sentinel-2 hatası: " + err.message);
    } finally {
      setLoading(false);
    }
  });

  // Live Sub-Meter Aerial Detection
  document.getElementById("btn-live-eo").addEventListener("click", async () => {
    const lat = Number(document.getElementById("live-lat").value);
    const lon = Number(document.getElementById("live-lon").value);
    const zoom = Number(document.getElementById("live-zoom").value);
    setLoading(true, `Yüksek çözünürlüklü uydu mozaiği indiriliyor ve YOLO11-OBB + C++20 çalışıyor...`);
    try {
      const res = await fetch("/api/live/aerial-detect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat, lon, zoom, conf_threshold: state.confFilter }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: "EO analizi başarısız" }));
        throw new Error(err.detail);
      }
      const data = await res.json();
      if (!state.manifest) state.manifest = { id: data.run_id, name: `Canlı EO (${lat.toFixed(4)}, ${lon.toFixed(4)})` };
      state.manifest.aerial = data.aerial;
      state.currentBaseUrl = data.base_url;
      state.targetData = data.targets;
      updateAerialView();
      updateMapOverlays();
      updateKPIs();
      switchTab("targets");
    } catch (err) {
      alert("Canlı EO tespit hatası: " + err.message);
    } finally {
      setLoading(false);
    }
  });

  // Upload custom real UAV/Satellite image or GeoTIFF
  document.getElementById("btn-run-upload").addEventListener("click", async () => {
    const fileInput = document.getElementById("upload-file");
    if (!fileInput.files.length) {
      alert("Lütfen önce bir görüntü (.png, .jpg) veya GeoTIFF (.tif) seçin.");
      return;
    }
    const fd = new FormData();
    fd.append("file", fileInput.files[0]);
    fd.append("anchor_lat", document.getElementById("up-lat").value);
    fd.append("anchor_lon", document.getElementById("up-lon").value);
    fd.append("gsd_m", document.getElementById("up-gsd").value);
    fd.append("conf_threshold", document.getElementById("up-conf").value);

    setLoading(true, "Yüklenen görüntü üzerinde YOLO11-OBB + C++20 Skew-IoU & MGRS füzyonu çalışıyor...");
    try {
      const res = await fetch("/api/upload/detect", { method: "POST", body: fd });
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      state.targetData = data.targets;
      const img = document.getElementById("img-upload");
      img.src = data.image_url;
      img.onload = () => {
        drawOBBSet(img, document.getElementById("canvas-upload-obb"), data.targets.targets || [], data.width, data.height, null);
      };
      state.intelTab = "targets";
      syncIntelTabs();
      updateKPIs();
    } catch (err) {
      alert("Yükleme analiz hatası: " + err.message);
    } finally {
      setLoading(false);
    }
  });

  // Intel sidebar tabs
  document.getElementById("btn-intel-hotspots").addEventListener("click", () => {
    state.intelTab = "hotspots";
    syncIntelTabs();
  });
  document.getElementById("btn-intel-targets").addEventListener("click", () => {
    state.intelTab = "targets";
    syncIntelTabs();
  });

  // Map layer switcher
  document.getElementById("btn-map-sat").addEventListener("click", (e) => {
    state.map.removeLayer(state.layers.topo);
    state.layers.sat.addTo(state.map);
    e.target.classList.add("active");
    document.getElementById("btn-map-topo").classList.remove("active");
  });
  document.getElementById("btn-map-topo").addEventListener("click", (e) => {
    state.map.removeLayer(state.layers.sat);
    state.layers.topo.addTo(state.map);
    e.target.classList.add("active");
    document.getElementById("btn-map-sat").classList.remove("active");
  });
  document.getElementById("btn-map-overlay").addEventListener("click", (e) => {
    if (state.map.hasLayer(state.layers.overlayGroup)) {
      state.map.removeLayer(state.layers.overlayGroup);
      e.target.classList.remove("active");
    } else {
      state.layers.overlayGroup.addTo(state.map);
      e.target.classList.add("active");
    }
  });

  // GeoJSON Exports
  document.getElementById("btn-export-change").addEventListener("click", () => {
    if (!state.currentSceneId) return;
    window.open(`/api/export/geojson/${state.currentSceneId}/change`, "_blank");
  });
  document.getElementById("btn-export-targets").addEventListener("click", () => {
    if (!state.currentSceneId) return;
    window.open(`/api/export/geojson/${state.currentSceneId}/targets`, "_blank");
  });

  window.addEventListener("resize", () => {
    drawHotspotsOverlay();
    drawTargetsOverlay();
  });
}

// Bootstrap
window.addEventListener("DOMContentLoaded", async () => {
  initMap();
  bindEvents();
  await checkHealth();
  await loadSceneList();
});
