import sqlite3
import json
import os
from datetime import datetime
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / "data" / "smartroad.db"

def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    return conn

def init_db():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = get_db()
    cur = conn.cursor()
    cur.executescript("""
    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        role TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS roads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT,
        zone TEXT
    );
    CREATE TABLE IF NOT EXISTS segments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        road_id INTEGER NOT NULL REFERENCES roads(id),
        name TEXT NOT NULL,
        lat_start REAL, lng_start REAL,
        lat_end REAL, lng_end REAL,
        length_m REAL,
        metadata TEXT DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS inspections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        segment_id INTEGER NOT NULL REFERENCES segments(id),
        operator TEXT,
        source TEXT DEFAULT 'upload',
        status TEXT DEFAULT 'completed',
        created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS media (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        inspection_id INTEGER NOT NULL REFERENCES inspections(id),
        kind TEXT DEFAULT 'image',
        filename TEXT NOT NULL,
        path TEXT NOT NULL,
        created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS defects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        inspection_id INTEGER NOT NULL REFERENCES inspections(id),
        segment_id INTEGER NOT NULL REFERENCES segments(id),
        media_id INTEGER REFERENCES media(id),
        class_name TEXT NOT NULL,
        confidence REAL NOT NULL,
        bbox TEXT NOT NULL, -- json [x,y,w,h] normalized 0-1
        lat REAL, lng REAL,
        severity TEXT DEFAULT 'medium',
        status TEXT DEFAULT 'pending', -- pending/confirmed/rejected
        source TEXT DEFAULT 'ai', -- ai/manual
        created_at TEXT NOT NULL,
        notes TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS sensors (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sensor_uid TEXT UNIQUE NOT NULL,
        segment_id INTEGER NOT NULL REFERENCES segments(id),
        type TEXT NOT NULL,
        unit TEXT NOT NULL,
        status TEXT DEFAULT 'online'
    );
    CREATE TABLE IF NOT EXISTS measurements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sensor_id INTEGER NOT NULL REFERENCES sensors(id),
        segment_id INTEGER NOT NULL REFERENCES segments(id),
        timestamp TEXT NOT NULL,
        vibration REAL,
        temperature REAL,
        humidity REAL,
        traffic_level REAL,
        raw TEXT
    );
    CREATE TABLE IF NOT EXISTS maintenance_actions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        segment_id INTEGER NOT NULL REFERENCES segments(id),
        defect_id INTEGER REFERENCES defects(id),
        action_type TEXT NOT NULL,
        status TEXT DEFAULT 'planned',
        cost_estimate REAL,
        scheduled_at TEXT,
        created_at TEXT NOT NULL,
        notes TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS simulations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        segment_id INTEGER NOT NULL REFERENCES segments(id),
        scenario TEXT NOT NULL,
        params TEXT,
        result TEXT,
        created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_name TEXT,
        action TEXT NOT NULL,
        resource TEXT,
        details TEXT,
        created_at TEXT NOT NULL
    );
    """)
    conn.commit()
    conn.close()

def row_to_dict(row):
    if row is None:
        return None
    return {k: row[k] for k in row.keys()}

def now_iso():
    return datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ")

def log_action(user_name, action, resource="", details=""):
    conn = get_db()
    conn.execute(
        "INSERT INTO audit_log (user_name, action, resource, details, created_at) VALUES (?,?,?,?,?)",
        (user_name, action, resource, details, now_iso())
    )
    conn.commit()
    conn.close()
