import json
from datetime import datetime, timedelta
from .database import get_db, now_iso

def seed_demo():
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT COUNT(*) as c FROM roads")
    if cur.fetchone()["c"] > 0:
        conn.close()
        return

    # Users (demo)
    users = [
        ("Admin Démo", "admin@smartroad.local", "admin123", "admin"),
        ("Opérateur Démo", "operator@smartroad.local", "operator123", "operator"),
        ("Gestionnaire Démo", "manager@smartroad.local", "manager123", "manager"),
    ]
    cur.executemany("INSERT INTO users (name,email,password,role) VALUES (?,?,?,?)", users)

    # Road & segments (demo coordinates - fictional segment for demonstration)
    cur.execute("INSERT INTO roads (name,description,zone) VALUES (?,?,?)",
                ("Route Départementale RD-12", "Segment de démonstration pour le jumeau numérique SmartRoad Twin.", "Zone de démonstration"))
    road_id = cur.lastrowid

    segments = [
        (road_id, "Segment A - Entrée Nord", 36.8065, 10.1815, 36.8095, 10.1865, 520, json.dumps({"lanes": 2, "surface": "asphalte"})),
        (road_id, "Segment B - Zone Centrale", 36.8095, 10.1865, 36.8120, 10.1915, 480, json.dumps({"lanes": 2, "surface": "asphalte"})),
        (road_id, "Segment C - Sortie Sud", 36.8120, 10.1915, 36.8145, 10.1970, 610, json.dumps({"lanes": 2, "surface": "asphalte"})),
    ]
    cur.executemany("""INSERT INTO segments (road_id,name,lat_start,lng_start,lat_end,lng_end,length_m,metadata)
                        VALUES (?,?,?,?,?,?,?,?)""", segments)

    # Sensors
    sensors = [
        ("SENSOR-A1", 1, "multi", "mixed", "online"),
        ("SENSOR-B1", 2, "multi", "mixed", "online"),
        ("SENSOR-C1", 3, "multi", "mixed", "online"),
    ]
    cur.executemany("INSERT INTO sensors (sensor_uid,segment_id,type,unit,status) VALUES (?,?,?,?,?)", sensors)

    # Demo inspection + defects for Segment A (clearly demo data)
    base = datetime.utcnow() - timedelta(days=2)
    cur.execute("INSERT INTO inspections (segment_id,operator,source,status,created_at) VALUES (?,?,?,?,?)",
                (1, "Opérateur Démo", "demo_seed", "completed", (base).strftime("%Y-%m-%dT%H:%M:%SZ")))
    insp_id = cur.lastrowid
    # no media file for seed, but we add defects as validated demo observations
    defects = [
        (insp_id, 1, None, "D40", 0.91, json.dumps([0.35,0.45,0.18,0.12]), 36.8078, 10.1838, "high", "confirmed", "demo_seed", (base).strftime("%Y-%m-%dT%H:%M:%SZ"), "Nid-de-poule observé (donnée de démonstration)"),
        (insp_id, 1, None, "D00", 0.84, json.dumps([0.10,0.20,0.08,0.40]), 36.8084, 10.1847, "medium", "confirmed", "demo_seed", (base).strftime("%Y-%m-%dT%H:%M:%SZ"), "Fissure longitudinale (donnée de démonstration)"),
    ]
    cur.executemany("""INSERT INTO defects (inspection_id,segment_id,media_id,class_name,confidence,bbox,lat,lng,severity,status,source,created_at,notes)
                        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""", defects)

    # Demo inspection for Segment B
    cur.execute("INSERT INTO inspections (segment_id,operator,source,status,created_at) VALUES (?,?,?,?,?)",
                (2, "Opérateur Démo", "demo_seed", "completed", (base + timedelta(hours=3)).strftime("%Y-%m-%dT%H:%M:%SZ")))
    insp2 = cur.lastrowid
    cur.execute("""INSERT INTO defects (inspection_id,segment_id,media_id,class_name,confidence,bbox,lat,lng,severity,status,source,created_at,notes)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (insp2, 2, None, "D20", 0.78, json.dumps([0.25,0.30,0.30,0.25]), 36.8106, 10.1886, "medium", "confirmed", "demo_seed",
                 (base + timedelta(hours=3)).strftime("%Y-%m-%dT%H:%M:%SZ"), "Fissuration en faïençage (donnée de démonstration)"))

    # Some initial measurements
    now = datetime.utcnow()
    for i in range(20):
        ts = (now - timedelta(minutes=(20-i)*2)).strftime("%Y-%m-%dT%H:%M:%SZ")
        for sid, seg in [(1,1),(2,2),(3,3)]:
            vib = 0.25 + (sid*0.07) + (i % 5) * 0.03
            temp = 28 + sid + (i % 4) * 0.5
            hum = 45 + sid*2 + (i % 3)
            traf = 0.3 + (i % 6) * 0.08 + sid*0.05
            raw = json.dumps({"vibration":vib,"temperature":temp,"humidity":hum,"trafficLevel":traf})
            cur.execute("""INSERT INTO measurements (sensor_id,segment_id,timestamp,vibration,temperature,humidity,traffic_level,raw)
                           VALUES (?,?,?,?,?,?,?,?)""", (sid, seg, ts, vib, temp, hum, traf, raw))

    # A sample maintenance action
    cur.execute("""INSERT INTO maintenance_actions (segment_id,defect_id,action_type,status,cost_estimate,scheduled_at,created_at,notes)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (1, 1, "Réparation nid-de-poule", "planned", 1200.0, (now + timedelta(days=5)).strftime("%Y-%m-%dT%H:%M:%SZ"),
                 now_iso(), "Intervention planifiée (démonstration)"))

    conn.commit()
    conn.close()
