# Yazılım Tasarım ve Algoritma Belgesi (SDD) — SatISR-GeoIntel v1.0

## 1. Katmanlı Sistem Mimarisi

```text
+-------------------------------------------------------------------------+
|  Gerçek Veri Kaynakları (Canlı & Önbellekli)                            |
|  - ESA Copernicus Sentinel-2 L2A STAC (Element84 Earth Search COG)      |
|  - Esri World Imagery Sub-Metre WMTS (EPSG:3857)                        |
|  - Kullanıcı Yüklemeli Gerçek İHA Görüntüleri & GeoTIFF (.tif)          |
+------------------------------------+------------------------------------+
                                     |
                                     v
+-------------------------------------------------------------------------+
|  Python Gerçek Veri & ONNX Katmanı (backend/)                           |
|  - sentinel_fetcher.py : COG kısmi pencere okuma + BOA Offset + .s2bin  |
|  - aerial_fetcher.py   : 4x4 Sub-Metre mozaik + EPSG:3857 GeoTransform  |
|  - detector_onnx.py    : YOLO11n-OBB (DOTA v1.0) + SAHI 2x2 Karo Çıkarım|
|  - server.py           : FastAPI REST API + GeoJSON Export              |
+------------------------------------+------------------------------------+
                                     | Lossless .s2bin (float32) & JSON IPC
                                     v
+-------------------------------------------------------------------------+
|  Modern C++20 Yüksek Hızlı ISR Çekirdeği (build/sat_isr_engine.exe)     |
|  - geodesy.cpp         : WGS84 <-> UTM <-> NATO MGRS, Pixel <-> Geo     |
|  - change_detector.cpp : Rad. Norm, Bulut Maske, 5-Bant CVA, Morf., CCL |
|  - target_fusion.cpp   : Sutherland-Hodgman Skew-IoU, Rotated NMS,      |
|                          MIL-STD-2525 Sınıflandırma, T1->T2 Korelasyon  |
|  - intrep.cpp          : INTREP JSON & RFC 7946 GeoJSON Üretici         |
+------------------------------------+------------------------------------+
                                     | REST / Static Assets
                                     v
+-------------------------------------------------------------------------+
|  Taktik ISR Komuta Kontrol (C2) Web Konsolu (ui/)                       |
|  - Leaflet Uydu/Topo Harita + Canlı MGRS İmleç + Tıkla-Sorgula AOI      |
|  - T1 <-> T2 Etkileşimli Kaydırıcı (RGB / FCIR / NDVI / NDBI + CVA)     |
|  - Yüksek Çözünürlüklü OBB Hedef Ekranı + Özel GeoTIFF/İHA Yükleyici    |
+-------------------------------------------------------------------------+
```

---

## 2. Kritik Algoritmalar

### 2.1. Çok-Spektral Değişiklik Vektör Analizi (5-Bant CVA)
Sentinel-2 L2A yüzey yansıtma değerleri ($R \in [0, 1.5]$, PB $\ge 04.00$ için $-1000$ BOA ofseti düzeltilmiş) üzerinde önce $T_2$'nin her bandı $T_1$'in ortalama/standart sapmasına radyometrik olarak eşlenir (kazanç $[0.65, 1.55]$ aralığında sınırlanır). Ardından:

$$\text{CVA}(x,y) = \sqrt{\frac{\sum_{b=1}^{5} w_b \left(\hat{R}_{T_2,b}(x,y) - R_{T_1,b}(x,y)\right)^2}{\sum_{b=1}^{5} w_b}}$$

Uyarlanabilir eşik $\tau = \max(\tau_{\min}, \mu_{\text{cva}} + z \cdot \sigma_{\text{cva}})$ ile ikili maske oluşturulur, $3 \times 3$ morfolojik açma/kapama ile kayıt gürültüsü temizlenir ve **8-bağlantılı bileşen etiketleme (CCL)** ile hotspot poligonları çıkarılır. Her hotspot, $\Delta\text{NDBI}$, $\Delta\text{NDVI}$ ve $\Delta\text{NDWI}$ imzalarına göre sınıflandırılır (`NEW_STRUCTURE_OR_EARTHWORK`, `VEGETATION_CLEARING_OR_CAMOUFLAGE`, `MARITIME_OR_WATER_EXPANSION` vb.).

### 2.2. Yönelimli Kutu (OBB) Skew-IoU ve SAHI Rotated NMS
DOTA v1.0 üzerinde eğitilmiş `YOLO11n-OBB` modeli büyük uydu mozaiklerinde hem tam kare hem de örtüşen $2 \times 2$ SAHI alt karolarında çalıştırılır. Çakışan yönelimli kutular C++20 çekirdeğinde **Sutherland-Hodgman dışbükey çokgen kırpma** algoritmasıyla kesin kesişim alanı hesaplanarak **Skew-IoU** üzerinden ayıklanır. Her hedef için gerçek GSD kullanılarak fiziksel boyut (`uzunluk × genişlik metre`), gerçek pusula baş açısı ve 10 haneli **NATO MGRS** koordinatı üretilir.

### 2.3. Jeodezi ve NATO MGRS Motoru
WGS84 elipsoidi ($a = 6378137.0\text{ m}$, $f = 1/298.257223563$) üzerinde Transverse Mercator serileriyle UTM projeksiyonu ve NGA/NATO DMATM 8358.1 standardına uygun 100 km grid kare harf eşlemesi uygulanır.
