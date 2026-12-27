"""
app.py — Airport Drone Threat Detection backend

Serves:
  - REST API for detections, zones, geofences, datasets, videos, stats,
    system health, weather, model performance, and response actions.
  - A Socket.IO stream that pushes live detection/telemetry updates so
    the dashboard updates without polling.
  - POST /api/infer — the real entry point for your YOLOv8 + ResNet-50 +
    Isolation Forest pipeline (see model_utils.py).

Run:
    pip install -r requirements.txt
    python app.py
    # backend listens on http://localhost:5000

The simulator thread below stands in for a real camera/radar/RF/ADS-B
feed so you can develop and demo the frontend before models or hardware
are wired up. Flip SIMULATE = False once run_pipeline() is fed by a real
frame source, and call the socketio.emit(...) lines from your own capture
loop instead of the background thread.
"""

import math
import random
import threading
import time
import uuid
from datetime import datetime, timezone

from flask import Flask, jsonify, request, send_from_directory
from flask_cors import CORS
from flask_socketio import SocketIO

from model_utils import run_pipeline, DRONE_MODELS

SIMULATE = True

app = Flask(__name__)
CORS(app)
socketio = SocketIO(app, cors_allowed_origins="*", async_mode="threading")

ZONES = ["A1", "A2", "A3", "B1", "B2", "C1", "C2"]
ZONE_RECTS = {
    "A1": {"x": 35, "y": 30, "w": 135, "h": 85}, "A2": {"x": 182, "y": 30, "w": 135, "h": 85},
    "A3": {"x": 330, "y": 30, "w": 135, "h": 85}, "B1": {"x": 35, "y": 160, "w": 135, "h": 85},
    "B2": {"x": 182, "y": 160, "w": 135, "h": 85}, "C1": {"x": 330, "y": 160, "w": 135, "h": 85},
    "C2": {"x": 182, "y": 250, "w": 135, "h": 35},
}
GEOFENCES = [
    {"name": "R1 — Terminal approach", "x": 250, "y": 75, "r": 55},
    {"name": "R2 — Fuel depot", "x": 400, "y": 195, "r": 45},
]
DATASETS = [
    {"name": "MAV-Vid Drone Dataset", "meta": "12,000 images · RGB", "type": "Drone RGB",
     "url": "https://www.kaggle.com/datasets/andrewmvd/drone-detection"},
    {"name": "Thermal Drone Dataset", "meta": "8,500 frames · IR thermal", "type": "Thermal",
     "url": "https://www.kaggle.com/datasets/dasmehdixtr/drone-dataset-uav"},
    {"name": "Bird vs Drone Classifier", "meta": "6,200 samples · mixed", "type": "Bird/Drone",
     "url": "https://www.kaggle.com/datasets/imeditechnic/drones-birds-and-insects"},
    {"name": "UAV Detection (YOLO)", "meta": "15,000 images · annotated", "type": "YOLO format",
     "url": "https://universe.roboflow.com/drone-detection-datasets"},
    {"name": "Drone Thermal IR", "meta": "3,800 frames · FLIR", "type": "Thermal IR",
     "url": "https://www.kaggle.com/datasets/dasmehdixtr/drone-dataset-uav"},
    {"name": "RF Signal UAV Dataset", "meta": "4,500 samples · RF spectra", "type": "RF fingerprint",
     "url": "https://www.kaggle.com/datasets/sgshaikh/uav-rf-signal-classification"},
    {"name": "ADS-B Flight Tracks", "meta": "20,000 tracks · telemetry", "type": "ADS-B",
     "url": "https://opensky-network.org/datasets"},
]
VIDEOS = [
    {"title": "YOLOv8 drone detection", "desc": "Real-time detection on a live airport feed",
     "url": "https://www.youtube.com/results?search_query=yolov8+drone+detection+airport"},
    {"title": "Thermal UAV tracking", "desc": "FLIR thermal imaging for night detection",
     "url": "https://www.youtube.com/results?search_query=thermal+uav+drone+detection"},
    {"title": "Bird vs drone classifier", "desc": "CNN classifying bird and drone objects",
     "url": "https://www.youtube.com/results?search_query=bird+vs+drone+detection+AI"},
    {"title": "Radar drone tracking", "desc": "Multi-sensor fusion for path tracking",
     "url": "https://www.youtube.com/results?search_query=radar+drone+tracking+system"},
]
PERFORMANCE = {
    "confusion_matrix": {"drone_as_drone": 1842, "drone_as_bird": 63,
                          "bird_as_drone": 71, "bird_as_bird": 1204},
    "accuracy": 0.964, "precision_drone": 0.967, "recall_drone": 0.967,
    "f1": 0.964, "anomaly_detection_rate": 0.912, "false_positive_rate": 0.038,
}

detections = {}
event_log = []
health = {"fps": 27, "gpu": 58, "latency": 14}
weather = {"wind": 12, "dir": 210, "visibility": 8.0, "precip": False}
hourly_history = [4, 7, 3, 8, 12, 9, 6, 14, 11, 8, 5, 9, 16, 13, 10, 7, 11, 8, 14, 9, 7, 12, 6, 8]
lock = threading.Lock()


def now():
    return datetime.now(timezone.utc).strftime("%H:%M:%S")


def new_detection():
    is_drone = random.random() > 0.28
    is_anomaly = is_drone and random.random() > 0.6
    zone = random.choice(ZONES)
    zr = ZONE_RECTS[zone]
    return {
        "id": str(uuid.uuid4()),
        "type": "drone" if is_drone else "bird",
        "model": random.choice(DRONE_MODELS) if is_drone else "—",
        "speed": round(random.uniform(4, 38) if is_drone else random.uniform(1, 12), 1),
        "altitude": random.randint(20, 400),
        "confidence": round(random.uniform(0.82, 0.99) if is_drone else random.uniform(0.65, 0.95), 3),
        "anomaly": is_anomaly,
        "anomaly_score": round(random.uniform(0.62, 0.97) if is_anomaly else random.uniform(0.05, 0.35), 3),
        "threat": ("high" if random.random() > 0.5 else "medium") if is_anomaly
                  else ("medium" if random.random() > 0.7 else "low"),
        "zone": zone,
        "x": random.uniform(60, 440), "y": random.uniform(40, 260),
        "heading": random.uniform(0, 360),
        "map_x": random.uniform(zr["x"] + 20, zr["x"] + zr["w"] - 20),
        "map_y": random.uniform(zr["y"] + 15, zr["y"] + zr["h"] - 15),
        "rf_signal": round(random.uniform(0.55, 0.97) if is_drone else random.uniform(0.05, 0.3), 3),
        "thermal_confidence": round(random.uniform(0.55, 0.96), 3),
        "adsb": is_drone and random.random() > 0.75,
        "acknowledged": False,
        "first_seen": now(),
    }


def geofence_hit(x, y):
    for g in GEOFENCES:
        if math.hypot(x - g["x"], y - g["y"]) < g["r"]:
            return g["name"]
    return None


for _ in range(9):
    d = new_detection()
    detections[d["id"]] = d


def log_event(message, severity="info"):
    entry = {"time": now(), "message": message, "severity": severity}
    event_log.insert(0, entry)
    del event_log[50:]
    socketio.emit("event_log", entry)
    return entry


EVENT_MESSAGES = [
    ("Bird flock detected, low speed", "info"),
    ("Drone classified via ResNet-50", "info"),
    ("Isolation Forest flagged a flight anomaly", "warning"),
    ("Thermal signature matched — UAV (IR sensor)", "info"),
    ("RF scanner correlated a control-link signature", "info"),
    ("ADS-B cross-check: no transponder — unregistered UAV", "warning"),
    ("Geofence violation — restricted zone breach", "critical"),
]


def simulate():
    tick = 0
    while True:
        time.sleep(1)
        tick += 1
        with lock:
            for d in detections.values():
                rad = math.radians(d["heading"])
                d["x"] = min(430, max(70, d["x"] + math.cos(rad) * random.uniform(1, 4)))
                d["y"] = min(265, max(35, d["y"] + math.sin(rad) * random.uniform(1, 4)))
                d["heading"] = (d["heading"] + random.uniform(-8, 8)) % 360
                d["speed"] = round(min(40, max(1, d["speed"] + random.uniform(-1.5, 1.5))), 1)

            if random.random() > 0.6 and len(detections) < 13:
                nd = new_detection()
                detections[nd["id"]] = nd
            if random.random() > 0.75 and len(detections) > 5:
                del detections[random.choice(list(detections.keys()))]

            health["fps"] = min(30, max(18, health["fps"] + random.uniform(-1, 1)))
            health["gpu"] = min(92, max(30, health["gpu"] + random.uniform(-3, 3)))
            health["latency"] = min(28, max(6, health["latency"] + random.uniform(-1, 1)))
            weather["wind"] = min(35, max(2, weather["wind"] + random.uniform(-1, 1)))

            socketio.emit("detections_update", {"detections": list(detections.values())})
            socketio.emit("health_update", health)
            socketio.emit("weather_update", weather)

        if tick % 4 == 0:
            msg, sev = random.choice(EVENT_MESSAGES)
            log_event(msg, sev)
            if sev == "critical":
                log_event("High-threat drone requires operator acknowledgment", "critical")


# ---------- REST API ----------

@app.route("/api/detections")
def get_detections():
    with lock:
        return jsonify(list(detections.values()))


@app.route("/api/detections/<det_id>")
def get_detection(det_id):
    d = detections.get(det_id)
    if not d:
        return jsonify({"error": "not found"}), 404
    d = dict(d)
    d["geofence_violation"] = geofence_hit(d["map_x"], d["map_y"])
    return jsonify(d)


@app.route("/api/detections/<det_id>/acknowledge", methods=["POST"])
def acknowledge(det_id):
    d = detections.get(det_id)
    if not d:
        return jsonify({"error": "not found"}), 404
    d["acknowledged"] = not d["acknowledged"]
    log_event(f"Operator {'acknowledged' if d['acknowledged'] else 'reopened'} threat "
              f"{d['model'] if d['type']=='drone' else 'bird'} in zone {d['zone']}", "info")
    socketio.emit("detections_update", {"detections": list(detections.values())})
    return jsonify(d)


@app.route("/api/stats")
def stats():
    with lock:
        vals = list(detections.values())
    total = len(vals) or 1
    drones = [d for d in vals if d["type"] == "drone"]
    return jsonify({
        "total": len(vals),
        "drones": len(drones),
        "birds": len(vals) - len(drones),
        "anomalies": sum(1 for d in vals if d["anomaly"]),
        "high_threats": sum(1 for d in vals if d["threat"] == "high"),
        "geofence_violations": sum(1 for d in vals if geofence_hit(d["map_x"], d["map_y"])),
        "avg_speed": round(sum(d["speed"] for d in vals) / total, 1),
        "avg_confidence": round(sum(d["confidence"] for d in vals) / total, 3),
        "zones_active": len({d["zone"] for d in vals}),
    })


@app.route("/api/zones")
def zones():
    return jsonify({"zones": ZONES, "rects": ZONE_RECTS})


@app.route("/api/geofences")
def geofences():
    return jsonify(GEOFENCES)


@app.route("/api/datasets")
def datasets():
    return jsonify(DATASETS)


@app.route("/api/videos")
def videos():
    return jsonify(VIDEOS)


@app.route("/api/performance")
def performance():
    return jsonify(PERFORMANCE)


@app.route("/api/health")
def get_health():
    return jsonify(health)


@app.route("/api/weather")
def get_weather():
    return jsonify(weather)


@app.route("/api/history")
def history():
    return jsonify(hourly_history)


@app.route("/api/events")
def events():
    return jsonify(event_log[:30])


@app.route("/api/infer", methods=["POST"])
def infer():
    """Real inference entry point. POST an image file under 'image'."""
    image = request.files.get("image")
    result = run_pipeline(image)
    return jsonify(result)


@app.route("/api/actions/<action>", methods=["POST"])
def take_action(action):
    """Stub response-action endpoints: jam / alert-atc / dispatch-interceptor.
    Wire these to real RF jamming hardware, ATC messaging systems, or
    interceptor-drone dispatch APIs as they become available."""
    target_id = request.json.get("target_id") if request.is_json else None
    labels = {
        "jam": "RF jammer deployed against target",
        "alert-atc": "ATC/tower alert sent for current threats",
        "dispatch-interceptor": "Interceptor drone dispatched to target",
    }
    message = labels.get(action, f"Action '{action}' triggered")
    log_event(message, "critical" if action == "jam" else "warning")
    return jsonify({"ok": True, "action": action, "target_id": target_id})


@app.route("/api/health-check")
def health_check():
    return jsonify({"status": "ok"})


# ---------- optional: serve the frontend directly from Flask ----------
# Lets you run ONLY `python app.py` and open http://localhost:5000 instead
# of running a second static server for the frontend folder.
import os
FRONTEND_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "frontend")


@app.route("/")
def serve_index():
    if os.path.isdir(FRONTEND_DIR):
        return send_from_directory(FRONTEND_DIR, "index.html")
    return jsonify({"status": "backend running", "frontend": "not found next to backend/"})


@app.route("/<path:filename>")
def serve_static(filename):
    if os.path.isdir(FRONTEND_DIR) and os.path.isfile(os.path.join(FRONTEND_DIR, filename)):
        return send_from_directory(FRONTEND_DIR, filename)
    return jsonify({"error": "not found"}), 404


if __name__ == "__main__":
    if SIMULATE:
        threading.Thread(target=simulate, daemon=True).start()
    print("Airport Drone Threat Detection backend running at http://localhost:5000")
    socketio.run(app, host="0.0.0.0", port=5000, debug=True, allow_unsafe_werkzeug=True)
