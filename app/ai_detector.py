import cv2
import numpy as np
from pathlib import Path

# Classes supported by the heuristic prototype detector.
# The architecture is designed so a trained YOLO model (e.g. RDD2022 D00/D10/D20/D40)
# can replace this module without changing the API contract.
CLASSES = {
    "D40": "Nid-de-poule (pothole)",
    "D00": "Fissure longitudinale",
    "D10": "Fissure transversale",
    "D20": "Fissuration en faïençage",
}

def _iou(a, b):
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    x1 = max(ax, bx); y1 = max(ay, by)
    x2 = min(ax+aw, bx+bw); y2 = min(ay+ah, by+bh)
    inter = max(0, x2-x1) * max(0, y2-y1)
    union = aw*ah + bw*bh - inter
    return inter / union if union else 0

def _nms(dets, thresh=0.35):
    dets = sorted(dets, key=lambda d: d["confidence"], reverse=True)
    keep = []
    for d in dets:
        if all(_iou(d["bbox_px"], k["bbox_px"]) < thresh for k in keep):
            keep.append(d)
    return keep

def detect_defects(image_path: str, conf_threshold: float = 0.35, max_detections: int = 20):
    """
    Heuristic OpenCV detector (prototype).
    - Dark blob regions -> pothole candidates (D40)
    - Elongated edge regions -> crack candidates (D00/D10/D20)
    Returns list of detections with normalized bbox [x,y,w,h].
    """
    path = Path(image_path)
    img = cv2.imdecode(np.fromfile(str(path), dtype=np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Impossible de lire l'image")
    h, w = img.shape[:2]
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    blur = cv2.GaussianBlur(gray, (5, 5), 0)

    detections = []

    # --- Pothole / dark patch detection ---
    # adaptive threshold to find dark regions
    dark = cv2.adaptiveThreshold(blur, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                 cv2.THRESH_BINARY_INV, 35, 15)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
    dark = cv2.morphologyEx(dark, cv2.MORPH_CLOSE, kernel, iterations=2)
    dark = cv2.morphologyEx(dark, cv2.MORPH_OPEN, kernel, iterations=1)
    contours, _ = cv2.findContours(dark, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    for c in contours:
        area = cv2.contourArea(c)
        if area < (h*w)*0.002 or area > (h*w)*0.25:
            continue
        x, y, bw, bh = cv2.boundingRect(c)
        aspect = bw / max(bh, 1)
        if aspect > 5 or aspect < 0.2:
            continue
        # darkness score: how much darker than surroundings
        roi = gray[y:y+bh, x:x+bw]
        mean_roi = float(np.mean(roi))
        mean_global = float(np.mean(gray))
        darkness = max(0.0, min(1.0, (mean_global - mean_roi) / 80.0))
        fill = area / (bw*bh + 1e-6)
        conf = 0.35 + 0.4 * darkness + 0.2 * min(1.0, fill)
        conf = float(max(0.25, min(0.95, conf)))
        if conf < conf_threshold:
            continue
        detections.append({
            "class_name": "D40",
            "class_label": CLASSES["D40"],
            "confidence": round(conf, 3),
            "bbox_px": [int(x), int(y), int(bw), int(bh)],
            "severity": "high" if area > (h*w)*0.03 else "medium",
        })

    # --- Crack detection (edges -> elongated components) ---
    edges = cv2.Canny(blur, 40, 120)
    kernel2 = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
    edges_d = cv2.dilate(edges, kernel2, iterations=1)
    edges_d = cv2.morphologyEx(edges_d, cv2.MORPH_CLOSE, kernel2, iterations=1)
    contours2, _ = cv2.findContours(edges_d, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    for c in contours2:
        area = cv2.contourArea(c)
        if area < (h*w)*0.0015:
            continue
        x, y, bw, bh = cv2.boundingRect(c)
        aspect = max(bw, bh) / max(min(bw, bh), 1)
        extent = area / (bw*bh + 1e-6)
        # cracks: elongated or thin network
        if aspect >= 2.8:
            # elongated -> longitudinal or transverse
            if bw >= bh * 1.3:
                cls = "D10"  # transverse (horizontal in image)
            else:
                cls = "D00"  # longitudinal
            conf = 0.4 + 0.25 * min(1.0, aspect / 8.0) + 0.15 * min(1.0, area / ((h*w)*0.02))
        elif extent < 0.35 and area > (h*w)*0.01:
            cls = "D20"  # alligator/network-like
            conf = 0.38 + 0.25 * min(1.0, area / ((h*w)*0.05))
        else:
            continue
        conf = float(max(0.25, min(0.93, conf)))
        if conf < conf_threshold:
            continue
        severity = "high" if area > (h*w)*0.04 else ("medium" if area > (h*w)*0.015 else "low")
        detections.append({
            "class_name": cls,
            "class_label": CLASSES[cls],
            "confidence": round(conf, 3),
            "bbox_px": [int(x), int(y), int(bw), int(bh)],
            "severity": severity,
        })

    # Second pass: simple dark-spot detection (helps on uniform asphalt images)
    if len([d for d in detections if d['class_name']=='D40']) == 0:
        mean_v = float(np.mean(gray))
        std_v = float(np.std(gray))
        thr = max(30, mean_v - max(18, 1.2*std_v))
        _, dark2 = cv2.threshold(gray, thr, 255, cv2.THRESH_BINARY_INV)
        dark2 = cv2.morphologyEx(dark2, cv2.MORPH_CLOSE, kernel, iterations=2)
        contours3, _ = cv2.findContours(dark2, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for c in contours3:
            area = cv2.contourArea(c)
            if area < (h*w)*0.003 or area > (h*w)*0.25:
                continue
            x,y,bw,bh = cv2.boundingRect(c)
            aspect = bw/max(bh,1)
            if aspect > 4 or aspect < 0.25:
                continue
            roi = gray[y:y+bh, x:x+bw]
            conf = 0.45 + 0.35 * min(1.0, (mean_v - float(np.mean(roi))) / 60.0)
            conf = float(max(0.3, min(0.92, conf)))
            if conf >= conf_threshold:
                detections.append({
                    "class_name": "D40",
                    "class_label": CLASSES["D40"],
                    "confidence": round(conf,3),
                    "bbox_px":[int(x),int(y),int(bw),int(bh)],
                    "severity": "high" if area > (h*w)*0.03 else "medium",
                })

    detections = _nms(detections)[:max_detections]

    # normalize bboxes
    out = []
    for i, d in enumerate(detections):
        x, y, bw, bh = d.pop("bbox_px")
        out.append({
            "id_local": i + 1,
            "class_name": d["class_name"],
            "class_label": d["class_label"],
            "confidence": d["confidence"],
            "severity": d["severity"],
            "bbox": [round(x / w, 6), round(y / h, 6), round(bw / w, 6), round(bh / h, 6)],
        })

    # If nothing found, return an honest empty result (no fake detections).
    return {
        "image_width": w,
        "image_height": h,
        "detections": out,
        "model": {
            "name": "OpenCV-Heuristic-Prototype",
            "version": "1.0",
            "note": "Détecteur heuristique de démonstration. L'architecture supporte un modèle YOLO entraîné (ex: RDD2022) en remplacement.",
            "classes_supported": list(CLASSES.keys())
        }
    }
