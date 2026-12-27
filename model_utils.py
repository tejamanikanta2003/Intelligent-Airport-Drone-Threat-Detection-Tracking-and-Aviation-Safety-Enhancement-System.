"""
model_utils.py
==============
The seam between the dashboard and your real ML pipeline.

Every function here returns realistic, randomized stand-ins so the whole
system (backend + frontend + websockets) runs end-to-end with zero GPU,
zero trained weights, and zero datasets. When your models are ready,
replace the body of each function with real inference and leave the
signatures (inputs/outputs) untouched — nothing else in app.py needs to
change.

Pipeline this file implements:
  1. detect_objects()   -> YOLOv8: find object bounding boxes in a frame
  2. classify_object()  -> ResNet-50: drone vs. bird, + drone model/type
  3. score_anomaly()    -> Isolation Forest: flight-behavior anomaly score
  4. run_pipeline()      -> chains 1-3 for a single uploaded frame (used by
                            the /api/infer endpoint)
"""

import random
import uuid

DRONE_MODELS = [
    "DJI Phantom 4", "DJI Mavic 3", "Parrot Anafi", "Autel EVO II",
    "Skydio 2", "FPV Racing", "Military UAV", "Unknown",
]


def detect_objects(frame_bytes: bytes):
    """
    TODO (real version):
        from ultralytics import YOLO
        model = YOLO("weights/drone_yolov8.pt")
        results = model.predict(frame_bytes)
        return [{"bbox": r.boxes.xyxy.tolist(), "conf": float(r.boxes.conf)} ...]

    Stub: pretend YOLOv8 found between 1 and 3 objects in the frame.
    """
    n = random.randint(1, 3)
    return [
        {
            "bbox": [random.randint(0, 400), random.randint(0, 300),
                      random.randint(400, 640), random.randint(300, 480)],
            "conf": round(random.uniform(0.7, 0.99), 3),
        }
        for _ in range(n)
    ]


def classify_object(crop_bytes: bytes):
    """
    TODO (real version):
        from torchvision import models, transforms
        resnet = models.resnet50(weights="IMAGENET1K_V2")
        # fine-tuned head: [bird, dji_phantom, dji_mavic, ..., unknown]
        logits = resnet(preprocess(crop_bytes))
        label, confidence = softmax_argmax(logits)
        return {"type": "drone" | "bird", "model": label, "confidence": confidence}

    Stub: random but plausible drone/bird classification.
    """
    is_drone = random.random() > 0.28
    return {
        "type": "drone" if is_drone else "bird",
        "model": random.choice(DRONE_MODELS) if is_drone else "—",
        "confidence": round(random.uniform(0.82, 0.99) if is_drone else random.uniform(0.65, 0.95), 3),
    }


def score_anomaly(track_features: dict):
    """
    track_features expected keys: speed, altitude, heading_variance,
    zone_dwell_time, rf_signal_strength.

    TODO (real version):
        from sklearn.ensemble import IsolationForest
        import joblib
        clf = joblib.load("weights/isolation_forest.pkl")
        score = -clf.score_samples([feature_vector])[0]   # higher = more anomalous
        return {"anomaly": score > THRESHOLD, "score": float(score)}

    Stub: erratic heading/speed combos score higher.
    """
    speed = track_features.get("speed", 10)
    heading_variance = track_features.get("heading_variance", 5)
    raw = (heading_variance / 40) * 0.6 + (speed / 40) * 0.4
    raw = min(1.0, max(0.0, raw + random.uniform(-0.1, 0.1)))
    return {"anomaly": raw > 0.55, "score": round(raw, 3)}


def run_pipeline(image_file):
    """
    Full pipeline for a single uploaded frame — used by POST /api/infer.
    Wire a real camera/RTSP grabber to call this per-frame instead of a
    file upload once you move past prototyping.
    """
    frame_bytes = image_file.read() if image_file else b""

    detections = detect_objects(frame_bytes)
    results = []
    for det in detections:
        cls = classify_object(frame_bytes)  # pass det's crop in the real version
        anomaly = score_anomaly({
            "speed": random.uniform(1, 38),
            "heading_variance": random.uniform(0, 40),
        })
        results.append({
            "id": str(uuid.uuid4()),
            "bbox": det["bbox"],
            "detection_confidence": det["conf"],
            "type": cls["type"],
            "model": cls["model"],
            "classification_confidence": cls["confidence"],
            "anomaly": anomaly["anomaly"],
            "anomaly_score": anomaly["score"],
        })
    return {"objects": results}
