import os, json, uuid, asyncio, random, shutil
from datetime import datetime, timedelta
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, UploadFile, File, Form, HTTPException, WebSocket, WebSocketDisconnect, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware

from .database import get_db, init_db, row_to_dict, now_iso, log_action
from .seed import seed_demo
from .ai_detector import detect_defects
from . import twin_engine as te
from . import weather as wx

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
UPLOAD_DIR = DATA_DIR / "uploads"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="SmartRoad Twin API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"], allow_credentials=True, allow_methods=["*"], allow_headers=["*"],
)

# --- simple demo sessions ---
SESSIONS = {}  # token -> user dict

def current_user(request: Request):
    auth = request.headers.get("Authorization", "")
    if auth.startswith("Bearer "):
        token = auth.split(" ", 1)[1]
        if token in SESSIONS:
            return SESSIONS[token]
    # allow demo mode without strict auth for ease of demo
    return {"id": 0, "name": "Visiteur Démo", "email": "demo@local", "role": "viewer"}

def require_role(request: Request, roles):
    u = current_user(request)
    if u["role"] not in roles and u["role"] != "admin":
        raise HTTPException(403, "Accès refusé pour ce rôle")
    return u

# --- WebSocket manager ---
class WSManager:
    def __init__(self):
        self.active = set()
    async def connect(self, ws: WebSocket):
        await ws.accept()
        self.active.add(ws)
    def disconnect(self, ws: WebSocket):
        self.active.discard(ws)
    async def broadcast(self, message: dict):
        dead = []
        for ws in list(self.active):
            try:
                await ws.send_json(message)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.active.discard(ws)

ws_manager = WSManager()

# --- IoT simulator state ---
SIM_STATE = {"running": True, "last": None}

def _insert_measurement(sensor_row, ts, vib, temp, hum, traf):
    conn = get_db()
    raw = json.dumps({"vibration": vib, "temperature": temp, "humidity": hum, "trafficLevel": traf})
    conn.execute("""INSERT INTO measurements (sensor_id,segment_id,timestamp,vibration,temperature,humidity,traffic_level,raw)
                    VALUES (?,?,?,?,?,?,?,?)""",
                 (sensor_row["id"], sensor_row["segment_id"], ts, vib, temp, hum, traf, raw))
    conn.commit()
    conn.close()
    return {
        "sensorId": sensor_row["sensor_uid"],
        "sensor_db_id": sensor_row["id"],
        "roadSegmentId": sensor_row["segment_id"],
        "timestamp": ts,
        "measurements": {"vibration": vib, "temperature": round(temp,2), "humidity": round(hum,2), "trafficLevel": round(traf,3)},
        "source": "simulated"
    }

import math

def _traffic_profile(hour: float) -> float:
    """Profil journalier de trafic (pointes du matin et du soir) — 0..1."""
    am = math.exp(-((hour - 8.0) ** 2) / 3.0)
    pm = math.exp(-((hour - 17.5) ** 2) / 4.0)
    return 0.18 + 0.55 * max(am, pm) + 0.15 * math.exp(-((hour - 13) ** 2) / 8.0)

TWIN_CACHE = {"pci": {}, "last_snapshot": None, "network": None}
WX_CUR = {}

async def weather_loop():
    """Météo réelle (Open-Meteo) toutes les 15 min ; événement du jumeau quand la pluie commence."""
    was_raining = None
    while True:
        try:
            await asyncio.to_thread(wx.refresh)
            summ = wx.summary()
            WX_CUR.clear(); WX_CUR.update(summ)
            cur = summ.get("current") or {}
            raining = (cur.get("precipitation") or 0) > 0
            if was_raining is not None and raining and not was_raining:
                conn = get_db()
                evt = te.add_event(conn, None, "weather", "medium", "Pluie détectée à Tunis",
                                   f"{cur.get('label')} — {cur.get('precipitation')} mm/h. La dégradation de la chaussée s'accélère (donnée réelle Open-Meteo).",
                                   {"precipitation": cur.get("precipitation")})
                conn.commit(); conn.close()
                await emit_event(evt)
            was_raining = raining
            await ws_manager.broadcast({"type": "weather", "data": summ})
        except Exception as e:
            print("[weather] erreur :", e)
        await asyncio.sleep(wx.REFRESH_S)

async def broadcast_twin_state(conn=None):
    own = conn is None
    conn = conn or get_db()
    try:
        net = te.network_state(conn)
        TWIN_CACHE["network"] = net
        for s in net["segments"]:
            TWIN_CACHE["pci"][s["segment_id"]] = s["pci"]
        await ws_manager.broadcast({"type": "twin_state", "data": {
            "as_of": net["as_of"], "network": net["network"],
            "segments": [{k: v for k, v in s.items() if k not in ("geometry", "coords", "defects")} for s in net["segments"]],
            "iot_running": SIM_STATE["running"],
        }})
    finally:
        if own:
            conn.close()

async def emit_event(evt):
    if evt:
        await ws_manager.broadcast({"type": "twin_event", "data": evt})

async def iot_simulator_loop():
    """Simulateur IoT couplé au jumeau : la vibration dépend de l'état (PCI) et du trafic,
    la température suit un cycle journalier ; quelques passages de poids lourds créent des pics."""
    await asyncio.sleep(2)
    while True:
        try:
            cfg = te.load_config()
            if SIM_STATE["running"]:
                conn = get_db()
                sensors = [row_to_dict(r) for r in conn.execute("SELECT * FROM sensors WHERE status='online'").fetchall()]
                conn.close()
                ts = now_iso()
                now = datetime.utcnow()
                hour = (now.hour + 1 + now.minute / 60) % 24  # heure locale approx. (UTC+1)
                for s in sensors:
                    sid = s["segment_id"]
                    pci = TWIN_CACHE["pci"].get(sid, 85)
                    traf = max(0, min(1, _traffic_profile(hour) + 0.05 * (sid % 3) + random.uniform(-0.08, 0.08)))
                    heavy = random.random() < 0.012
                    vib = 0.14 + 0.18 * traf + 0.55 * (100 - pci) / 100 + random.gauss(0, 0.025)
                    if heavy:
                        vib += random.uniform(0.25, 0.55)
                    vib = round(max(0, min(2.0, vib)), 3)
                    cur = WX_CUR.get("current") or {}
                    if cur.get("temperature") is not None:
                        # température de chaussée = air réel (Open-Meteo) + échauffement solaire le jour
                        temp = round(cur["temperature"] + (6.0 if cur.get("is_day") else -0.8) + sid * 0.3 + random.gauss(0, 0.35), 2)
                        hum = round(max(10, min(99, (cur.get("humidity") or 60) + random.gauss(0, 1.5))), 2)
                        if (cur.get("precipitation") or 0) > 0:
                            vib = round(vib + 0.04, 3)  # chaussée mouillée : plus de vibrations mesurées
                    else:
                        temp = round(19 + 9 * math.sin((hour - 9) / 24 * 2 * math.pi) + sid * 0.6 + random.gauss(0, 0.4), 2)
                        hum = round(max(15, min(98, 62 - 14 * math.sin((hour - 9) / 24 * 2 * math.pi) + sid * 2 + random.gauss(0, 1.5))), 2)
                    payload = _insert_measurement(s, ts, vib, temp, hum, round(traf, 3))
                    SIM_STATE["last"] = payload
                    await ws_manager.broadcast({"type": "iot_measurement", "data": payload})
                    c2 = get_db()
                    evt = te.check_anomaly(c2, s, vib, cfg)
                    c2.commit(); c2.close()
                    await emit_event(evt)
                conn = get_db()
                await broadcast_twin_state(conn)
                last = TWIN_CACHE["last_snapshot"]
                if not last or (now - last).total_seconds() >= 120:
                    for seg in conn.execute("SELECT id FROM segments").fetchall():
                        st = te.compute_state(conn, seg["id"], None, cfg, include_series=False)
                        te.record_snapshot(conn, st, "live")
                    conn.commit()
                    TWIN_CACHE["last_snapshot"] = now
                conn.close()
        except Exception as e:
            print("[iot] error:", e)
        await asyncio.sleep(4)

@app.on_event("startup")
async def startup():
    init_db()
    seed_demo()
    te.init_twin_tables()
    te.upgrade_demo_data()
    te.backfill_snapshots()
    conn = get_db()
    for s in te.network_state(conn)["segments"]:
        TWIN_CACHE["pci"][s["segment_id"]] = s["pci"]
    if not te.list_events(conn, limit=1):
        te.add_event(conn, None, "system", "info", "Jumeau numérique initialisé",
                     f"Moteur v{te.MODEL_VERSION} : état reconstruit pour {len(TWIN_CACHE['pci'])} segment(s).")
        conn.commit()
    conn.close()
    asyncio.create_task(weather_loop())
    asyncio.create_task(iot_simulator_loop())

# --- Auth ---
@app.post("/api/auth/login")
async def login(payload: dict):
    email = (payload.get("email") or "").strip().lower()
    password = payload.get("password") or ""
    conn = get_db()
    row = conn.execute("SELECT * FROM users WHERE lower(email)=? AND password=?", (email, password)).fetchone()
    conn.close()
    if not row:
        raise HTTPException(401, "Identifiants invalides")
    user = row_to_dict(row)
    user.pop("password", None)
    token = str(uuid.uuid4())
    SESSIONS[token] = user
    log_action(user["name"], "login", "user", user["email"])
    return {"token": token, "user": user}

@app.post("/api/auth/logout")
async def logout(request: Request):
    auth = request.headers.get("Authorization", "")
    if auth.startswith("Bearer "):
        SESSIONS.pop(auth.split(" ",1)[1], None)
    return {"ok": True}

@app.get("/api/auth/me")
async def me(request: Request):
    return {"user": current_user(request)}

# --- Roads / Segments ---
@app.get("/api/roads")
def list_roads():
    conn = get_db()
    roads = [row_to_dict(r) for r in conn.execute("SELECT * FROM roads ORDER BY id").fetchall()]
    for rd in roads:
        rd["segments_count"] = conn.execute("SELECT COUNT(*) c FROM segments WHERE road_id=?", (rd["id"],)).fetchone()["c"]
    conn.close()
    return roads

@app.post("/api/roads")
async def create_road(payload: dict, request: Request):
    require_role(request, ["admin", "operator"])
    name = (payload.get("name") or "").strip()
    if not name:
        raise HTTPException(400, "Nom requis")
    conn = get_db()
    cur = conn.execute("INSERT INTO roads (name,description,zone) VALUES (?,?,?)",
                       (name, payload.get("description",""), payload.get("zone","")))
    conn.commit()
    rid = cur.lastrowid
    row = row_to_dict(conn.execute("SELECT * FROM roads WHERE id=?", (rid,)).fetchone())
    conn.close()
    log_action(current_user(request)["name"], "create_road", f"road:{rid}", name)
    return row

@app.get("/api/roads/{road_id}/segments")
def list_segments(road_id: int):
    conn = get_db()
    segs = [row_to_dict(r) for r in conn.execute("SELECT * FROM segments WHERE road_id=? ORDER BY id", (road_id,)).fetchall()]
    for s in segs:
        s["defects_count"] = conn.execute("SELECT COUNT(*) c FROM defects WHERE segment_id=? AND status!='rejected'", (s["id"],)).fetchone()["c"]
    conn.close()
    return segs

@app.post("/api/roads/{road_id}/segments")
async def create_segment(road_id: int, payload: dict, request: Request):
    require_role(request, ["admin", "operator"])
    conn = get_db()
    if not conn.execute("SELECT id FROM roads WHERE id=?", (road_id,)).fetchone():
        conn.close(); raise HTTPException(404, "Route introuvable")
    cur = conn.execute("""INSERT INTO segments (road_id,name,lat_start,lng_start,lat_end,lng_end,length_m,metadata)
                          VALUES (?,?,?,?,?,?,?,?)""",
                       (road_id, payload.get("name","Segment"), payload.get("lat_start"), payload.get("lng_start"),
                        payload.get("lat_end"), payload.get("lng_end"), payload.get("length_m"),
                        json.dumps(payload.get("metadata", {}))))
    conn.commit()
    sid = cur.lastrowid
    row = row_to_dict(conn.execute("SELECT * FROM segments WHERE id=?", (sid,)).fetchone())
    conn.close()
    return row

@app.get("/api/segments/{segment_id}")
def get_segment(segment_id: int):
    conn = get_db()
    row = conn.execute("SELECT * FROM segments WHERE id=?", (segment_id,)).fetchone()
    conn.close()
    if not row: raise HTTPException(404, "Segment introuvable")
    return row_to_dict(row)

# --- Inspections ---
@app.get("/api/segments/{segment_id}/inspections")
def list_inspections(segment_id: int):
    conn = get_db()
    rows = [row_to_dict(r) for r in conn.execute(
        "SELECT * FROM inspections WHERE segment_id=? ORDER BY datetime(created_at) DESC", (segment_id,)).fetchall()]
    for ins in rows:
        ins["media"] = [row_to_dict(m) for m in conn.execute("SELECT * FROM media WHERE inspection_id=?", (ins["id"],)).fetchall()]
        ins["defects_count"] = conn.execute("SELECT COUNT(*) c FROM defects WHERE inspection_id=?", (ins["id"],)).fetchone()["c"]
    conn.close()
    return rows

@app.post("/api/inspections")
async def create_inspection(payload: dict, request: Request):
    require_role(request, ["admin", "operator"])
    segment_id = payload.get("segment_id")
    conn = get_db()
    if not conn.execute("SELECT id FROM segments WHERE id=?", (segment_id,)).fetchone():
        conn.close(); raise HTTPException(404, "Segment introuvable")
    cur = conn.execute("""INSERT INTO inspections (segment_id,operator,source,status,created_at)
                          VALUES (?,?,?,?,?)""",
                       (segment_id, payload.get("operator") or current_user(request)["name"],
                        payload.get("source","upload"), "in_progress", now_iso()))
    conn.commit()
    iid = cur.lastrowid
    row = row_to_dict(conn.execute("SELECT * FROM inspections WHERE id=?", (iid,)).fetchone())
    conn.close()
    log_action(current_user(request)["name"], "create_inspection", f"inspection:{iid}", f"segment:{segment_id}")
    return row

@app.post("/api/inspections/{inspection_id}/media")
async def upload_media(inspection_id: int, request: Request, file: UploadFile = File(...)):
    require_role(request, ["admin", "operator"])
    conn = get_db()
    ins = conn.execute("SELECT * FROM inspections WHERE id=?", (inspection_id,)).fetchone()
    if not ins:
        conn.close(); raise HTTPException(404, "Inspection introuvable")
    ext = (Path(file.filename or "").suffix or "").lower()
    if ext not in [".jpg",".jpeg",".png",".bmp",".webp"]:
        conn.close(); raise HTTPException(400, "Format image non supporté (jpg/png/bmp/webp)")
    content = await file.read()
    if len(content) > 15 * 1024 * 1024:
        conn.close(); raise HTTPException(400, "Fichier trop volumineux (max 15 Mo)")
    safe_name = f"{inspection_id}_{uuid.uuid4().hex[:8]}{ext}"
    dest = UPLOAD_DIR / safe_name
    dest.write_bytes(content)
    cur = conn.execute("""INSERT INTO media (inspection_id,kind,filename,path,created_at)
                          VALUES (?,?,?,?,?)""",
                       (inspection_id, "image", file.filename, safe_name, now_iso()))
    conn.commit()
    mid = cur.lastrowid
    row = row_to_dict(conn.execute("SELECT * FROM media WHERE id=?", (mid,)).fetchone())
    conn.close()
    return row

# --- AI detection ---
@app.post("/api/ai/detect")
async def ai_detect(payload: dict, request: Request):
    require_role(request, ["admin", "operator", "viewer"])
    inspection_id = payload.get("inspection_id")
    media_id = payload.get("media_id")
    conf_threshold = float(payload.get("conf_threshold", 0.35))
    conn = get_db()
    media = conn.execute("SELECT * FROM media WHERE id=?", (media_id,)).fetchone()
    insp = conn.execute("SELECT * FROM inspections WHERE id=?", (inspection_id,)).fetchone()
    if not media or not insp:
        conn.close(); raise HTTPException(404, "Inspection ou média introuvable")
    img_path = UPLOAD_DIR / media["path"]
    if not img_path.exists():
        conn.close(); raise HTTPException(404, "Fichier image introuvable")
    try:
        result = detect_defects(str(img_path), conf_threshold=conf_threshold)
    except Exception as e:
        conn.close(); raise HTTPException(400, f"Erreur analyse: {e}")

    seg = conn.execute("SELECT * FROM segments WHERE id=?", (insp["segment_id"],)).fetchone()
    created = []
    for d in result["detections"]:
        lat = lng = None
        if seg and seg["lat_start"] is not None:
            t = 0.3 + 0.4 * (d["bbox"][0] + d["bbox"][2]/2)
            t = max(0, min(1, t))
            lat = seg["lat_start"] + (seg["lat_end"] - seg["lat_start"]) * t
            lng = seg["lng_start"] + (seg["lng_end"] - seg["lng_start"]) * t
        cur = conn.execute("""INSERT INTO defects
            (inspection_id,segment_id,media_id,class_name,confidence,bbox,lat,lng,severity,status,source,created_at,notes)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (inspection_id, insp["segment_id"], media_id, d["class_name"], d["confidence"], json.dumps(d["bbox"]),
             lat, lng, d["severity"], "pending", "ai", now_iso(), ""))
        conn.commit()
        did = cur.lastrowid
        row = row_to_dict(conn.execute("SELECT * FROM defects WHERE id=?", (did,)).fetchone())
        row["class_label"] = d["class_label"]
        row["bbox"] = json.loads(row["bbox"])
        created.append(row)

    conn.execute("UPDATE inspections SET status='analyzed' WHERE id=?", (inspection_id,))
    conn.commit()
    conn.close()
    log_action(current_user(request)["name"], "ai_detect", f"inspection:{inspection_id}", f"{len(created)} detections")
    c2 = get_db()
    evt = te.add_event(c2, insp["segment_id"], "inspection", "info", "Nouvelle inspection analysée",
                       f"{len(created)} détection(s) IA en attente de validation humaine (non comptées dans l'état).",
                       {"inspection_id": inspection_id, "count": len(created)})
    c2.commit(); c2.close()
    await emit_event(evt)
    await ws_manager.broadcast({"type": "twin_update", "data": {"segment_id": insp["segment_id"], "reason": "inspection"}})
    return {"model": result["model"], "image_width": result["image_width"], "image_height": result["image_height"],
            "detections": created, "count": len(created)}

# --- Defects ---
@app.get("/api/segments/{segment_id}/defects")
def list_defects(segment_id: int, status: Optional[str] = None):
    conn = get_db()
    q = "SELECT * FROM defects WHERE segment_id=?"
    params = [segment_id]
    if status:
        q += " AND status=?"; params.append(status)
    q += " ORDER BY datetime(created_at) DESC"
    rows = [row_to_dict(r) for r in conn.execute(q, params).fetchall()]
    labels = {"D00":"Fissure longitudinale","D10":"Fissure transversale","D20":"Fissuration en faïençage","D40":"Nid-de-poule (pothole)"}
    for r in rows:
        r["bbox"] = json.loads(r["bbox"]) if isinstance(r["bbox"], str) else r["bbox"]
        r["class_label"] = labels.get(r["class_name"], r["class_name"])
    conn.close()
    return rows

@app.patch("/api/defects/{defect_id}")
async def update_defect(defect_id: int, payload: dict, request: Request):
    require_role(request, ["admin", "operator", "manager"])
    conn = get_db()
    row = conn.execute("SELECT * FROM defects WHERE id=?", (defect_id,)).fetchone()
    if not row:
        conn.close(); raise HTTPException(404, "Défaut introuvable")
    status = payload.get("status", row["status"])
    if status not in ("pending","confirmed","rejected","repaired"):
        conn.close(); raise HTTPException(400, "Statut invalide")
    notes = payload.get("notes", row["notes"])
    severity = payload.get("severity", row["severity"])
    if severity not in ("low","medium","high"):
        conn.close(); raise HTTPException(400, "Sévérité invalide")
    before = te.compute_state(conn, row["segment_id"], include_series=False)["indicators"]["pci"]
    conn.execute("UPDATE defects SET status=?, notes=?, severity=? WHERE id=?", (status, notes, severity, defect_id))
    if status == "confirmed" and row["status"] != "confirmed":
        conn.execute("UPDATE defects SET validated_at=? WHERE id=?", (now_iso(), defect_id))
    if status == "repaired" and row["status"] != "repaired":
        conn.execute("UPDATE defects SET repaired_at=? WHERE id=?", (now_iso(), defect_id))
    conn.commit()
    after = te.compute_state(conn, row["segment_id"], include_series=False)["indicators"]["pci"]
    labels_st = {"confirmed": "confirmé", "rejected": "rejeté", "pending": "remis en attente", "repaired": "réparé"}
    evt = None
    if status != row["status"] or severity != row["severity"]:
        evt = te.add_event(conn, row["segment_id"], "defect_" + status, "info" if status != "confirmed" else "medium",
                           f"Défaut #{defect_id} {labels_st.get(status, status)}",
                           f"{te.CLASS_LABELS.get(row['class_name'], row['class_name'])} ({severity}) — PCI {before} → {after}.",
                           {"defect_id": defect_id, "pci_before": before, "pci_after": after, "by": current_user(request)["name"]})
        conn.commit()
    updated = row_to_dict(conn.execute("SELECT * FROM defects WHERE id=?", (defect_id,)).fetchone())
    updated["bbox"] = json.loads(updated["bbox"]) if isinstance(updated["bbox"], str) else updated["bbox"]
    conn.close()
    log_action(current_user(request)["name"], "update_defect", f"defect:{defect_id}", f"status={status}")
    await emit_event(evt)
    await ws_manager.broadcast({"type": "twin_update", "data": {"segment_id": updated["segment_id"], "reason": "defect", "defect_id": defect_id}})
    await broadcast_twin_state()
    return updated

# --- Sensors / Measurements / IoT ---
@app.get("/api/segments/{segment_id}/sensors")
def list_sensors(segment_id: int):
    conn = get_db()
    rows = [row_to_dict(r) for r in conn.execute("SELECT * FROM sensors WHERE segment_id=?", (segment_id,)).fetchall()]
    conn.close()
    return rows

@app.get("/api/sensors/{sensor_id}/measurements")
def list_measurements(sensor_id: int, limit: int = 50):
    conn = get_db()
    rows = [row_to_dict(r) for r in conn.execute(
        "SELECT * FROM measurements WHERE sensor_id=? ORDER BY datetime(timestamp) DESC LIMIT ?", (sensor_id, limit)).fetchall()]
    conn.close()
    rows.reverse()
    return rows

@app.get("/api/segments/{segment_id}/measurements")
def segment_measurements(segment_id: int, limit: int = 60):
    conn = get_db()
    rows = [row_to_dict(r) for r in conn.execute(
        "SELECT m.*, s.sensor_uid FROM measurements m JOIN sensors s ON s.id=m.sensor_id WHERE m.segment_id=? ORDER BY datetime(m.timestamp) DESC LIMIT ?",
        (segment_id, limit)).fetchall()]
    conn.close()
    rows.reverse()
    return rows

@app.get("/api/iot/latest")
def iot_latest():
    conn = get_db()
    sensors = [row_to_dict(r) for r in conn.execute("SELECT * FROM sensors").fetchall()]
    out = []
    for s in sensors:
        m = conn.execute("SELECT * FROM measurements WHERE sensor_id=? ORDER BY datetime(timestamp) DESC LIMIT 1", (s["id"],)).fetchone()
        item = {"sensor": s, "latest": row_to_dict(m) if m else None}
        out.append(item)
    conn.close()
    return {"running": SIM_STATE["running"], "items": out}

@app.post("/api/iot/toggle")
async def iot_toggle(payload: dict, request: Request):
    require_role(request, ["admin","operator","manager"])
    SIM_STATE["running"] = bool(payload.get("running", True))
    return {"running": SIM_STATE["running"]}

# --- Dashboard / Twin / History ---
def compute_health(conn, segment_id):
    """Indicateur d'état — délégué au moteur du jumeau (une seule source de vérité)."""
    st = te.compute_state(conn, segment_id, include_series=False)
    i = st["indicators"]
    by_class = {}
    for b in st["deduct_breakdown"]:
        by_class[b["class_name"]] = by_class.get(b["class_name"], 0) + 1
    lvl = {"critique": "critique", "haute": "dégradé", "moyenne": "moyen", "basse": "bon"}[i["priority"]]
    return {
        "health_score": round(i["pci"]), "pci": i["pci"], "level": lvl, "priority": i["priority"],
        "condition": i["condition"], "risk": i["risk"], "rul_years": i["rul_years"], "confidence": i["confidence"],
        "confirmed_defects": i["confirmed_defects"], "pending_defects": i["pending_defects"],
        "by_class": by_class, "penalty": i["cdv"],
        "explanation": st["explanation"],
        "formula": "PCI = 100 − CDV (déductions par classe/sévérité, croissance avec l'âge et l'environnement). "
                   "Seuls les défauts confirmés comptent. Indicateur expérimental (non réglementaire) — voir /api/twin/model.",
    }

@app.get("/api/segments/{segment_id}/twin")
def get_twin(segment_id: int):
    conn = get_db()
    seg = conn.execute("SELECT * FROM segments WHERE id=?", (segment_id,)).fetchone()
    if not seg:
        conn.close(); raise HTTPException(404, "Segment introuvable")
    seg = row_to_dict(seg)
    road = row_to_dict(conn.execute("SELECT * FROM roads WHERE id=?", (seg["road_id"],)).fetchone())
    defects = [row_to_dict(r) for r in conn.execute(
        "SELECT * FROM defects WHERE segment_id=? AND status!='rejected' ORDER BY datetime(created_at) DESC", (segment_id,)).fetchall()]
    labels = {"D00":"Fissure longitudinale","D10":"Fissure transversale","D20":"Fissuration en faïençage","D40":"Nid-de-poule (pothole)"}
    for d in defects:
        d["bbox"] = json.loads(d["bbox"]) if isinstance(d["bbox"], str) else d["bbox"]
        d["class_label"] = labels.get(d["class_name"], d["class_name"])
    sensors = [row_to_dict(r) for r in conn.execute("SELECT * FROM sensors WHERE segment_id=?", (segment_id,)).fetchall()]
    for s in sensors:
        m = conn.execute("SELECT * FROM measurements WHERE sensor_id=? ORDER BY datetime(timestamp) DESC LIMIT 1", (s["id"],)).fetchone()
        s["latest"] = row_to_dict(m) if m else None
    health = compute_health(conn, segment_id)
    inspections = conn.execute("SELECT COUNT(*) c FROM inspections WHERE segment_id=?", (segment_id,)).fetchone()["c"]
    conn.close()
    return {"segment": seg, "road": road, "defects": defects, "sensors": sensors, "health": health, "inspections_count": inspections,
            "twin_state_url": f"/api/twin/segments/{segment_id}/state"}

@app.get("/api/segments/{segment_id}/history")
def get_history(segment_id: int):
    conn = get_db()
    if not conn.execute("SELECT id FROM segments WHERE id=?", (segment_id,)).fetchone():
        conn.close(); raise HTTPException(404, "Segment introuvable")
    events = []
    for r in conn.execute("SELECT * FROM inspections WHERE segment_id=? ORDER BY datetime(created_at) DESC", (segment_id,)).fetchall():
        d = row_to_dict(r); d["event_type"] = "inspection"; events.append(d)
    for r in conn.execute("SELECT * FROM defects WHERE segment_id=? ORDER BY datetime(created_at) DESC LIMIT 100", (segment_id,)).fetchall():
        d = row_to_dict(r); d["event_type"] = "defect"; d["bbox"] = json.loads(d["bbox"]) if isinstance(d.get("bbox"), str) else d.get("bbox"); events.append(d)
    for r in conn.execute("SELECT * FROM maintenance_actions WHERE segment_id=? ORDER BY datetime(created_at) DESC", (segment_id,)).fetchall():
        d = row_to_dict(r); d["event_type"] = "maintenance"; events.append(d)
    for r in conn.execute("SELECT * FROM simulations WHERE segment_id=? ORDER BY datetime(created_at) DESC", (segment_id,)).fetchall():
        d = row_to_dict(r); d["event_type"] = "simulation"; events.append(d)
    conn.close()
    for e in events:
        e["ts"] = e.get("created_at") or e.get("timestamp")
    events.sort(key=lambda x: x.get("ts") or "", reverse=True)
    return events[:200]

@app.get("/api/dashboard/summary")
def dashboard_summary():
    conn = get_db()
    roads = conn.execute("SELECT COUNT(*) c FROM roads").fetchone()["c"]
    segments = conn.execute("SELECT COUNT(*) c FROM segments").fetchone()["c"]
    inspections = conn.execute("SELECT COUNT(*) c FROM inspections").fetchone()["c"]
    defects_total = conn.execute("SELECT COUNT(*) c FROM defects WHERE status!='rejected'").fetchone()["c"]
    defects_confirmed = conn.execute("SELECT COUNT(*) c FROM defects WHERE status='confirmed'").fetchone()["c"]
    defects_pending = conn.execute("SELECT COUNT(*) c FROM defects WHERE status='pending'").fetchone()["c"]
    sensors_count = conn.execute("SELECT COUNT(*) c FROM sensors").fetchone()["c"]
    seg_rows = [row_to_dict(r) for r in conn.execute("SELECT * FROM segments").fetchall()]
    segment_summaries = []
    alerts = []
    for s in seg_rows:
        h = compute_health(conn, s["id"])
        ssum = {"segment_id": s["id"], "name": s["name"], "road_id": s["road_id"], **h}
        segment_summaries.append(ssum)
        if h["priority"] in ("haute","critique"):
            alerts.append({"level": "high" if h["priority"]=="critique" else "medium",
                           "segment_id": s["id"], "segment_name": s["name"],
                           "message": f"Priorité {h['priority']} — score {h['health_score']}/100. {h['explanation'][0] if h['explanation'] else ''}"})
        if h["pending_defects"] > 0:
            alerts.append({"level": "info", "segment_id": s["id"], "segment_name": s["name"],
                           "message": f"{h['pending_defects']} détection(s) en attente de validation."})
    recent = [row_to_dict(r) for r in conn.execute(
        "SELECT d.*, s.name as segment_name FROM defects d JOIN segments s ON s.id=d.segment_id ORDER BY datetime(d.created_at) DESC LIMIT 8").fetchall()]
    labels = {"D00":"Fissure longitudinale","D10":"Fissure transversale","D20":"Fissuration en faïençage","D40":"Nid-de-poule (pothole)"}
    for r in recent:
        r["bbox"] = json.loads(r["bbox"]) if isinstance(r["bbox"], str) else r["bbox"]
        r["class_label"] = labels.get(r["class_name"], r["class_name"])
    conn.close()
    return {
        "counts": {"roads": roads, "segments": segments, "inspections": inspections,
                   "defects_total": defects_total, "defects_confirmed": defects_confirmed,
                   "defects_pending": defects_pending, "sensors": sensors_count},
        "segments": segment_summaries,
        "alerts": alerts,
        "recent_defects": recent,
        "iot_running": SIM_STATE["running"],
        "generated_at": now_iso()
    }

# --- Simulation ---
@app.post("/api/simulations")
async def create_simulation(payload: dict, request: Request):
    require_role(request, ["admin","operator","manager"])
    segment_id = payload.get("segment_id")
    action_type = payload.get("action_type", "Réparation")
    target_defect_id = payload.get("defect_id")
    conn = get_db()
    seg = conn.execute("SELECT * FROM segments WHERE id=?", (segment_id,)).fetchone()
    if not seg:
        conn.close(); raise HTTPException(404, "Segment introuvable")
    before = compute_health(conn, segment_id)
    defects = [row_to_dict(r) for r in conn.execute(
        "SELECT * FROM defects WHERE segment_id=? AND status='confirmed'", (segment_id,)).fetchall()]
    targeted = []
    if target_defect_id:
        targeted = [d for d in defects if d["id"] == target_defect_id]
    elif action_type.lower().startswith("inspection"):
        targeted = []
    else:
        targeted = defects
    remaining = [d for d in defects if d["id"] not in {t["id"] for t in targeted}]
    st = te.compute_state(conn, segment_id, include_series=False)
    eff = {d["id"]: d["deduct"]["effective"] for d in st["defects"] if d.get("deduct")}
    agg = te.aggregate_pci([eff.get(d["id"], 10) for d in remaining], te.load_config())
    penalty = agg["cdv"]
    note = ""
    if action_type.lower().startswith("inspection"):
        penalty = before["penalty"]
        note = "Inspection complémentaire : ne change pas le PCI mais augmente la confiance du jumeau (données plus récentes)."
    after_score = round(max(0, min(100, 100 - penalty)))
    after = {
        "health_score": after_score,
        "level": "bon" if after_score>=75 else ("moyen" if after_score>=50 else ("dégradé" if after_score>=25 else "critique")),
        "priority": "basse" if after_score>=75 else ("moyenne" if after_score>=50 else ("haute" if after_score>=25 else "critique")),
        "confirmed_defects_remaining": len(remaining),
        "repaired_count": len(targeted),
    }
    cost_map = {"D40": 1200, "D00": 400, "D10": 350, "D20": 800}
    cost = sum(cost_map.get(d["class_name"], 500) for d in targeted)
    if action_type.lower().startswith("inspection"):
        cost = 150
    hypothesis = "Coûts estimatifs de démonstration (hypothèses): nid-de-poule=1200, fissure long.=400, fissure transv.=350, faïençage=800, inspection=150."
    result = {
        "before": before, "after": after, "action_type": action_type,
        "targeted_defects": [{"id":d["id"],"class_name":d["class_name"],"severity":d["severity"]} for d in targeted],
        "estimated_cost": cost, "cost_hypothesis": hypothesis, "note": note,
        "disclaimer": "Simulation déterministe à but démonstratif. Ne supprime aucune observation réelle. Ne constitue pas un diagnostic réglementaire."
    }
    cur = conn.execute("""INSERT INTO simulations (segment_id,scenario,params,result,created_at)
                          VALUES (?,?,?,?,?)""",
                       (segment_id, action_type, json.dumps({"action_type": action_type, "defect_id": target_defect_id}), json.dumps(result), now_iso()))
    conn.commit()
    sim_id = cur.lastrowid
    conn.execute("""INSERT INTO maintenance_actions (segment_id,defect_id,action_type,status,cost_estimate,scheduled_at,created_at,notes)
                    VALUES (?,?,?,?,?,?,?,?)""",
                 (segment_id, target_defect_id, f"[Simulation] {action_type}", "simulated", cost, None, now_iso(),
                  "Action créée par simulation (état simulé, n'affecte pas l'historique réel)."))
    conn.commit()
    row = row_to_dict(conn.execute("SELECT * FROM simulations WHERE id=?", (sim_id,)).fetchone())
    conn.close()
    log_action(current_user(request)["name"], "simulation", f"segment:{segment_id}", action_type)
    row["params"] = json.loads(row["params"])
    row["result"] = json.loads(row["result"])
    return row

@app.get("/api/simulations")
def list_simulations(segment_id: Optional[int] = None):
    conn = get_db()
    if segment_id:
        rows = conn.execute("SELECT * FROM simulations WHERE segment_id=? ORDER BY datetime(created_at) DESC", (segment_id,)).fetchall()
    else:
        rows = conn.execute("SELECT * FROM simulations ORDER BY datetime(created_at) DESC LIMIT 50").fetchall()
    out = []
    for r in rows:
        d = row_to_dict(r)
        d["params"] = json.loads(d["params"]) if d.get("params") else None
        d["result"] = json.loads(d["result"]) if d.get("result") else None
        out.append(d)
    conn.close()
    return out

@app.get("/api/segments/{segment_id}/maintenance")
def list_maintenance(segment_id: int):
    conn = get_db()
    rows = [row_to_dict(r) for r in conn.execute(
        "SELECT * FROM maintenance_actions WHERE segment_id=? ORDER BY datetime(created_at) DESC", (segment_id,)).fetchall()]
    conn.close()
    return rows

# --- Digital Twin engine API ---
def _parse_at(at: Optional[str]):
    if not at:
        return None
    d = te.parse_ts(at)
    if not d:
        raise HTTPException(400, "Paramètre 'at' invalide (ISO 8601 attendu)")
    return d

@app.get("/api/twin/network")
def twin_network(at: Optional[str] = None):
    conn = get_db()
    try:
        return te.network_state(conn, _parse_at(at))
    finally:
        conn.close()

@app.get("/api/twin/segments/{segment_id}/state")
def twin_segment_state(segment_id: int, at: Optional[str] = None):
    conn = get_db()
    try:
        st = te.compute_state(conn, segment_id, _parse_at(at))
        if not st:
            raise HTTPException(404, "Segment introuvable")
        return st
    finally:
        conn.close()

@app.get("/api/twin/segments/{segment_id}/forecast")
def twin_forecast(segment_id: int, horizon: int = 10):
    horizon = max(2, min(30, horizon))
    conn = get_db()
    try:
        fc = te.forecast(conn, segment_id, horizon)
        if not fc:
            raise HTTPException(404, "Segment introuvable")
        return fc
    finally:
        conn.close()

@app.get("/api/twin/segments/{segment_id}/snapshots")
def twin_snapshots(segment_id: int, limit: int = 400):
    conn = get_db()
    rows = [row_to_dict(r) for r in conn.execute(
        "SELECT * FROM (SELECT * FROM twin_snapshots WHERE segment_id=? ORDER BY ts DESC LIMIT ?) ORDER BY ts",
        (segment_id, limit)).fetchall()]
    conn.close()
    return rows

@app.get("/api/twin/timeline")
def twin_timeline():
    """Bornes temporelles disponibles pour la relecture (time-travel)."""
    conn = get_db()
    r = conn.execute("""SELECT MIN(t) a FROM (SELECT MIN(created_at) t FROM inspections UNION ALL
                        SELECT MIN(created_at) FROM defects UNION ALL SELECT MIN(timestamp) FROM measurements)""").fetchone()
    marks = []
    for row in conn.execute("SELECT id, segment_id, created_at, operator FROM inspections ORDER BY created_at").fetchall():
        marks.append({"ts": row["created_at"], "kind": "inspection", "segment_id": row["segment_id"], "label": f"Inspection #{row['id']}"})
    for row in conn.execute("SELECT id, segment_id, validated_at, repaired_at FROM defects WHERE validated_at IS NOT NULL OR repaired_at IS NOT NULL").fetchall():
        if row["repaired_at"]:
            marks.append({"ts": row["repaired_at"], "kind": "repair", "segment_id": row["segment_id"], "label": f"Défaut #{row['id']} réparé"})
    conn.close()
    return {"start": r["a"], "end": now_iso(), "marks": marks}

@app.get("/api/twin/events")
def twin_events(segment_id: Optional[int] = None, limit: int = 50):
    conn = get_db()
    try:
        return te.list_events(conn, segment_id, max(1, min(200, limit)))
    finally:
        conn.close()

@app.get("/api/weather")
def weather_now():
    """Météo réelle de Tunis (Open-Meteo) utilisée par le jumeau."""
    return wx.summary()

@app.get("/api/twin/osm")
def twin_osm():
    """Données géographiques réelles (OpenStreetMap) : bâtiments, rues, repères, carrefours."""
    from . import osm_import
    o = osm_import.load()
    if not o:
        raise HTTPException(404, "Données OpenStreetMap non importées")
    return o

@app.get("/api/twin/model")
def twin_model():
    return te.model_card()

@app.put("/api/twin/model")
async def twin_model_update(payload: dict, request: Request):
    u = require_role(request, ["admin", "manager"])
    cfg = te.save_config(payload or {})
    log_action(u["name"], "twin_model_update", "twin:model", json.dumps(payload)[:500])
    conn = get_db()
    evt = te.add_event(conn, None, "model", "info", "Paramètres du modèle mis à jour", f"Par {u['name']}.", {"patch": payload})
    conn.commit(); conn.close()
    await emit_event(evt)
    await broadcast_twin_state()
    return te.model_card()

@app.post("/api/maintenance")
async def plan_maintenance(payload: dict, request: Request):
    u = require_role(request, ["admin", "operator", "manager"])
    segment_id = payload.get("segment_id")
    defect_id = payload.get("defect_id")
    conn = get_db()
    if not conn.execute("SELECT id FROM segments WHERE id=?", (segment_id,)).fetchone():
        conn.close(); raise HTTPException(404, "Segment introuvable")
    if defect_id:
        d = conn.execute("SELECT * FROM defects WHERE id=? AND segment_id=?", (defect_id, segment_id)).fetchone()
        if not d:
            conn.close(); raise HTTPException(404, "Défaut introuvable sur ce segment")
    sched = payload.get("scheduled_at") or (datetime.utcnow() + timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ")
    cur = conn.execute("""INSERT INTO maintenance_actions (segment_id,defect_id,action_type,status,cost_estimate,scheduled_at,created_at,notes)
                          VALUES (?,?,?,?,?,?,?,?)""",
                       (segment_id, defect_id, payload.get("action_type") or "Réparation", "planned",
                        payload.get("cost_estimate"), sched, now_iso(), payload.get("notes") or f"Planifiée par {u['name']}"))
    mid = cur.lastrowid
    evt = te.add_event(conn, segment_id, "maintenance_planned", "info", "Intervention planifiée",
                       f"{payload.get('action_type') or 'Réparation'}" + (f" — défaut #{defect_id}" if defect_id else ""), {"maintenance_id": mid})
    conn.commit()
    row = row_to_dict(conn.execute("SELECT * FROM maintenance_actions WHERE id=?", (mid,)).fetchone())
    conn.close()
    log_action(u["name"], "plan_maintenance", f"maintenance:{mid}", f"segment:{segment_id}")
    await emit_event(evt)
    await ws_manager.broadcast({"type": "twin_update", "data": {"segment_id": segment_id, "reason": "maintenance"}})
    return row

@app.post("/api/maintenance/{maintenance_id}/complete")
async def complete_maintenance(maintenance_id: int, request: Request):
    """Retour terrain : l'intervention réelle est réalisée -> le jumeau met à jour son état."""
    u = require_role(request, ["admin", "operator", "manager"])
    conn = get_db()
    m = conn.execute("SELECT * FROM maintenance_actions WHERE id=?", (maintenance_id,)).fetchone()
    if not m:
        conn.close(); raise HTTPException(404, "Intervention introuvable")
    if m["status"] == "simulated":
        conn.close(); raise HTTPException(400, "Une action simulée ne peut pas être clôturée comme réelle")
    if m["status"] == "completed":
        conn.close(); raise HTTPException(400, "Intervention déjà clôturée")
    seg_id = m["segment_id"]
    before = te.compute_state(conn, seg_id, include_series=False)["indicators"]["pci"]
    ts = now_iso()
    conn.execute("UPDATE maintenance_actions SET status='completed', completed_at=? WHERE id=?", (ts, maintenance_id))
    if m["defect_id"]:
        repaired = [m["defect_id"]]
    elif "complète" in (m["action_type"] or "").lower() or "segment" in (m["action_type"] or "").lower():
        repaired = [r["id"] for r in conn.execute("SELECT id FROM defects WHERE segment_id=? AND status='confirmed'", (seg_id,)).fetchall()]
    else:
        repaired = []
    for did in repaired:
        conn.execute("UPDATE defects SET status='repaired', repaired_at=? WHERE id=? AND status IN ('confirmed','pending')", (ts, did))
    conn.commit()
    st = te.compute_state(conn, seg_id, include_series=False)
    after = st["indicators"]["pci"]
    te.record_snapshot(conn, st, "live")
    evt = te.add_event(conn, seg_id, "maintenance_completed", "good", "Intervention réalisée",
                       f"{m['action_type']} — {len(repaired)} défaut(s) réparé(s). PCI {before} → {after}.",
                       {"maintenance_id": maintenance_id, "repaired": repaired, "pci_before": before, "pci_after": after})
    conn.commit(); conn.close()
    log_action(u["name"], "complete_maintenance", f"maintenance:{maintenance_id}", f"repaired={repaired}")
    await emit_event(evt)
    await ws_manager.broadcast({"type": "twin_update", "data": {"segment_id": seg_id, "reason": "maintenance_completed"}})
    await broadcast_twin_state()
    return {"ok": True, "repaired": repaired, "pci_before": before, "pci_after": after}

@app.get("/api/audit")
def list_audit(limit: int = 100):
    conn = get_db()
    rows = [row_to_dict(r) for r in conn.execute("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?", (limit,)).fetchall()]
    conn.close()
    return rows

@app.get("/api/health")
def health():
    return {"status": "ok", "service": "SmartRoad Twin", "time": now_iso()}

@app.get("/health")
def health_alias():
    return {"status": "ok", "service": "SmartRoad Twin", "time": now_iso()}

@app.websocket("/ws/iot")
async def ws_iot(websocket: WebSocket):
    await ws_manager.connect(websocket)
    try:
        await websocket.send_json({"type": "hello", "data": {"message": "SmartRoad Twin IoT stream connected", "running": SIM_STATE["running"]}})
        while True:
            try:
                msg = await asyncio.wait_for(websocket.receive_text(), timeout=30)
                if msg == "ping":
                    await websocket.send_text("pong")
            except asyncio.TimeoutError:
                await websocket.send_text("ping")
    except WebSocketDisconnect:
        ws_manager.disconnect(websocket)
    except Exception:
        ws_manager.disconnect(websocket)

@app.get("/")
def root():
    return FileResponse(BASE_DIR / "static" / "index.html")

app.mount("/static", StaticFiles(directory=str(BASE_DIR / "static")), name="static")
app.mount("/uploads", StaticFiles(directory=str(UPLOAD_DIR)), name="uploads")
