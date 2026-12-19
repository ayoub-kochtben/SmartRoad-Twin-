"""
Météo réelle de Tunis — Open-Meteo (https://open-meteo.com, données CC BY 4.0, sans clé API).

- Rafraîchie toutes les 15 min en arrière-plan, mise en cache dans data/weather_cache.json
  (l'application fonctionne hors ligne avec la dernière météo connue).
- Fournit les conditions actuelles et l'historique journalier (92 jours) utilisés par le moteur :
  la pluie cumulée et les fortes chaleurs accélèrent la dégradation de la chaussée.
"""
from __future__ import annotations

import json
import threading
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

CACHE = Path(__file__).resolve().parent.parent / "data" / "weather_cache.json"
LAT, LON = 36.80, 10.18  # Tunis — centre-ville
URL = ("https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}"
       "&current=temperature_2m,relative_humidity_2m,precipitation,rain,weather_code,wind_speed_10m,is_day"
       "&daily=precipitation_sum,temperature_2m_max,temperature_2m_min"
       "&past_days=92&forecast_days=3&timezone=Africa%2FTunis")
REFRESH_S = 900
ATTRIBUTION = "Données météo : Open-Meteo.com (CC BY 4.0)"

WMO = {
    0: ("Ciel dégagé", "☀"), 1: ("Peu nuageux", "🌤"), 2: ("Partiellement nuageux", "⛅"), 3: ("Couvert", "☁"),
    45: ("Brouillard", "🌫"), 48: ("Brouillard givrant", "🌫"),
    51: ("Bruine légère", "🌦"), 53: ("Bruine", "🌦"), 55: ("Bruine forte", "🌧"),
    61: ("Pluie faible", "🌦"), 63: ("Pluie", "🌧"), 65: ("Forte pluie", "🌧"),
    80: ("Averses", "🌦"), 81: ("Averses", "🌧"), 82: ("Violentes averses", "⛈"),
    95: ("Orage", "⛈"), 96: ("Orage avec grêle", "⛈"), 99: ("Orage avec grêle", "⛈"),
}

_state = {"data": None, "fetched": 0.0, "error": None, "lock": threading.Lock()}


def _load_cache():
    if _state["data"] is None and CACHE.exists():
        try:
            c = json.loads(CACHE.read_text(encoding="utf-8"))
            _state["data"], _state["fetched"] = c["data"], c.get("fetched", 0)
        except Exception:
            pass


def refresh(force: bool = False) -> Optional[dict]:
    """Télécharge la météo si le cache a plus de 15 min (appel bloquant : à lancer hors boucle async)."""
    _load_cache()
    if not force and _state["data"] and time.time() - _state["fetched"] < REFRESH_S:
        return _state["data"]
    with _state["lock"]:
        try:
            req = urllib.request.Request(URL.format(lat=LAT, lon=LON), headers={"User-Agent": "SmartRoadTwin/1.0"})
            with urllib.request.urlopen(req, timeout=15) as r:
                data = json.loads(r.read().decode("utf-8"))
            _state.update(data=data, fetched=time.time(), error=None)
            CACHE.parent.mkdir(parents=True, exist_ok=True)
            CACHE.write_text(json.dumps({"data": data, "fetched": _state["fetched"]}), encoding="utf-8")
        except Exception as e:
            _state["error"] = str(e)
    return _state["data"]


def summary(at: Optional[datetime] = None) -> dict:
    """Résumé utilisé par le moteur et l'interface. `at` (UTC naïf) = date de relecture."""
    _load_cache()
    d = _state["data"]
    if not d:
        return {"available": False, "status": "indisponible", "source": "Open-Meteo", "attribution": ATTRIBUTION,
                "error": _state["error"]}
    daily = d.get("daily", {})
    days = [datetime.fromisoformat(x).date() for x in daily.get("time", [])]
    ref = (at or datetime.utcnow()).date()
    rain = daily.get("precipitation_sum", []); tmax = daily.get("temperature_2m_max", []); tmin = daily.get("temperature_2m_min", [])

    def window(n):
        lo = ref - timedelta(days=n)
        return [i for i, dd in enumerate(days) if lo <= dd < ref]
    w30, w7 = window(30), window(7)
    rain30 = round(sum(rain[i] or 0 for i in w30), 1)
    rain7 = round(sum(rain[i] or 0 for i in w7), 1)
    hot30 = sum(1 for i in w30 if (tmax[i] or 0) >= 32)
    tmax30 = max((tmax[i] or -99 for i in w30), default=None)
    out = {
        "available": True, "source": "Open-Meteo", "attribution": ATTRIBUTION,
        "location": "Tunis (36,80° N · 10,18° E)",
        "status": "cache" if time.time() - _state["fetched"] > REFRESH_S * 2 else "live",
        "fetched_at": datetime.fromtimestamp(_state["fetched"], tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "rain_30d_mm": rain30, "rain_7d_mm": rain7, "hot_days_30d": hot30, "tmax_30d": tmax30,
        "history": [{"date": days[i].isoformat(), "rain": rain[i], "tmax": tmax[i], "tmin": tmin[i]} for i in w30],
    }
    cur = d.get("current", {})
    if at is None and cur:
        code = cur.get("weather_code")
        label, icon = WMO.get(code, ("—", "☁"))
        out["current"] = {"temperature": cur.get("temperature_2m"), "humidity": cur.get("relative_humidity_2m"),
                          "precipitation": cur.get("precipitation"), "rain": cur.get("rain"), "wind": cur.get("wind_speed_10m"),
                          "is_day": cur.get("is_day"), "code": code, "label": label, "icon": icon, "time": cur.get("time")}
    else:  # relecture : conditions du jour demandé
        i = next((k for k, dd in enumerate(days) if dd == ref), None)
        if i is not None:
            out["current"] = {"temperature": tmax[i], "humidity": None, "precipitation": rain[i], "label": "Journée historique",
                              "icon": "🌧" if (rain[i] or 0) > 1 else "☀", "code": None}
    return out
