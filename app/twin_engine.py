"""
SmartRoad Twin — moteur du jumeau numérique (Digital Twin Engine).

Responsabilités
---------------
1. Modèle d'état : reconstruit l'état d'un segment (géométrie locale, défauts
   positionnés par chaînage, capteurs, indicateurs) à partir des données sources.
2. Indicateurs explicables :
     - PCI (Pavement Condition Index, inspiré ASTM D6433, simplifié) ;
     - IRI estimé (uni de la chaussée) à partir des vibrations IoT ;
     - risque (probabilité de défaillance × conséquence trafic) ;
     - durée de vie résiduelle (RUL) ;
     - confiance des données (fraîcheur capteurs, ancienneté inspection, détections non validées).
3. Évolution temporelle : croissance des défauts + modèle de dégradation, projection
   Monte-Carlo (P10/P50/P90) et comparaison de stratégies de maintenance avec coût
   global actualisé (LCC = coûts gestionnaire + coûts usagers).
4. Synchronisation : détection d'anomalies IoT, journal d'événements du jumeau,
   instantanés d'état horodatés (historique d'état / « time-travel »).

Toutes les valeurs sont des indicateurs EXPÉRIMENTAUX à hypothèses documentées
(voir /api/twin/model). Aucun résultat n'est un diagnostic réglementaire.
"""
from __future__ import annotations

import json
import math
import random
import statistics
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

from .database import get_db, row_to_dict, now_iso
from . import weather as wxmod

MODEL_VERSION = "2.0.0"
CONFIG_PATH = Path(__file__).resolve().parent.parent / "data" / "twin_config.json"

CLASS_LABELS = {
    "D00": "Fissure longitudinale",
    "D10": "Fissure transversale",
    "D20": "Fissuration en faïençage",
    "D40": "Nid-de-poule",
}

# Classes d'état (échelle PCI ASTM D6433, libellés FR)
CONDITION_CLASSES = [
    (85, "Bon", "#3ecf8e"),
    (70, "Satisfaisant", "#8fd36b"),
    (55, "Passable", "#e9c547"),
    (40, "Médiocre", "#f29b45"),
    (25, "Très médiocre", "#ef6b4f"),
    (10, "Grave", "#d9434b"),
    (0, "Ruiné", "#9b2335"),
]

DEFAULT_CONFIG = {
    "version": MODEL_VERSION,
    # Valeurs de déduction (deduct values) par classe et sévérité — inspirées ASTM D6433
    "deduct_values": {
        "D00": {"low": 5, "medium": 10, "high": 18},
        "D10": {"low": 6, "medium": 12, "high": 20},
        "D20": {"low": 12, "medium": 24, "high": 38},
        "D40": {"low": 15, "medium": 28, "high": 45},
    },
    # Agrégation : CDV = max + facteur × somme(autres déductions)
    "secondary_deduct_factor": 0.45,
    # Croissance des défauts non traités (par mois, modulée par l'environnement)
    "growth_rate_per_month": 0.025,
    "growth_max_factor": 1.9,
    # IRI estimé (m/km) = base + coef × vibration RMS moyenne (g)
    "iri": {"base": 1.1, "per_vibration": 4.2},
    "thresholds": {
        "pci_intervention": 55,
        "pci_critical": 40,
        "iri_poor": 4.0,
        "vibration_alert": 0.8,
        "z_anomaly": 3.0,
        "inspection_max_age_days": 90,
    },
    "sensor_freshness_s": {"live": 20, "stale": 90},
    # Dégradation : dPCI/dt = base × facteur_env × (1 + accélération × (100-PCI)/100)
    "deterioration": {
        "base_rate": 2.6,
        "traffic_coef": 0.6,
        "moisture_coef": 0.35,
        "acceleration": 0.9,
        "sigma": 0.18,
        # météo réelle (Open-Meteo) : pluie cumulée sur 30 j et jours de forte chaleur (≥ 32 °C)
        "rain_coef": 0.4,
        "rain_ref_mm": 100,
        "heat_coef": 0.25,
        "heat_ref_days": 15,
    },
    "economics": {
        "currency": "TND",
        "discount_rate": 0.04,
        "unit_costs": {
            "pothole_patch_m2": 85,
            "crack_seal_m": 6,
            "surface_treatment_m2": 18,
            "overlay_m2": 42,
            "inspection": 150,
            "mobilization": 1800,
        },
        # Surcoût d'exploitation véhicule par véh.km et par unité d'IRI au-delà de 2 m/km
        "voc_per_vehkm_per_iri": 0.004,
    },
    "monte_carlo_runs": 200,
}


# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
def _deep_merge(base: dict, over: dict) -> dict:
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(base.get(k), dict):
            _deep_merge(base[k], v)
        elif k in base:
            if isinstance(base[k], (int, float)) and not isinstance(base[k], bool):
                try:
                    base[k] = max(0.0, float(v))
                except (TypeError, ValueError):
                    pass
            elif isinstance(base[k], str) and isinstance(v, str):
                base[k] = v
    return base


def load_config() -> dict:
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    if CONFIG_PATH.exists():
        try:
            _deep_merge(cfg, json.loads(CONFIG_PATH.read_text(encoding="utf-8")))
        except Exception:
            pass
    cfg["version"] = MODEL_VERSION
    return cfg


def save_config(patch: dict) -> dict:
    cfg = load_config()
    _deep_merge(cfg, patch or {})
    cfg["monte_carlo_runs"] = int(max(20, min(1000, cfg["monte_carlo_runs"])))
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_PATH.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding="utf-8")
    return cfg


def model_card() -> dict:
    cfg = load_config()
    return {
        "version": MODEL_VERSION,
        "config": cfg,
        "formulas": {
            "pci": "PCI = 100 − CDV ; CDV = max(DVᵢ) + k × Σ(autres DVᵢ), DVᵢ = DV(classe, sévérité) × croissance(âge, environnement). "
                   "Seuls les défauts CONFIRMÉS par un opérateur sont comptés (pas les détections IA en attente).",
            "growth": "croissance = min(max, 1 + taux_mensuel × facteur_env × âge_mois)",
            "iri": "IRI estimé (m/km) = base + coef × vibration_RMS_moyenne(g) — calibration prototype, non mesurée au profilomètre.",
            "env_factor": "facteur_env = 1 + c_trafic × trafic + c_humidité × max(0, (humidité − 50)/50) + c_pluie × min(1, pluie_30j / 100 mm) + c_chaleur × min(1, jours≥32 °C / 15). Pluie et chaleur : météo RÉELLE de Tunis (Open-Meteo).",
            "deterioration": "dPCI/dt = taux_base × facteur_env × (1 + accélération × (100 − PCI)/100) ; incertitude log-normale σ (Monte-Carlo).",
            "risk": "Risque = 100 × P(défaillance) × conséquence ; P = sigmoïde((seuil_intervention − PCI)/8) ; conséquence = 0,5 + 0,5 × trafic.",
            "rul": "RUL = délai (années) avant que la médiane P50 du scénario « ne rien faire » passe sous le seuil critique.",
            "lcc": "Coût global actualisé = Σ coûts gestionnaire/(1+r)^t + Σ surcoûts usagers/(1+r)^t ; surcoût usager = TMJA × 365 × L(km) × c × max(0, IRI − 2).",
            "confidence": "Confiance = 100 − pénalités (capteurs non live, inspection ancienne, détections non validées).",
        },
        "assumptions": [
            "Les mesures IoT sont simulées (pas de capteur physique) ; température et humidité suivent la météo réelle de Tunis (Open-Meteo).",
            "Les dimensions des défauts sont estimées depuis la boîte englobante (emprise caméra supposée 7 m × 5 m).",
            "Le modèle de dégradation est déterministe + bruit ; une prédiction scientifique exige des données longitudinales réelles.",
            "Les coûts unitaires sont des hypothèses de démonstration (TND), à remplacer par un bordereau de prix réel.",
            "L'historique d'état antérieur à la mise en service du jumeau est RECONSTRUIT par le modèle (marqué « reconstruit »).",
        ],
        "condition_scale": [{"min": m, "label": l, "color": c} for m, l, c in CONDITION_CLASSES],
    }


# ---------------------------------------------------------------------------
# Utilitaires
# ---------------------------------------------------------------------------
def parse_ts(s) -> Optional[datetime]:
    if not s:
        return None
    if isinstance(s, datetime):
        return s
    try:
        d = datetime.fromisoformat(str(s).replace("Z", "+00:00"))
        if d.tzinfo is not None:
            d = d.astimezone(timezone.utc).replace(tzinfo=None)
        return d.replace(microsecond=0)
    except ValueError:
        return None


def iso(d: datetime) -> str:
    return d.strftime("%Y-%m-%dT%H:%M:%SZ")


def clamp(v, lo, hi):
    return max(lo, min(hi, v))


def condition_class(pci: float) -> dict:
    for m, label, color in CONDITION_CLASSES:
        if pci >= m:
            return {"label": label, "color": color, "min": m}
    return {"label": "Ruiné", "color": "#9b2335", "min": 0}


def seg_meta(seg: dict) -> dict:
    try:
        m = json.loads(seg.get("metadata") or "{}")
    except Exception:
        m = {}
    m.setdefault("lanes", 2)
    m.setdefault("lane_width_m", 3.5)
    m.setdefault("aadt", 8000)
    m.setdefault("median_m", 0.0)
    return m


# ---------------------------------------------------------------------------
# Géométrie : projection locale (ENU simplifiée, mètres)
# ---------------------------------------------------------------------------
M_PER_DEG_LAT = 110574.0


class Projector:
    def __init__(self, lat0: float, lng0: float):
        self.lat0, self.lng0 = lat0, lng0
        self.kx = 111320.0 * math.cos(math.radians(lat0))

    def to_local(self, lat, lng):
        """x = Est (m), z = Sud (m) — repère Three.js (y vers le haut)."""
        return ((lng - self.lng0) * self.kx, -(lat - self.lat0) * M_PER_DEG_LAT)

    def to_geo(self, x, z):
        return (self.lat0 - z / M_PER_DEG_LAT, self.lng0 + x / self.kx)


def network_projector(conn) -> Projector:
    r = conn.execute("SELECT lat_start, lng_start FROM segments WHERE lat_start IS NOT NULL ORDER BY id LIMIT 1").fetchone()
    if not r:
        return Projector(36.8, 10.18)
    return Projector(r["lat_start"], r["lng_start"])


def segment_geometry(seg: dict, proj: Projector) -> dict:
    meta = seg_meta(seg)
    ax, az = proj.to_local(seg["lat_start"], seg["lng_start"])
    bx, bz = proj.to_local(seg["lat_end"], seg["lng_end"])
    geo_len = math.hypot(bx - ax, bz - az) or 1.0
    median = float(meta.get("median_m") or 0)
    width = meta["lanes"] * meta["lane_width_m"] + median
    return {
        "start": [round(ax, 2), round(az, 2)],
        "end": [round(bx, 2), round(bz, 2)],
        "geo_length_m": round(geo_len, 1),
        "length_m": seg.get("length_m") or round(geo_len, 1),
        "heading_rad": math.atan2(bx - ax, -(bz - az)),
        "width_m": width,
        "lanes": meta["lanes"],
        "lane_width_m": meta["lane_width_m"],
        "median_m": median,
        "sidewalk_m": float(meta.get("sidewalk_m") or 3.2),
    }


def locate_defect(d: dict, seg: dict, geom: dict, proj: Projector) -> dict:
    """Chaînage (m depuis le début du segment) + décalage latéral (m, + = droite)."""
    ax, az = geom["start"]
    bx, bz = geom["end"]
    dx, dz = bx - ax, bz - az
    L2 = dx * dx + dz * dz or 1.0
    bbox = d.get("bbox") or []
    if d.get("lat") is not None and d.get("lng") is not None:
        px, pz = proj.to_local(d["lat"], d["lng"])
        t = clamp(((px - ax) * dx + (pz - az) * dz) / L2, 0.0, 1.0)
    else:
        t = 0.5
    if len(bbox) == 4:
        cx = bbox[0] + bbox[2] / 2
        med = geom.get("median_m") or 0
        if med > 0:  # double chaussée : le défaut est sur la chaussée côté gauche ou droit de l'image
            cw = (geom["width_m"] - med) / 2
            side = 1 if cx >= 0.5 else -1
            offset = side * (med / 2 + 0.4 + min(1.0, abs(cx - 0.5) * 2) * (cw - 0.8))
        else:
            offset = (cx - 0.5) * geom["width_m"] * 0.85
        w_m = max(0.15, bbox[2] * 7.0)
        l_m = max(0.15, bbox[3] * 5.0)
    else:
        offset, w_m, l_m = 0.0, 0.6, 0.6
    if d["class_name"] in ("D00",):  # fissure longitudinale : longueur dans l'axe
        l_m = max(l_m, 1.5)
    if d["class_name"] in ("D10",):
        w_m = max(w_m, 1.5)
    x = ax + dx * t
    z = az + dz * t
    # vecteur perpendiculaire (droite de la chaussée, sens de circulation)
    n = math.sqrt(L2)
    px_, pz_ = -dz / n, dx / n
    x += px_ * offset
    z += pz_ * offset
    return {
        "chainage_m": round(t * geom["length_m"], 1),
        "t": round(t, 4),
        "offset_m": round(offset, 2),
        "local": [round(x, 2), round(z, 2)],
        "est_width_m": round(w_m, 2),
        "est_length_m": round(l_m, 2),
        "est_area_m2": round(w_m * l_m, 2),
    }


# ---------------------------------------------------------------------------
# IoT
# ---------------------------------------------------------------------------
def iot_window(conn, segment_id: int, at: Optional[datetime] = None, n: int = 40) -> dict:
    q = "SELECT * FROM measurements WHERE segment_id=?"
    params: list = [segment_id]
    if at:
        q += " AND timestamp<=?"
        params.append(iso(at))
    q += " ORDER BY timestamp DESC, id DESC LIMIT ?"
    params.append(n)
    rows = [row_to_dict(r) for r in conn.execute(q, params).fetchall()]
    rows.reverse()
    if not rows:
        return {"count": 0}
    vib = [r["vibration"] or 0 for r in rows]
    temp = [r["temperature"] or 0 for r in rows]
    hum = [r["humidity"] or 0 for r in rows]
    traf = [r["traffic_level"] or 0 for r in rows]
    prev = vib[:-1] or vib
    mu = statistics.fmean(prev)
    sd = statistics.pstdev(prev) if len(prev) > 1 else 0.0
    z = (vib[-1] - mu) / sd if sd > 1e-6 else 0.0
    return {
        "count": len(rows),
        "last_ts": rows[-1]["timestamp"],
        "vibration_last": round(vib[-1], 3),
        "vibration_mean": round(statistics.fmean(vib), 3),
        "vibration_rms": round(math.sqrt(statistics.fmean([v * v for v in vib])), 3),
        "vibration_std": round(sd, 3),
        "vibration_z": round(z, 2),
        "temperature_mean": round(statistics.fmean(temp), 1),
        "temperature_last": round(temp[-1], 1),
        "humidity_mean": round(statistics.fmean(hum), 1),
        "traffic_mean": round(statistics.fmean(traf), 3),
        "traffic_last": round(traf[-1], 3),
        "series": {
            "t": [r["timestamp"] for r in rows],
            "vibration": [round(v, 3) for v in vib],
            "temperature": [round(v, 1) for v in temp],
            "humidity": [round(v, 1) for v in hum],
            "traffic": [round(v, 3) for v in traf],
        },
    }


def env_breakdown(iot: dict, cfg: dict, wx: Optional[dict] = None) -> dict:
    det = cfg["deterioration"]
    traffic = iot.get("traffic_mean", 0.5) if iot.get("count") else 0.5
    hum = iot.get("humidity_mean", 50) if iot.get("count") else 50
    parts = {"traffic": det["traffic_coef"] * traffic, "moisture": det["moisture_coef"] * max(0.0, (hum - 50) / 50),
             "rain": 0.0, "heat": 0.0}
    if wx and wx.get("available"):
        parts["rain"] = det.get("rain_coef", 0) * min(1.0, (wx.get("rain_30d_mm") or 0) / max(1, det.get("rain_ref_mm", 100)))
        parts["heat"] = det.get("heat_coef", 0) * min(1.0, (wx.get("hot_days_30d") or 0) / max(1, det.get("heat_ref_days", 15)))
    parts = {k: round(v, 3) for k, v in parts.items()}
    parts["total"] = round(1 + sum(parts.values()), 3)
    return parts


def env_factor(iot: dict, cfg: dict, wx: Optional[dict] = None) -> float:
    return env_breakdown(iot, cfg, wx)["total"]


def sensor_status(latest_ts: Optional[str], ref: datetime, cfg: dict, declared: str) -> dict:
    if declared and declared not in ("online",):
        return {"state": "offline", "age_s": None, "label": "Hors service"}
    t = parse_ts(latest_ts)
    if not t:
        return {"state": "offline", "age_s": None, "label": "Aucune donnée"}
    age = max(0, int((ref - t).total_seconds()))
    fr = cfg["sensor_freshness_s"]
    if age <= fr["live"]:
        return {"state": "live", "age_s": age, "label": "Temps réel"}
    if age <= fr["stale"]:
        return {"state": "stale", "age_s": age, "label": "Donnée ancienne"}
    return {"state": "offline", "age_s": age, "label": "Hors ligne"}


# ---------------------------------------------------------------------------
# Indicateurs
# ---------------------------------------------------------------------------
def defect_deduct(d: dict, cfg: dict, ref: datetime, envf: float) -> dict:
    dv = float(cfg["deduct_values"].get(d["class_name"], {}).get(d.get("severity") or "medium", 10))
    obs = parse_ts(d.get("created_at")) or ref
    age_m = max(0.0, (ref - obs).total_seconds() / (86400 * 30.44))
    growth = min(cfg["growth_max_factor"], 1 + cfg["growth_rate_per_month"] * envf * age_m)
    return {"dv": dv, "age_months": round(age_m, 1), "growth": round(growth, 3), "effective": round(dv * growth, 2)}


def aggregate_pci(deducts: list, cfg: dict) -> dict:
    vals = sorted(deducts, reverse=True)
    if not vals:
        return {"pci": 100.0, "cdv": 0.0}
    cdv = vals[0] + cfg["secondary_deduct_factor"] * sum(vals[1:])
    return {"pci": round(clamp(100 - cdv, 0, 100), 1), "cdv": round(cdv, 2)}


def pci_to_iri(pci: float) -> float:
    return 1.0 + (100 - pci) * 0.065


def deterioration_rate(pci: float, envf: float, cfg: dict) -> float:
    det = cfg["deterioration"]
    return det["base_rate"] * envf * (1 + det["acceleration"] * (100 - pci) / 100)


def risk_score(pci: float, traffic: float, cfg: dict) -> dict:
    thr = cfg["thresholds"]["pci_intervention"]
    pof = 1 / (1 + math.exp(-(thr - pci) / 8))
    consequence = 0.5 + 0.5 * clamp(traffic, 0, 1)
    score = round(100 * pof * consequence, 1)
    level = "critique" if score >= 60 else "élevé" if score >= 35 else "modéré" if score >= 15 else "faible"
    return {"score": score, "level": level, "pof": round(pof, 3), "consequence": round(consequence, 3)}


def _simple_rul(pci: float, envf: float, cfg: dict, horizon: float = 30) -> Optional[float]:
    crit = cfg["thresholds"]["pci_critical"]
    if pci < crit:
        return 0.0
    t, p, dt = 0.0, pci, 0.25
    while t < horizon:
        p -= deterioration_rate(p, envf, cfg) * dt
        t += dt
        if p < crit:
            return round(t, 2)
    return None


# ---------------------------------------------------------------------------
# État complet d'un segment
# ---------------------------------------------------------------------------
def _defects_at(conn, segment_id: int, at: Optional[datetime]):
    rows = [row_to_dict(r) for r in conn.execute(
        "SELECT * FROM defects WHERE segment_id=? ORDER BY created_at DESC", (segment_id,)).fetchall()]
    out = []
    for d in rows:
        d["bbox"] = json.loads(d["bbox"]) if isinstance(d.get("bbox"), str) else d.get("bbox")
        d["class_label"] = CLASS_LABELS.get(d["class_name"], d["class_name"])
        created = parse_ts(d.get("created_at"))
        if at and created and created > at:
            continue
        status = d["status"]
        if at:
            rep = parse_ts(d.get("repaired_at"))
            if status == "repaired" and rep and rep > at:
                status = "confirmed"
            val = parse_ts(d.get("validated_at"))
            if status == "confirmed" and val and val > at:
                status = "pending"
        d["status_at"] = status
        out.append(d)
    return out


def compute_state(conn, segment_id: int, at: Optional[datetime] = None, cfg: Optional[dict] = None,
                  include_series: bool = True) -> Optional[dict]:
    cfg = cfg or load_config()
    seg = conn.execute("SELECT * FROM segments WHERE id=?", (segment_id,)).fetchone()
    if not seg:
        return None
    seg = row_to_dict(seg)
    live = at is None
    ref = at or datetime.utcnow().replace(microsecond=0)
    meta = seg_meta(seg)
    proj = network_projector(conn)
    geom = segment_geometry(seg, proj)
    road = row_to_dict(conn.execute("SELECT * FROM roads WHERE id=?", (seg["road_id"],)).fetchone())

    iot = iot_window(conn, segment_id, None if live else ref)
    wx = wxmod.summary(None if live else ref)
    env_parts = env_breakdown(iot, cfg, wx)
    envf = env_parts["total"]

    # Défauts
    defects = _defects_at(conn, segment_id, None if live else ref)
    confirmed_deducts = []
    breakdown = []
    for d in defects:
        d["position"] = locate_defect(d, seg, geom, proj)
        st = d["status_at"]
        if st == "confirmed":
            dd = defect_deduct(d, cfg, ref, envf)
            d["deduct"] = dd
            confirmed_deducts.append(dd["effective"])
            breakdown.append({"id": d["id"], "class_name": d["class_name"], "severity": d["severity"], **dd})
        else:
            d["deduct"] = None
    agg = aggregate_pci(confirmed_deducts, cfg)
    pci = agg["pci"]
    cond = condition_class(pci)

    # Capteurs
    sensors = []
    for s in conn.execute("SELECT * FROM sensors WHERE segment_id=? ORDER BY id", (segment_id,)).fetchall():
        s = row_to_dict(s)
        q = "SELECT * FROM measurements WHERE sensor_id=?"
        p: list = [s["id"]]
        if not live:
            q += " AND timestamp<=?"
            p.append(iso(ref))
        m = conn.execute(q + " ORDER BY timestamp DESC, id DESC LIMIT 1", p).fetchone()
        s["latest"] = row_to_dict(m) if m else None
        s["health"] = sensor_status(s["latest"]["timestamp"] if s["latest"] else None, ref, cfg, s.get("status"))
        ratio = s.get("chainage_ratio")
        ratio = 0.5 if ratio is None else ratio
        ax, az = geom["start"]
        bx, bz = geom["end"]
        side = 1 if (s["id"] % 2) else -1
        n = math.hypot(bx - ax, bz - az) or 1
        off = side * (geom["width_m"] / 2 + 2.2)
        s["position"] = {
            "chainage_m": round(ratio * geom["length_m"], 1),
            "t": ratio,
            "side": side,
            "local": [round(ax + (bx - ax) * ratio + (-(bz - az) / n) * off, 2),
                      round(az + (bz - az) * ratio + ((bx - ax) / n) * off, 2)],
        }
        sensors.append(s)

    # IRI / risque / RUL
    iri = None
    if iot.get("count"):
        iri = round(cfg["iri"]["base"] + cfg["iri"]["per_vibration"] * iot["vibration_rms"], 2)
    traffic = iot.get("traffic_mean", 0.5) if iot.get("count") else 0.5
    risk = risk_score(pci, traffic, cfg)
    rul = _simple_rul(pci, envf, cfg)

    # Confiance des données
    conf = 100.0
    conf_reasons = []
    n_sensors = len(sensors)
    non_live = sum(1 for s in sensors if s["health"]["state"] != "live")
    if n_sensors == 0:
        conf -= 25
        conf_reasons.append("Aucun capteur sur le segment (−25)")
    elif non_live:
        pen = round(25 * non_live / n_sensors, 1)
        conf -= pen
        conf_reasons.append(f"{non_live}/{n_sensors} capteur(s) non temps réel (−{pen})")
    last_insp = conn.execute(
        "SELECT MAX(created_at) m FROM inspections WHERE segment_id=?" + ("" if live else " AND created_at<=?"),
        (segment_id,) if live else (segment_id, iso(ref))).fetchone()["m"]
    last_insp_dt = parse_ts(last_insp)
    insp_age_days = (ref - last_insp_dt).days if last_insp_dt else None
    max_age = cfg["thresholds"]["inspection_max_age_days"]
    if insp_age_days is None:
        conf -= 30
        conf_reasons.append("Aucune inspection (−30)")
    elif insp_age_days > max_age:
        pen = min(30, round((insp_age_days - max_age) / 10, 1) + 10)
        conf -= pen
        conf_reasons.append(f"Dernière inspection il y a {insp_age_days} j (> {max_age} j) (−{pen})")
    pending = [d for d in defects if d["status_at"] == "pending"]
    if pending:
        pen = min(20, 5 * len(pending))
        conf -= pen
        conf_reasons.append(f"{len(pending)} détection(s) IA non validée(s) (−{pen})")
    conf = round(clamp(conf, 0, 100), 1)

    # Priorité & explications
    thr = cfg["thresholds"]
    high_conf = [d for d in defects if d["status_at"] == "confirmed" and d["severity"] == "high"]
    if pci < thr["pci_critical"] or risk["level"] == "critique":
        priority = "critique"
    elif pci < thr["pci_intervention"] or high_conf:
        priority = "haute"
    elif pci < 70 or (iri and iri > thr["iri_poor"]):
        priority = "moyenne"
    else:
        priority = "basse"

    explanation = []
    if breakdown:
        top = max(breakdown, key=lambda b: b["effective"])
        explanation.append(
            f"{len(breakdown)} défaut(s) confirmé(s) ; déduction dominante : #{top['id']} {CLASS_LABELS.get(top['class_name'])} "
            f"({top['severity']}) = {top['effective']} pts (croissance ×{top['growth']} après {top['age_months']} mois).")
        explanation.append(f"CDV = {agg['cdv']} → PCI = {pci}/100 ({cond['label']}).")
    else:
        explanation.append("Aucun défaut confirmé : PCI = 100 (sur la base des observations disponibles).")
    if pending:
        explanation.append(f"{len(pending)} détection(s) IA en attente : exclues du PCI tant qu'elles ne sont pas validées.")
    if iri is not None:
        explanation.append(f"IRI estimé {iri} m/km à partir de la vibration RMS {iot['vibration_rms']} g (seuil « mauvais » {thr['iri_poor']}).")
    explanation.append(f"Facteur environnemental ×{round(envf, 2)} (trafic moyen {round(traffic * 100)} %, humidité {iot.get('humidity_mean', '—')} %).")
    if wx.get("available"):
        explanation.append(f"Météo réelle de Tunis (Open-Meteo) : {wx['rain_30d_mm']} mm de pluie sur 30 j (+{env_parts['rain']}), "
                           f"{wx['hot_days_30d']} jour(s) ≥ 32 °C (+{env_parts['heat']}).")

    # Recommandations (règles transparentes)
    recs = []
    for d in high_conf:
        if d["class_name"] == "D40":
            recs.append({"urgency": "immédiate", "action": f"Réparer le nid-de-poule #{d['id']} (PK {d['position']['chainage_m']} m) sous 7 jours",
                         "reason": "Nid-de-poule de sévérité haute confirmé — risque sécurité usagers."})
        else:
            recs.append({"urgency": "court terme", "action": f"Traiter le défaut #{d['id']} ({d['class_label']})",
                         "reason": "Défaut confirmé de sévérité haute."})
    if any(d["class_name"] in ("D00", "D10") and d["status_at"] == "confirmed" for d in defects):
        recs.append({"urgency": "préventif", "action": "Pontage / colmatage des fissures",
                     "reason": "Limiter l'infiltration d'eau et la croissance des fissures (entretien préventif)."})
    if any(d["class_name"] == "D20" and d["status_at"] == "confirmed" for d in defects):
        recs.append({"urgency": "moyen terme", "action": "Enduit superficiel / reprise localisée du faïençage",
                     "reason": "Le faïençage indique une fatigue de structure ; risque d'évolution en nid-de-poule."})
    if pci < thr["pci_critical"]:
        recs.append({"urgency": "programmation", "action": "Étude de réhabilitation (rechargement / renforcement)",
                     "reason": f"PCI {pci} sous le seuil critique {thr['pci_critical']}."})
    if pending:
        recs.append({"urgency": "données", "action": f"Valider les {len(pending)} détection(s) IA en attente",
                     "reason": "Les détections non validées ne sont pas prises en compte dans l'état du jumeau."})
    if insp_age_days is None or insp_age_days > max_age:
        recs.append({"urgency": "données", "action": "Programmer une inspection visuelle",
                     "reason": "Observation trop ancienne : la confiance du jumeau diminue."})
    if non_live:
        recs.append({"urgency": "données", "action": "Vérifier la connectivité des capteurs",
                     "reason": f"{non_live} capteur(s) sans donnée récente."})
    if iot.get("count") and abs(iot.get("vibration_z", 0)) >= thr["z_anomaly"]:
        recs.append({"urgency": "surveillance", "action": "Analyser l'anomalie vibratoire récente",
                     "reason": f"Écart de {iot['vibration_z']} σ par rapport à la ligne de base."})

    maint = [row_to_dict(r) for r in conn.execute(
        "SELECT * FROM maintenance_actions WHERE segment_id=? AND status!='simulated' ORDER BY created_at DESC LIMIT 20",
        (segment_id,)).fetchall()]

    if not include_series and "series" in iot:
        iot = {k: v for k, v in iot.items() if k != "series"}

    return {
        "segment": {**seg, "metadata": meta},
        "road": road,
        "mode": "live" if live else "replay",
        "as_of": iso(ref),
        "geometry": geom,
        "defects": defects,
        "sensors": sensors,
        "maintenance": maint,
        "iot": iot,
        "indicators": {
            "pci": pci,
            "cdv": agg["cdv"],
            "condition": cond,
            "iri": iri,
            "risk": risk,
            "rul_years": rul,
            "env_factor": round(envf, 3),
            "env_breakdown": env_parts,
            "deterioration_rate": round(deterioration_rate(pci, envf, cfg), 2),
            "confidence": conf,
            "confidence_reasons": conf_reasons or ["Toutes les sources sont à jour."],
            "priority": priority,
            "confirmed_defects": len(breakdown),
            "pending_defects": len(pending),
            "repaired_defects": sum(1 for d in defects if d["status_at"] == "repaired"),
            "last_inspection": last_insp,
            "inspection_age_days": insp_age_days,
            "sensors_live": n_sensors - non_live,
            "sensors_total": n_sensors,
        },
        "deduct_breakdown": breakdown,
        "explanation": explanation,
        "recommendations": recs,
        "weather": {k: wx.get(k) for k in ("available", "status", "rain_30d_mm", "rain_7d_mm", "hot_days_30d", "current", "source")},
        "lineage": {
            "defects": "Inspections (images) → IA OpenCV → validation humaine",
            "iot": "Simulateur IoT (données simulées) → WebSocket",
            "indicators": f"Moteur jumeau v{MODEL_VERSION} (indicateurs expérimentaux)",
        },
        "model_version": MODEL_VERSION,
    }


def compact_state(st: dict) -> dict:
    i = st["indicators"]
    return {
        "segment_id": st["segment"]["id"],
        "name": st["segment"]["name"],
        "pci": i["pci"],
        "condition": i["condition"],
        "iri": i["iri"],
        "risk": i["risk"],
        "rul_years": i["rul_years"],
        "confidence": i["confidence"],
        "priority": i["priority"],
        "confirmed_defects": i["confirmed_defects"],
        "pending_defects": i["pending_defects"],
        "sensors_live": i["sensors_live"],
        "sensors_total": i["sensors_total"],
        "vibration_last": st["iot"].get("vibration_last"),
        "traffic_last": st["iot"].get("traffic_last"),
        "temperature_last": st["iot"].get("temperature_last"),
        "last_ts": st["iot"].get("last_ts"),
        "sensors": [{"id": s["id"], "uid": s["sensor_uid"], "state": s["health"]["state"],
                     "vibration": (s["latest"] or {}).get("vibration"),
                     "traffic": (s["latest"] or {}).get("traffic_level")} for s in st["sensors"]],
    }


def network_state(conn, at: Optional[datetime] = None, cfg: Optional[dict] = None) -> dict:
    cfg = cfg or load_config()
    proj = network_projector(conn)
    roads = [row_to_dict(r) for r in conn.execute("SELECT * FROM roads ORDER BY id").fetchall()]
    segs = [row_to_dict(r) for r in conn.execute("SELECT * FROM segments ORDER BY id").fetchall()]
    out = []
    for s in segs:
        st = compute_state(conn, s["id"], at, cfg, include_series=False)
        c = compact_state(st)
        c["road_id"] = s["road_id"]
        c["geometry"] = st["geometry"]
        c["coords"] = [[s["lat_start"], s["lng_start"]], [s["lat_end"], s["lng_end"]]]
        c["length_m"] = st["geometry"]["length_m"]
        m = st["segment"]["metadata"]
        c["meta"] = {k: m.get(k) for k in ("speed_limit_kmh", "aadt", "surface", "road_type", "sidewalk_m", "median_m", "osm")}
        c["defects"] = [{"id": d["id"], "class_name": d["class_name"], "class_label": d["class_label"], "severity": d["severity"],
                         "status": d["status_at"], "confidence": d.get("confidence"), "created_at": d.get("created_at"),
                         "local": d["position"]["local"], "t": d["position"]["t"], "offset_m": d["position"]["offset_m"],
                         "chainage_m": d["position"]["chainage_m"], "deduct": (d.get("deduct") or {}).get("effective"),
                         "lat": d.get("lat"), "lng": d.get("lng")} for d in st["defects"]]
        c["sensors_geo"] = [{"id": s["id"], "uid": s["sensor_uid"], "local": s["position"]["local"], "state": s["health"]["state"]}
                            for s in st["sensors"]]
        out.append(c)
    total_len = sum(c["length_m"] or 0 for c in out) or 1
    wpci = sum((c["pci"]) * (c["length_m"] or 0) for c in out) / total_len
    return {
        "origin": {"lat": proj.lat0, "lng": proj.lng0},
        "roads": roads,
        "segments": out,
        "network": {
            "length_m": round(total_len, 1),
            "pci_weighted": round(wpci, 1),
            "condition": condition_class(wpci),
            "segments_below_intervention": sum(1 for c in out if c["pci"] < cfg["thresholds"]["pci_intervention"]),
            "sensors_live": sum(c["sensors_live"] for c in out),
            "sensors_total": sum(c["sensors_total"] for c in out),
        },
        "as_of": iso(at or datetime.utcnow()),
        "mode": "live" if at is None else "replay",
        "model_version": MODEL_VERSION,
    }


# ---------------------------------------------------------------------------
# Prévision & stratégies de maintenance (Monte-Carlo)
# ---------------------------------------------------------------------------
def forecast(conn, segment_id: int, horizon_years: int = 10, cfg: Optional[dict] = None) -> Optional[dict]:
    cfg = cfg or load_config()
    st = compute_state(conn, segment_id, None, cfg, include_series=False)
    if not st:
        return None
    ind = st["indicators"]
    meta = st["segment"]["metadata"]
    geom = st["geometry"]
    eco = cfg["economics"]
    uc = eco["unit_costs"]
    thr = cfg["thresholds"]
    envf = ind["env_factor"]
    pci0 = ind["pci"]
    length_m = geom["length_m"] or 500
    area = length_m * geom["width_m"]
    aadt = float(meta.get("aadt", 8000))
    r = eco["discount_rate"]
    dt = 0.25
    steps = int(horizon_years / dt)
    horizon_years = int(horizon_years)

    confirmed = [d for d in st["defects"] if d["status_at"] == "confirmed"]
    cracks = [d for d in confirmed if d["class_name"] in ("D00", "D10")]
    potholes = [d for d in confirmed if d["class_name"] == "D40"]
    alligator = [d for d in confirmed if d["class_name"] == "D20"]

    def pci_without(classes):
        rest = [d["deduct"]["effective"] for d in confirmed if d["class_name"] not in classes]
        return aggregate_pci(rest, cfg)["pci"]

    crack_len = sum(max(d["position"]["est_length_m"], d["position"]["est_width_m"]) for d in cracks)
    pothole_area = sum(max(1.0, d["position"]["est_area_m2"] * 1.5) for d in potholes)
    allig_area = sum(max(4.0, d["position"]["est_area_m2"] * 2) for d in alligator)

    scenarios = {
        "do_nothing": {
            "label": "Ne rien faire",
            "description": "Aucune intervention ; les défauts évoluent librement.",
            "color": "#ef6b4f",
        },
        "preventive": {
            "label": "Préventif",
            "description": "Pontage des fissures + traitement du faïençage maintenant, puis enduit superficiel tous les 5 ans.",
            "color": "#e9c547",
        },
        "corrective": {
            "label": "Correctif ciblé",
            "description": "Réparation immédiate de tous les défauts confirmés (nids-de-poule, fissures, faïençage).",
            "color": "#4fb3ff",
        },
        "condition_based": {
            "label": "Selon l'état (seuil)",
            "description": f"Rechargement (overlay) dès que le PCI passe sous {thr['pci_intervention']}.",
            "color": "#3ecf8e",
        },
        "rehabilitation": {
            "label": "Réhabilitation immédiate",
            "description": "Rechargement en enrobé sur toute la longueur du segment maintenant.",
            "color": "#b28dff",
        },
    }

    def run(key, rate_mult_fn, collect_actions):
        """Simule un scénario ; rate_mult_fn(step) -> multiplicateur aléatoire."""
        p = pci0
        slow_until = -1.0
        slow_factor = 1.0
        agency = []
        actions = []
        series = []
        user_cost = 0.0
        t = 0.0

        def act(t, label, cost, new_pci=None, slow=None):
            nonlocal p, slow_until, slow_factor
            if new_pci is not None:
                p = max(p, new_pci)
            if slow:
                slow_until, slow_factor = t + slow[0], slow[1]
            cost += uc.get("mobilization", 0)
            agency.append((t, cost))
            if collect_actions:
                actions.append({"t": round(t, 2), "action": label, "cost": round(cost)})

        # Actions à t=0
        if key == "preventive":
            cost = crack_len * uc["crack_seal_m"] + allig_area * uc["surface_treatment_m2"] + uc["inspection"]
            act(0, "Pontage fissures + traitement faïençage", cost, pci_without(("D00", "D10", "D20")), (4, 0.6))
        elif key == "corrective":
            cost = (pothole_area * uc["pothole_patch_m2"] + crack_len * uc["crack_seal_m"]
                    + allig_area * uc["surface_treatment_m2"] * 1.6 + uc["inspection"])
            act(0, "Réparation de tous les défauts confirmés", cost, 100.0 - 4, (2, 0.85))
        elif key == "rehabilitation":
            act(0, "Rechargement en enrobé (overlay)", area * uc["overlay_m2"], 97.0, (5, 0.7))

        if key == "condition_based" and p < thr["pci_intervention"]:
            act(0, "Rechargement déclenché par seuil", area * uc["overlay_m2"], 97.0, (5, 0.7))

        for k in range(steps):
            series.append(p)
            m = rate_mult_fn(k)
            rate = deterioration_rate(p, envf, cfg) * m
            if t < slow_until:
                rate *= slow_factor
            p = clamp(p - rate * dt, 0, 100)
            t = round(t + dt, 4)
            if key == "preventive" and abs(t % 5) < 1e-6 and t < horizon_years:
                act(t, "Enduit superficiel", area * uc["surface_treatment_m2"], min(100, p + 8), (3, 0.7))
            if key == "condition_based" and p < thr["pci_intervention"]:
                act(t, "Rechargement déclenché par seuil", area * uc["overlay_m2"], 97.0, (5, 0.7))
            iri = pci_to_iri(p)
            voc = aadt * 365 * (length_m / 1000) * eco["voc_per_vehkm_per_iri"] * max(0.0, iri - 2) * dt
            user_cost += voc / (1 + r) ** t
        series.append(p)
        npv_agency = sum(c / (1 + r) ** tt for tt, c in agency)
        return series, actions, npv_agency, user_cost

    rng = random.Random(1000 + segment_id)
    runs = int(cfg["monte_carlo_runs"])
    sigma = cfg["deterioration"]["sigma"]
    times = [round(i * dt, 2) for i in range(steps + 1)]
    out = {}
    for key, meta_s in scenarios.items():
        det_series, actions, npv_a, npv_u = run(key, lambda k: 1.0, True)
        mc = []
        mc_costs = []
        for _ in range(runs):
            base = rng.lognormvariate(0, sigma)
            s, _a, ca, cu = run(key, lambda k, b=base: b * rng.lognormvariate(0, sigma / 2), False)
            mc.append(s)
            mc_costs.append(ca + cu)
        p10, p50, p90 = [], [], []
        for i in range(steps + 1):
            col = sorted(s[i] for s in mc)
            p10.append(round(col[int(0.10 * (runs - 1))], 1))
            p50.append(round(col[int(0.50 * (runs - 1))], 1))
            p90.append(round(col[int(0.90 * (runs - 1))], 1))
        crit = thr["pci_critical"]
        rul = next((times[i] for i, v in enumerate(p50) if v < crit), None)
        prob_crit = round(100 * sum(1 for s in mc if min(s) < crit) / runs, 1)
        mc_costs.sort()
        out[key] = {
            **meta_s,
            "p10": p10, "p50": p50, "p90": p90,
            "deterministic": [round(v, 1) for v in det_series],
            "actions": actions,
            "npv_agency": round(npv_a),
            "npv_user": round(npv_u),
            "npv_total": round(npv_a + npv_u),
            "npv_total_p90": round(mc_costs[int(0.9 * (runs - 1))]),
            "mean_pci": round(statistics.fmean(p50), 1),
            "final_pci": p50[-1],
            "min_pci": min(p50),
            "years_to_critical": rul,
            "prob_below_critical_pct": prob_crit,
        }

    feasible = [k for k, v in out.items() if v["min_pci"] >= thr["pci_critical"]]
    pool = feasible or list(out.keys())
    best = min(pool, key=lambda k: out[k]["npv_total"])
    base_cost = out["do_nothing"]["npv_total"]
    for k, v in out.items():
        v["savings_vs_do_nothing"] = round(base_cost - v["npv_total"])

    return {
        "segment_id": segment_id,
        "segment_name": st["segment"]["name"],
        "horizon_years": horizon_years,
        "dt_years": dt,
        "t": times,
        "start_pci": pci0,
        "env_factor": envf,
        "thresholds": {"intervention": thr["pci_intervention"], "critical": thr["pci_critical"]},
        "scenarios": out,
        "recommended": best,
        "recommended_reason": (
            f"« {out[best]['label']} » minimise le coût global actualisé ({out[best]['npv_total']:,} {eco['currency']}) "
            f"{'tout en maintenant le PCI médian au-dessus du seuil critique' if feasible else '(aucun scénario ne garantit le seuil critique)'}."
        ).replace(",", " "),
        "assumptions": {
            "runs": runs, "sigma": sigma, "discount_rate": r, "aadt": aadt,
            "area_m2": round(area), "currency": eco["currency"],
            "quantities": {"crack_length_m": round(crack_len, 1), "pothole_area_m2": round(pothole_area, 1),
                           "alligator_area_m2": round(allig_area, 1)},
        },
        "disclaimer": "Projection SIMULÉE (modèle déterministe + incertitude Monte-Carlo). Ne constitue pas une prédiction scientifique validée.",
        "generated_at": now_iso(),
    }


# ---------------------------------------------------------------------------
# Persistance : tables jumeau, instantanés, événements
# ---------------------------------------------------------------------------
def _add_column(conn, table, col, ddl):
    cols = [r["name"] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()]
    if col not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}")


def init_twin_tables():
    conn = get_db()
    conn.executescript("""
    CREATE TABLE IF NOT EXISTS twin_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        segment_id INTEGER NOT NULL REFERENCES segments(id),
        ts TEXT NOT NULL,
        pci REAL, iri REAL, risk REAL, confidence REAL,
        source TEXT DEFAULT 'live'
    );
    CREATE INDEX IF NOT EXISTS ix_snap_seg_ts ON twin_snapshots(segment_id, ts);
    CREATE TABLE IF NOT EXISTS twin_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        segment_id INTEGER,
        ts TEXT NOT NULL,
        kind TEXT NOT NULL,
        level TEXT DEFAULT 'info',
        title TEXT,
        message TEXT,
        data TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_evt_ts ON twin_events(ts);
    CREATE INDEX IF NOT EXISTS ix_meas_seg_ts ON measurements(segment_id, timestamp);
    CREATE INDEX IF NOT EXISTS ix_meas_sensor_ts ON measurements(sensor_id, timestamp);
    """)
    _add_column(conn, "defects", "validated_at", "TEXT")
    _add_column(conn, "defects", "repaired_at", "TEXT")
    _add_column(conn, "sensors", "chainage_ratio", "REAL")
    _add_column(conn, "maintenance_actions", "completed_at", "TEXT")
    conn.commit()
    conn.close()


DEMO_META = {
    1: {"construction_year": 2011, "last_rehab_year": 2017, "aadt": 9800, "speed_limit_kmh": 70,
        "surface": "Béton bitumineux BB 0/14", "base_layer": "GNT 0/31.5 — 30 cm", "drainage": "Fossés latéraux"},
    2: {"construction_year": 2009, "last_rehab_year": 2015, "aadt": 12400, "speed_limit_kmh": 50,
        "surface": "Béton bitumineux BB 0/10", "base_layer": "Grave-bitume GB3 — 12 cm", "drainage": "Caniveaux + avaloirs"},
    3: {"construction_year": 2016, "last_rehab_year": 2016, "aadt": 7200, "speed_limit_kmh": 80,
        "surface": "Béton bitumineux BB 0/14", "base_layer": "GNT 0/31.5 — 35 cm", "drainage": "Fossés latéraux"},
}


def upgrade_demo_data():
    """Enrichit les données de démonstration (ajouts uniquement, aucune suppression)."""
    conn = get_db()
    for seg in conn.execute("SELECT * FROM segments").fetchall():
        seg = row_to_dict(seg)
        try:
            meta = json.loads(seg.get("metadata") or "{}")
        except Exception:
            meta = {}
        changed = False
        defaults = {"lanes": 2, "lane_width_m": 3.5, **DEMO_META.get(seg["id"], {"aadt": 8000})}
        for k, v in defaults.items():
            if k not in meta:
                meta[k] = v
                changed = True
        # Profil v2 : boulevard urbain 2×2 voies avec trottoirs (scène 3D réaliste)
        if meta.get("profile_v", 0) < 2:
            meta.update({"profile_v": 2, "lanes": 4, "lane_width_m": 3.5, "sidewalk_m": 3.2,
                         "road_type": "Boulevard urbain 2×2 voies"})
            changed = True
        if changed:
            conn.execute("UPDATE segments SET metadata=? WHERE id=?", (json.dumps(meta, ensure_ascii=False), seg["id"]))
    # Capteurs : positionnement le long du segment + 2e capteur par segment (démo)
    sensors = [row_to_dict(r) for r in conn.execute("SELECT * FROM sensors ORDER BY id").fetchall()]
    for s in sensors:
        if s.get("chainage_ratio") is None:
            conn.execute("UPDATE sensors SET chainage_ratio=? WHERE id=?", (0.28, s["id"]))
    letters = {1: "A", 2: "B", 3: "C"}
    for seg_id, letter in letters.items():
        if not conn.execute("SELECT id FROM segments WHERE id=?", (seg_id,)).fetchone():
            continue
        uid = f"SENSOR-{letter}2"
        if not conn.execute("SELECT id FROM sensors WHERE sensor_uid=?", (uid,)).fetchone():
            conn.execute("INSERT INTO sensors (sensor_uid,segment_id,type,unit,status,chainage_ratio) VALUES (?,?,?,?,?,?)",
                         (uid, seg_id, "accelerometer+weather", "mixed", "online", 0.74))
    # Horodatage de validation pour les défauts déjà confirmés
    conn.execute("UPDATE defects SET validated_at=created_at WHERE status='confirmed' AND validated_at IS NULL")
    conn.commit()
    conn.close()
    apply_osm_road()


OSM_SEG_META = {
    "A": {"aadt": 21000, "construction_year": 1958, "last_rehab_year": 2012},
    "B": {"aadt": 26500, "construction_year": 1958, "last_rehab_year": 2014},
    "C": {"aadt": 18500, "construction_year": 1962, "last_rehab_year": 2010},
}


def apply_osm_road():
    """Place les segments de démonstration sur la vraie Avenue Habib Bourguiba (données OpenStreetMap).
    Modifie seulement les coordonnées / noms / profil (rien n'est supprimé) ; les défauts gardent leur
    position relative (chaînage) sur leur segment. Idempotent (profile_v = 3)."""
    from . import osm_import
    try:
        osm = osm_import.load()
    except Exception as e:
        print("[osm] import impossible :", e)
        return
    if not osm:
        return
    conn = get_db()
    segs = [row_to_dict(r) for r in conn.execute("SELECT * FROM segments ORDER BY id LIMIT 3").fetchall()]
    if len(segs) < 3 or all(seg_meta(s).get("profile_v") == 3 for s in segs):
        conn.close(); return
    proj = network_projector(conn)
    # chaînage relatif des défauts sur l'ancienne géométrie
    rel = {}
    for s in segs:
        geom = segment_geometry(s, proj)
        for d in conn.execute("SELECT * FROM defects WHERE segment_id=?", (s["id"],)).fetchall():
            d = row_to_dict(d); d["bbox"] = json.loads(d["bbox"]) if d.get("bbox") else []
            rel[d["id"]] = locate_defect(d, s, geom, proj)["t"]
    road = osm["road"]
    conn.execute("UPDATE roads SET name=?, description=?, zone=? WHERE id=?",
                 (f"{road['name']} (Tunis)", "Tronçon réel importé d'OpenStreetMap — double chaussée 2×2 voies avec terre-plein central.",
                  "Tunis — Centre-ville", segs[0]["road_id"]))
    for s, o in zip(segs, road["segments"]):
        meta = seg_meta(s)
        legacy = {"lat_start": s["lat_start"], "lng_start": s["lng_start"], "lat_end": s["lat_end"], "lng_end": s["lng_end"]}
        meta.setdefault("legacy_coords", legacy)
        meta.update({"profile_v": 3, **road["profile"], "speed_limit_kmh": 50, "osm": True,
                     "road_type": "Boulevard urbain à terre-plein central (2×2 voies)",
                     "surface": "Béton bitumineux BBSG 0/10", "base_layer": "Grave-bitume GB3 — 12 cm",
                     "drainage": "Caniveaux + avaloirs", **OSM_SEG_META.get(o["key"], {})})
        conn.execute("UPDATE segments SET name=?, lat_start=?, lng_start=?, lat_end=?, lng_end=?, length_m=?, metadata=? WHERE id=?",
                     (o["name"], o["start"][0], o["start"][1], o["end"][0], o["end"][1], o["length_m"],
                      json.dumps(meta, ensure_ascii=False), s["id"]))
    conn.commit()
    # repositionne les défauts au même chaînage relatif
    for s, o in zip(segs, road["segments"]):
        for d in conn.execute("SELECT id FROM defects WHERE segment_id=?", (s["id"],)).fetchall():
            t = rel.get(d["id"], 0.5)
            lat = o["start"][0] + (o["end"][0] - o["start"][0]) * t
            lng = o["start"][1] + (o["end"][1] - o["start"][1]) * t
            conn.execute("UPDATE defects SET lat=?, lng=? WHERE id=?", (lat, lng, d["id"]))
    conn.commit()
    conn.close()
    print("[osm] segments placés sur", road["name"])


def record_snapshot(conn, st: dict, source: str = "live"):
    i = st["indicators"]
    conn.execute("INSERT INTO twin_snapshots (segment_id,ts,pci,iri,risk,confidence,source) VALUES (?,?,?,?,?,?,?)",
                 (st["segment"]["id"], st["as_of"], i["pci"], i["iri"], i["risk"]["score"], i["confidence"], source))


def backfill_snapshots(months: int = 24):
    """Reconstruit un historique d'état mensuel (marqué 'reconstructed') si aucun n'existe."""
    cfg = load_config()
    conn = get_db()
    now = datetime.utcnow().replace(microsecond=0)
    for seg in conn.execute("SELECT id FROM segments").fetchall():
        sid = seg["id"]
        if conn.execute("SELECT COUNT(*) c FROM twin_snapshots WHERE segment_id=?", (sid,)).fetchone()["c"]:
            continue
        st = compute_state(conn, sid, None, cfg, include_series=False)
        pci_now = st["indicators"]["pci"]
        envf = st["indicators"]["env_factor"]
        rng = random.Random(sid)
        # remonter le temps : le PCI passé est plus élevé (dégradation inverse)
        p = pci_now
        pts = []
        for m in range(0, months + 1):
            pts.append((now - timedelta(days=30.44 * m), p))
            p = min(97.0, p + deterioration_rate(p, envf, cfg) / 12 * rng.uniform(0.7, 1.3))
        for ts, p in reversed(pts[1:]):
            conn.execute("INSERT INTO twin_snapshots (segment_id,ts,pci,iri,risk,confidence,source) VALUES (?,?,?,?,?,?,?)",
                         (sid, iso(ts), round(p, 1), round(pci_to_iri(p), 2), None, None, "reconstructed"))
        record_snapshot(conn, st, "live")
    conn.commit()
    conn.close()


def add_event(conn, segment_id, kind, level, title, message, data=None) -> dict:
    ts = now_iso()
    cur = conn.execute("INSERT INTO twin_events (segment_id,ts,kind,level,title,message,data) VALUES (?,?,?,?,?,?,?)",
                       (segment_id, ts, kind, level, title, message, json.dumps(data or {}, ensure_ascii=False)))
    return {"id": cur.lastrowid, "segment_id": segment_id, "ts": ts, "kind": kind, "level": level,
            "title": title, "message": message, "data": data or {}}


def list_events(conn, segment_id: Optional[int] = None, limit: int = 50) -> list:
    q = "SELECT * FROM twin_events"
    p: list = []
    if segment_id:
        q += " WHERE segment_id=?"
        p.append(segment_id)
    q += " ORDER BY id DESC LIMIT ?"
    p.append(limit)
    out = []
    for r in conn.execute(q, p).fetchall():
        d = row_to_dict(r)
        try:
            d["data"] = json.loads(d.get("data") or "{}")
        except Exception:
            d["data"] = {}
        out.append(d)
    return out


_ANOMALY_COOLDOWN: dict = {}


def check_anomaly(conn, sensor_row: dict, vib: float, cfg: dict) -> Optional[dict]:
    rows = conn.execute("SELECT vibration FROM measurements WHERE sensor_id=? ORDER BY id DESC LIMIT 31",
                        (sensor_row["id"],)).fetchall()
    vals = [r["vibration"] for r in rows][1:]  # exclut la mesure courante
    if len(vals) < 10:
        return None
    mu = statistics.fmean(vals)
    sd = statistics.pstdev(vals)
    if sd < 1e-6:
        return None
    z = (vib - mu) / sd
    thr = cfg["thresholds"]["z_anomaly"]
    now = datetime.utcnow()
    last = _ANOMALY_COOLDOWN.get(sensor_row["id"])
    # anomalie = écart statistique ET écart physique significatif (évite les fausses alertes sur un signal très stable)
    if abs(z) >= thr and (vib - mu) >= 0.2 and (not last or (now - last).total_seconds() > 120):
        _ANOMALY_COOLDOWN[sensor_row["id"]] = now
        level = "high" if vib >= cfg["thresholds"]["vibration_alert"] else "medium"
        return add_event(conn, sensor_row["segment_id"], "iot_anomaly", level,
                         f"Anomalie vibratoire — {sensor_row['sensor_uid']}",
                         f"Vibration {vib:.3f} g ({z:+.1f} σ vs ligne de base {mu:.3f} g). Donnée simulée : à corréler avec une inspection.",
                         {"sensor": sensor_row["sensor_uid"], "z": round(z, 2), "vibration": vib, "baseline": round(mu, 3)})
    return None
