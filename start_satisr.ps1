# SatISR-GeoIntel Tek Komut Başlatıcı
$ErrorActionPreference = "Stop"

Write-Host "=== SatISR-GeoIntel // Taktik Uydu & İHA ISR Komuta Konsolu ===" -ForegroundColor Cyan

if (-not (Test-Path ".\build\sat_isr_engine.exe")) {
    Write-Host "[1/3] C++20 ISR motoru derleniyor..." -ForegroundColor Yellow
    cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
    cmake --build build
}

if (-not (Test-Path ".\frontend\dist\index.html") -and (Test-Path ".\frontend\package.json")) {
    Write-Host "[2/3] React + TypeScript + Tailwind arayüzü derleniyor..." -ForegroundColor Yellow
    if (-not (Test-Path ".\frontend\node_modules")) {
        npm.cmd --prefix frontend install
    }
    npm.cmd --prefix frontend run build
}

Write-Host "[3/3] FastAPI ISR Sunucusu başlatılıyor -> http://127.0.0.1:8085" -ForegroundColor Green
.\.venv\Scripts\python.exe -m uvicorn backend.server:app --host 127.0.0.1 --port 8085
