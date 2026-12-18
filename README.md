# SatISR-GeoIntel — Gerçek Verili Uydu (Sentinel-2) & İHA ISR Hedef Tespit, Coğrafi Koordinatlama ve Değişiklik Analizi Sistemi

[![C++20](https://img.shields.io/badge/Core%20Engine-C%2B%2B20-00599C?style=flat-square&logo=cplusplus)](https://isocpp.org/)
[![React](https://img.shields.io/badge/UI-React%2019%20%2B%20TypeScript%20%2B%20Tailwind%20CSS-38BDF8?style=flat-square&logo=react)](https://react.dev/)
[![CMake](https://img.shields.io/badge/Build-CMake%20%2B%20Ninja-064F8C?style=flat-square)](https://cmake.org/)
[![ONNX](https://img.shields.io/badge/AI%20Inference-YOLO11n--OBB%20(DOTA)-FF6F00?style=flat-square)](https://onnxruntime.ai/)
[![Sentinel-2](https://img.shields.io/badge/Satellite-ESA%20Sentinel--2%20L2A%20STAC-008080?style=flat-square)](https://earth-search.aws.element84.com/v1)
[![Tests](https://img.shields.io/badge/V%26V%20CTest-8%2F8%20Passed-2ea44f?style=flat-square)](#doğrulama-ve-gerçek-veri-sonuçları)

**SatISR-GeoIntel**, simülasyon verisi yerine **%100 gerçek uydu ve yüksek çözünürlüklü elektro-optik (EO) verilerle** çalışan, savunma sanayii standartlarında (**Modern C++20 çekirdek**, **ONNX Runtime YOLO11n-OBB (DOTA v1.0)**, **ESA Copernicus Sentinel-2 L2A STAC**, **NATO MGRS / WGS84 / UTM jeodezi**, **MIL-STD-2525 sınıflandırma**, **RFC 7946 GeoJSON** ve **CTest V&V**) geliştirilmiş uçtan uca bir **İstihbarat, Gözetleme ve Keşif (ISR)** platformudur.

---

## Öne Çıkan Mühendislik Yetkinlikleri

* **Modern C++20 Yüksek Hızlı ISR Çekirdeği (`src/`):** Sıfır dış C++ bağımlılığı, `-Wall -Wextra -Wpedantic -O3` ile derlenen deterministik çekirdek:
  * **Jeodezi & NATO MGRS Motoru (`geodesy.cpp`):** WGS84 $\leftrightarrow$ UTM $\leftrightarrow$ 10 haneli (1 metre hassasiyetli) **NATO MGRS** dönüşümü (`36S VK ...`, `35T PF ...`, `35S MC ...`), 6-parametreli GDAL afin `GeoTransform` ve gerçek `GSD` (m/piksel) hesabı.
  * **5-Bantlı Sentinel-2 Değişiklik Tespit Motoru (`change_detector.cpp`):** Gerçek Sentinel-2 L2A yüzey yansıtma bantları (`B02, B03, B04, B08, B11`) üzerinde radyometrik normalizasyon ($T_2 \to T_1$), otomatik bulut/NoData maskeleme, **NDVI / NDWI / NDBI** indeksleri, **5-Bantlı CVA (Change Vector Analysis)**, $3\times 3$ morfolojik filtreleme ve **8-Bağlantılı Bileşen Etiketleme (CCL)** ile hotspot poligon çıkarımı ve sınıflandırma.
  * **OBB Geometri & Hedef Füzyon Motoru (`target_fusion.cpp`):** SAHI örtüşen karo çıkarımlarından gelen yönelimli kutular (OBB) için **Sutherland-Hodgman dışbükey çokgen kırpma** ile kesin **Skew-IoU**, Rotated NMS, fiziksel boyut (`uzunluk × genişlik metre`), pusula baş açısı, **MIL-STD-2525** domain eşleme ve $T_1 \to T_2$ zamansal hedef korelasyonu (`ARRIVED / DEPARTED / PERSISTENT`).
* **Gerçek Zamanlı Uydu & AI Veri Hattı (`backend/`):**
  * **Canlı ESA Copernicus Sentinel-2 L2A STAC API:** API anahtarı gerektirmeden Dünya üzerindeki herhangi bir koordinat için gerçek bulutsuz iki tarihli ($T_1, T_2$) Cloud-Optimized GeoTIFF (COG) pencere okuması.
  * **Gerçek DOTA v1.0 Yönelimli Hedef Tespiti (`YOLO11n-OBB` ONNX):** Uçak (`plane`), gemi (`ship`), helikopter (`helicopter`), depolama tankı (`storage-tank`), ağır/hafif araç (`large-vehicle`, `small-vehicle`), liman (`harbor`), köprü (`bridge`) tespiti + SAHI $2\times 2$ alt-karo taraması.
  * **Özel İHA / GeoTIFF Yükleme:** Kullanıcının kendi gerçek İHA fotoğrafı (`.jpg/.png`) veya GeoTIFF (`.tif/.tiff`) dosyasını yükleyip anında OBB + NATO MGRS analizi yapabilmesi.
* **Taktik ISR Komuta Kontrol (C2) Web Konsolu (`frontend/` — React 19 + TypeScript + Tailwind CSS v4 + Vite):**
  * Karanlık cam efektli (**glassmorphism**) Palantir / Anduril estetiğinde taktik arayüz, **Lucide** ikon seti, canlı **Leaflet** uydu/topografik harita, hızlı stratejik nokta butonları ve anlık NATO MGRS imleç ekranı.
  * Fareyle doğrudan sürüklenebilir **$T_1 \leftrightarrow T_2$ Zaman Perdesi**, spektral bant değiştirici (**RGB / False Color IR / NDVI / NDBI**), CVA ısı haritası ve açılır-kapanır canlı C++20 hassasiyet ayarları.
  * Sürükle-bırak İHA / GeoTIFF yükleme alanı, hızlı GSD kalibrasyon butonları, tek tıkla MGRS kopyalama ve **RFC 7946 GeoJSON** dışa aktarımı.

---

## Kurulum ve Çalıştırma

### 1. C++20 Çekirdeğini Derleme ve V&V Testleri (CTest)
```powershell
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build
ctest --test-dir build --output-on-failure
.\build\sat_isr_engine.exe --benchmark
```

### 2. Python Sanal Ortamı ve Gerçek Verilerin Ön-Yüklenmesi
```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe backend\preload_real_data.py
```

### 3. Taktik ISR C2 Web Konsolunu Başlatma
```powershell
.\start_satisr.ps1
# veya doğrudan:
.\.venv\Scripts\python.exe -m uvicorn backend.server:app --host 127.0.0.1 --port 8085
# Tarayıcıdan açın: http://127.0.0.1:8085
```

---

## Doğrulama ve Gerçek Veri Sonuçları

| Bileşen / Gerçek AOI | Gerçek Veri Kaynağı | Ölçülen Sonuç & Performans |
| :--- | :--- | :--- |
| **CTest V&V Paketi (`VV_001` → `VV_008`)** | Birim & Entegrasyon Testleri | **8 / 8 PASS (%100)** (`0.42 s`) |
| **C++20 1024×1024×5 CVA+CCL Benchmark** | 5.24M bant örneği × 2 tarih | **`133.3 ms`** (**`7.86 MPixels/s`**, tek çekirdek) |
| **İzmir Aliağa Liman & Petrokimya** | Sentinel-2 (`2023-09-14` → `2025-09-23`) + Sub-Metre EO | **22 Değişiklik Hotspotu** (`17.5 ms` C++20) · **18 Gerçek Depolama Tankı** (`36–38 m` çap, `35S MC` MGRS, `0.90 ms` C++20) |
| **İstanbul Havalimanı Apron & Pist** | Sentinel-2 (`2022-07-21` → `2025-08-21`) + Sub-Metre EO | **40 Değişiklik Hotspotu** (`52.4 ms` C++20) · **11 Gerçek Uçak + 1 Kavşak** (`58–81 m` boy, `35T PF` MGRS, `1.83 ms` C++20) |
| **Sakarya Karasu BMC Koridoru** | Sentinel-2 (`2022-07-28` → `2025-09-17`) + Sub-Metre EO | **37 Değişiklik Hotspotu** (`90.5 ms` C++20) + Gerçek Liman/Koridor Analizi |

---

## Teknik Dokümantasyon
* [Sistem Gereksinimleri Belgesi & V&V İzlenebilirlik Matrisi (docs/SRS.md)](docs/SRS.md)
* [Yazılım Tasarım & Algoritma Belgesi (docs/SDD.md)](docs/SDD.md)
