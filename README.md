# SmartRoad Twin

**A living digital twin of a real urban road.** SmartRoad Twin combines AI defect detection, simulated IoT sensors, real weather data and 10-year degradation forecasting in an interactive 3D city model of **Avenue Habib Bourguiba, Tunis**, built from OpenStreetMap.

![Physical road vs. digital twin](docs/screenshots/poster-physical-vs-twin.jpg)

---

## Demo video

https://github.com/user-attachments/assets/23b1a4de-426d-47a2-bb12-954335ffb347

Full-resolution file: [docs/demo/smartroad-twin-demo.mp4](docs/demo/smartroad-twin-demo.mp4)

---

## Screenshots

### Physical road ⇄ digital twin

| Physical road model | Digital twin (holographic view) |
|---|---|
| ![Physical road model](docs/screenshots/physical-road-model.jpg) | ![Digital twin overview](docs/screenshots/twin-hologram-overview.jpg) |

![Digital twin close-up with live AI, IoT and forecast callouts](docs/screenshots/twin-hologram-closeup.jpg)

### Avenue Habib Bourguiba, Tunis (OpenStreetMap)

| Live view with real landmarks | Segment view |
|---|---|
| ![Live view with landmarks](docs/screenshots/bourguiba-live-landmarks.jpg) | ![Segment view](docs/screenshots/bourguiba-segment-view.jpg) |

| 10-year forecast (no maintenance) | Virtual drive-through inspection |
|---|---|
| ![Aerial view with 10-year projection](docs/screenshots/bourguiba-aerial-forecast.jpg) | ![Virtual drive inspection](docs/screenshots/virtual-drive-inspection.jpg) |

---

## What it does

SmartRoad Twin closes the loop between the **physical road** and its **digital copy**:

1. Select a road segment
2. Upload an inspection image
3. Detect pavement defects with an AI prototype (class + confidence + bounding box)
4. Confirm or reject each detection (human in the loop)
5. See defects on the 2D map and in the 3D scene
6. Receive simulated IoT measurements in real time over WebSocket
7. Compute an explainable road-condition index (PCI)
8. Simulate maintenance strategies and project the road's condition up to 10 years ahead, while keeping the real history intact

> **Transparency:** demo data, IoT measurements and simulations are clearly labeled as such. The built-in detector is a heuristic OpenCV prototype, not a certified model. The architecture is designed so a trained YOLO model (e.g. on RDD2022) can be plugged in with the same output contract.

## Key features

### Twin engine (`app/twin_engine.py`)
The twin is a **state model** continuously recomputed from source data, not just a 3D scene.

- **PCI** (Pavement Condition Index, inspired by ASTM D6433): `PCI = 100 − CDV`, with deductions per defect class and severity, and defect growth driven by age and environment. Only **confirmed** defects count.
- **Estimated IRI** (m/km) from IoT RMS vibration, **risk** (failure probability × traffic consequence), **remaining service life**, and **data confidence** (sensor freshness, inspection age, unvalidated detections).
- Rule-based explanations and recommendations; formulas and parameters are **configurable** (`GET/PUT /api/twin/model`).
- **Monte-Carlo forecasting** (P10/P50/P90) of 5 strategies: do nothing, preventive, corrective, threshold-based, rehabilitation, with a discounted life-cycle cost (agency cost + IRI-related user cost).
- **Anomaly detection** (z-score), event log, timestamped state snapshots, and **time travel** (`?at=ISO8601`).
- **Field feedback:** schedule and close a real intervention, and the defect switches to *repaired* while the twin updates instantly.

### Real road: Avenue Habib Bourguiba, Tunis (`app/osm_import.py`, `data/osm/`)
- Road geometry, 257 buildings (footprints and heights), 591 streets and landmarks imported from **OpenStreetMap** (© OpenStreetMap contributors, ODbL).
- 3 segments (Cathedral & Theatre · Place du 14 Janvier · Bourguiba East) and 12 real signalized intersections.
- Real cross-section: 2×2-lane dual carriageway with an 18 m tree-lined pedestrian median, Clock Tower and Bourguiba statue.

### Real weather (`app/weather.py`, Open-Meteo API, CC BY 4.0, no key needed)
- Current conditions and 92 days of history for Tunis, refreshed every 15 minutes, with an offline cache.
- The degradation factor uses the 30-day cumulative rainfall and the number of days at 32 °C or more. Simulated sensors follow the real temperature and humidity.

### 3D command center (`static/twin-city.js`, Three.js, fully procedural)
- Urban boulevard with sidewalks, crosswalks, cross streets and animated traffic lights.
- Simulated traffic on 4 lanes (cars, vans, buses, trucks) with safe following distances, red-light stops and slowdowns near potholes.
- IoT sensors linked to a LoRaWAN gateway (simulated), with animated data packets on every measurement.
- Layers and filters: defects, sensors, vehicles, traffic density, road health, buildings; by severity and defect type.
- Views: overview, segment, top-down, street level, and a **virtual drive-through inspection**.
- **Timeline:** past (replay) · today (live) · future (+10 years, *without maintenance* / *with maintenance*).
- Measured performance: about 105 draw calls, about 120,000 triangles, 60 fps on an integrated GPU.

### Application modules
- **Dashboard** with network KPIs
- **Inspection & AI:** image upload, OpenCV detection (classes D00 / D10 / D20 / D40), configurable threshold, human validation
- **Real-time IoT:** vibration, temperature, humidity and traffic per sensor, streamed over WebSocket
- **Simulation:** maintenance scenarios with before/after comparison and cost estimates
- **History & audit:** timeline of inspections, defects, maintenance and simulations, plus an action log
- **Twin poster** (`/static/poster.html`): a presentation view showing the physical road and the digital twin side by side, with PNG export

## Tech stack

| Layer | Technology |
|---|---|
| Backend | Python, FastAPI, SQLite |
| AI / vision | OpenCV (prototype heuristic detector) |
| Frontend | HTML / CSS / JavaScript (served by FastAPI) |
| 2D map | Leaflet + OpenStreetMap |
| 3D | Three.js |
| Real-time | Built-in IoT simulator + WebSocket |
| Charts | Chart.js |
| Open data | OpenStreetMap (Overpass), Open-Meteo |

## Getting started

### 1. Install dependencies

```bash
git clone https://github.com/ayoub-kochtben/SmartRoad-Twin-.git
cd SmartRoad-Twin-
python -m pip install -r requirements.txt
```

### 2. Run the app

```bash
python run.py
```

Then open **http://127.0.0.1:8000**. The SQLite database is created and seeded automatically on first launch.

Optional settings (see `.env.example`): `APP_HOST`, `APP_PORT`, `DEMO_MODE`, `SECRET_KEY`.

To re-import the OpenStreetMap data (uses the public Overpass server, please use it sparingly):

```bash
python -m app.osm_import --fetch
```

### Demo accounts

| Role | Email | Password |
|---|---|---|
| Admin | `admin@smartroad.local` | `admin123` |
| Operator | `operator@smartroad.local` | `operator123` |
| Manager | `manager@smartroad.local` | `manager123` |

## API overview

**Core**
- `POST /api/auth/login`
- `GET /api/roads`, `POST /api/roads`, `GET /api/roads/{id}/segments`
- `POST /api/inspections`, `POST /api/inspections/{id}/media`
- `POST /api/ai/detect`
- `GET /api/segments/{id}/twin`, `/history`, `/measurements`
- `POST /api/simulations`
- `GET /api/dashboard/summary`
- `WS /ws/iot`

**Digital twin**
- `GET /api/twin/network`
- `GET /api/twin/segments/{id}/state?at=`
- `GET /api/twin/segments/{id}/forecast?horizon=`
- `GET /api/twin/segments/{id}/snapshots`
- `GET /api/twin/timeline`, `GET /api/twin/events`
- `GET | PUT /api/twin/model`
- `POST /api/maintenance`, `POST /api/maintenance/{id}/complete`
- `GET /api/weather`, `GET /api/twin/osm`

## Project structure

```text
app/            FastAPI backend (API, database, AI detector, twin engine, IoT simulator, OSM & weather)
static/         Frontend (dashboard, 3D twin, poster)
data/osm/       OpenStreetMap extract of Avenue Habib Bourguiba
docs/           Screenshots, demo video and certificate
run.py          Entry point
requirements.txt
SmartRoad_Twin_Cahier_des_Charges.md   Project specification (French)
```

## Known limitations

- The detector is a **heuristic OpenCV prototype** for demonstration. Robust detection needs a trained YOLO model on a road dataset (e.g. RDD2022), evaluated with precision / recall / mAP on a held-out test set.
- Defect geolocation is **approximated** along the segment when the image has no GPS EXIF data.
- IoT measurements are **simulated**; there are no physical sensors.
- The condition score and costs are **experimental indicators** based on documented assumptions, not regulatory values.
- SQLite is used for local portability; the target architecture in the specification uses PostgreSQL / PostGIS.

## Roadmap

- Plug a real YOLOv8 model (RDD2022) into `app/ai_detector.py` (same output contract)
- Move to PostgreSQL / PostGIS with migrations
- Real MQTT broker (Mosquitto) and a separate simulator service
- Robust JWT auth and strict backend RBAC
- PDF / CSV report export
- Automated tests and CI

## Certification

This project builds on the **Introduction to Digital Twins** course completed on LinkedIn Learning (December 18, 2026).

| | |
|---|---|
| **Course** | Introduction to Digital Twins |
| **Platform** | LinkedIn Learning |
| **Completed by** | Ayoub Kochtben |
| **Date** | December 18, 2026 |
| **Skills covered** | AI agents · Technology solutions · Artificial intelligence (AI) |
| **CPE credit** | 3.00 (NASBA, field of study: Information Technology) |
| **Certificate ID** | `a9cce874c8d784bf07205e9f4f2d8607484bb6e51583a6c841a8ecc00d4dff63` |

[![Introduction to Digital Twins certificate (LinkedIn Learning)](docs/certificates/linkedin-learning-introduction-to-digital-twins.png)](docs/certificates/linkedin-learning-introduction-to-digital-twins.pdf)

PDF version: [docs/certificates/linkedin-learning-introduction-to-digital-twins.pdf](docs/certificates/linkedin-learning-introduction-to-digital-twins.pdf)

## Credits

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL)
- Weather data by [Open-Meteo](https://open-meteo.com/) (CC BY 4.0)
- Academic project, ISIMS · IC DT-P · 2026/2027
