# Sistem Gereksinimleri Belgesi (SRS) — SatISR-GeoIntel v1.0

Bu belge, **SatISR-GeoIntel** (Uydu / İHA ISR Hedef Tespit, Coğrafi Koordinatlama ve Çok-Zamanlı Değişiklik Analizi Sistemi) için fonksiyonel, performans ve doğrulama (V&V) gereksinimlerini tanımlar.

---

## 1. Kapsam ve Gerçek Veri Kaynakları

| Veri Kaynağı | Protokol / Format | Çözünürlük (GSD) | Kullanım Amacı |
| :--- | :--- | :--- | :--- |
| **ESA Copernicus Sentinel-2 L2A** | AWS Element84 Earth Search STAC API v1 + Cloud-Optimized GeoTIFF (COG) | 10 m (`B02, B03, B04, B08`) & 20 m→10 m (`B11`) | İki tarihli ($T_1, T_2$) çok-spektral değişiklik tespiti (CVA, NDVI, NDWI, NDBI) |
| **Yüksek Çözünürlüklü Uydu / EO** | Esri World Imagery WMTS (EPSG:3857) | 0.45 m – 0.90 m | Yönelimli Hedef Tespiti (YOLO11n-OBB / DOTA v1.0) |
| **Kullanıcı İHA / GeoTIFF Yüklemesi** | `.tif/.tiff` (GeoTIFF CRS) veya `.png/.jpg` | Dinamik (GeoTIFF başlığından veya operatör girişinden) | Özel İHA/drone ve uydu görüntülerinde anlık hedef tespiti & NATO MGRS koordinatlama |

---

## 2. Sistem Gereksinimleri ve V&V İzlenebilirlik Matrisi

| Gereksinim ID | Kategori | Gereksinim Tanımı | Doğrulama Yöntemi | Test ID |
| :--- | :--- | :--- | :--- | :--- |
| **SRS-GEO-001** | Jeodezi | Sistem, WGS84 $\leftrightarrow$ UTM dönüşümlerini kuzey ve güney yarımkürede `< 5 cm` doğrulukla gerçekleştirmelidir. | CTest Birim Testi | `VV_001` |
| **SRS-GEO-002** | NATO MGRS | Sistem, WGS84 koordinatlarını 1 metre hassasiyetli (10 haneli) NATO MGRS formatına (örn. `36S VK ...`, `35T PF ...`) dönüştürmelidir. | Referans Koordinat Testi | `VV_002` |
| **SRS-GEO-003** | GeoTransform | Sistem, 6-parametreli GDAL afin matrisi üzerinden piksel $\leftrightarrow$ WGS84/UTM dönüşümünü ve GSD (m/piksel) hesabını hatasız yapmalıdır. | CTest Birim Testi | `VV_003` |
| **SRS-SPEC-001** | Spektral Analiz | Sistem, Sentinel-2 L2A yansıtma bantlarından fiziksel sınırlar içinde `NDVI`, `NDWI` ve `NDBI` indekslerini hesaplamalıdır. | CTest Birim Testi | `VV_004` |
| **SRS-CHG-001** | Değişiklik Tespiti | Sistem, radyometrik normalizasyon ($T_2 \to T_1$), bulut/NoData maskeleme, 5-bantlı CVA, 3×3 morfolojik filtreleme ve 8-bağlantılı bileşen analizi (CCL) ile gerçek yapısal değişiklikleri bulut kaynaklı yanlış alarmlardan ayırmalıdır. | Entegrasyon Testi | `VV_005` |
| **SRS-OBB-001** | Hedef Füzyonu | Sistem, SAHI örtüşen karo çıkarımlarından gelen yönelimli kutular (OBB) için Sutherland-Hodgman dışbükey çokgen kırpmasıyla kesin Skew-IoU hesaplamalı ve Rotated NMS uygulamalıdır. | CTest Geometri Testi | `VV_006` |
| **SRS-COR-001** | Zamansal Korelasyon | Sistem, iki farklı zamandaki jeoreferanslı hedefleri jeodezik mesafeye göre eşleyerek `PERSISTENT`, `ARRIVED` ve `DEPARTED` durumlarını üretmelidir. | CTest Entegrasyon | `VV_007` |
| **SRS-EXP-001** | Birlikte Çalışabilirlik | Sistem, tespit edilen hedefleri ve değişiklik poligonlarını MIL-STD-2525 domain etiketleri ve NATO MGRS ile birlikte **RFC 7946 GeoJSON** formatında dışa aktarmalıdır. | CTest Format Doğrulama | `VV_008` |
| **SRS-PERF-001** | Performans | C++20 CVA+CCL çekirdeği, $1024 \times 1024 \times 5$ bantlı bir uydu sahnesini tek çekirdekte `< 250 ms` altında işlemelidir. | Release Benchmark | `--benchmark` |
