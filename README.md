# Intelligent-Airport-Drone-Threat-Detection-Tracking-and-Aviation-Safety-Enhancement-System.

# Airport Drone Threat Detection — full stack (Flask + vanilla JS)

A working backend/frontend pair for your airport drone threat detection
project: live radar, airport map with geofences, simulated camera feed,
thermal/RF sensor panels, analytics, model performance, dataset and video
links — all driven by a Flask + Socket.IO backend over a real network
connection (not a static mockup).

The backend currently **simulates** detections (random but realistic
drone/bird tracks, speeds, anomalies) so the whole system runs with zero
GPU and zero trained models. `backend/model_utils.py` is the one file you
edit to plug in real YOLOv8 + ResNet-50 + Isolation Forest inference —
every function there has a `TODO (real version)` block showing exactly
what to replace.

```
drone-detection-system/
├── backend/
│   ├── app.py            Flask + Socket.IO server, REST API, simulator
│   ├── model_utils.py     YOLOv8 / ResNet-50 / Isolation Forest seam
│   └── requirements.txt
├── frontend/
│   ├── index.html         Dashboard layout
│   ├── style.css          Dark console styling
│   └── app.js             Socket.IO client, SVG radar/map, Chart.js
└── README.md               (this file)
```

## 1. Open in VS Code

```bash
code drone-detection-system
```

Install the **Python** extension if you don't have it (for debugging/
linting). No frontend build tooling or `npm install` is required — the
frontend is plain HTML/CSS/JS loaded from CDN (Chart.js, Socket.IO client).

## 2. Run the backend

Open a VS Code terminal (``Ctrl+` ``):

```bash
cd drone-detection-system/backend
python -m venv venv

# Windows
venv\Scripts\activate
# macOS / Linux
source venv/bin/activate

pip install -r requirements.txt
python app.py
```

You should see:

```
Airport Drone Threat Detection backend running at http://localhost:5000
```

The backend **also serves the frontend** (see `serve_index`/`serve_static`
in `app.py`), so the simplest path is to just open:

```
http://localhost:5000
```

in your browser. The dashboard, radar, and live detections will load and
start updating immediately — no second server needed.

## 3. (Optional) run the frontend separately

If you'd rather use VS Code's **Live Server** extension or any static
file server for the frontend (useful if you're actively editing HTML/CSS
and want hot reload):

1. Keep the backend running on port 5000 (step 2).
2. Right-click `frontend/index.html` → **Open with Live Server** (or
   `python -m http.server 5500` from inside `frontend/`).
3. `app.js` auto-detects it isn't on port 5000 and points API calls at
   `http://localhost:5000` instead — no config needed.

## 4. What's live vs. simulated

| Feature | Status |
|---|---|
| Radar, map, table, threats, charts | **Live** — pushed from the backend over Socket.IO every second |
| Acknowledge threat / response actions | **Live** — real POST requests, logged server-side |
| Export incident report | **Live** — downloads current in-memory detection state as JSON |
| Drone/bird detection, classification, anomaly score | **Simulated** — see `model_utils.py` to wire real models |
| Datasets / videos / model performance tabs | Static reference links + numbers, served from the backend so they're easy to edit in one place |

## 5. Wiring in real models

Open `backend/model_utils.py`. Each function already has the right
input/output shape — swap the body for real inference:

```python
def detect_objects(frame_bytes: bytes):
    from ultralytics import YOLO
    model = YOLO("weights/drone_yolov8.pt")
    ...
```

Uncomment the matching packages in `requirements.txt` (`ultralytics`,
`torch`, `torchvision`, `scikit-learn`, `opencv-python`) and `pip install`
again. Then either:

- Feed real frames into `run_pipeline()` via `POST /api/infer` (multipart
  `image` field) from a camera-grabbing script, or
- Replace the `simulate()` loop in `app.py` with your real sensor/radar/
  RF/ADS-B ingestion, calling the same `socketio.emit("detections_update", ...)`
  shape so the frontend needs no changes.

## 6. Datasets referenced

The Datasets tab links to: MAV-Vid (RGB drone detection), a thermal/FLIR
UAV dataset, a bird-vs-drone classification set, a YOLO-annotated UAV set
on Roboflow, an RF-signal UAV fingerprint dataset, and OpenSky's ADS-B
flight tracks — edit the `DATASETS` list in `backend/app.py` to add your
own.

## Troubleshooting

- **"Backend unreachable" chip stays red** — confirm `python app.py` is
  still running and nothing else is bound to port 5000 (`lsof -i :5000`
  on macOS/Linux, `netstat -ano | findstr 5000` on Windows).
- **CORS errors in the browser console** — only happens if you're serving
  the frontend from a different origin without `flask-cors` installed;
  re-run `pip install -r requirements.txt`.
- **Socket.IO fails to connect** — some corporate proxies block
  WebSockets; the client falls back to polling automatically
  (`transports: ["websocket","polling"]` in `app.js`).
