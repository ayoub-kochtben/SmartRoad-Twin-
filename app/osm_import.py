"""
Import de la route réelle depuis OpenStreetMap : Avenue Habib Bourguiba (Tunis).

Données © OpenStreetMap contributors, licence ODbL (https://www.openstreetmap.org/copyright).

Étapes
------
1. Extraits bruts Overpass (data/osm/raw_roads.json, data/osm/raw_area.json).
   `python -m app.osm_import --fetch` les retélécharge (à faire rarement : serveur public).
2. Calcul de l'axe réel de l'avenue (ajustement d'une droite sur les nœuds des deux chaussées),
   découpage en 3 segments, détection des carrefours réels avec les rues transversales.
3. Production de data/osm/bourguiba.json, lu par l'API (/api/twin/osm) et par la scène 3D.
"""
from __future__ import annotations

import json
import math
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

OSM_DIR = Path(__file__).resolve().parent.parent / "data" / "osm"
RAW_ROADS = OSM_DIR / "raw_roads.json"
RAW_AREA = OSM_DIR / "raw_area.json"
OUT = OSM_DIR / "bourguiba.json"
ROAD_NAME = "Avenue Habib Bourguiba"
ATTRIBUTION = "© OpenStreetMap contributors (ODbL)"

BBOX_ROADS = (36.795, 10.170, 36.806, 10.192)
BBOX_AREA = (36.7968, 10.1755, 36.8032, 10.1925)

# Découpage le long de l'axe (mètres depuis le centre de l'avenue, ouest → est)
SEGMENTS = [
    ("A", "Segment A - Cathédrale & Théâtre", -558, -190),
    ("B", "Segment B - Place du 14 Janvier", -190, 180),
    ("C", "Segment C - Bourguiba Est", 180, 560),
]
# Profil réel : double chaussée 2×2 voies, terre-plein central piéton (~18 m)
PROFILE = {"lanes": 4, "lane_width_m": 3.5, "median_m": 18.0, "sidewalk_m": 4.0}
STREET_WIDTH = {"primary": 12, "secondary": 10, "tertiary": 8, "residential": 7, "unclassified": 7, "pedestrian": 6}


def _overpass(query: str, retries: int = 6) -> dict:
    data = urllib.parse.urlencode({"data": query}).encode()
    for i in range(retries):
        try:
            req = urllib.request.Request("https://overpass-api.de/api/interpreter", data=data,
                                         headers={"User-Agent": "SmartRoadTwin/1.0 (academic project)"})
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception as e:  # serveur public souvent saturé : on réessaie
            print(f"[osm] tentative {i + 1} échouée : {e}")
            time.sleep(5 * (i + 1))
    raise RuntimeError("Overpass indisponible")


def fetch():
    s, w, n, e = BBOX_ROADS
    roads = _overpass(f'[out:json][timeout:60];way({s},{w},{n},{e})["highway"~"primary|secondary|trunk|tertiary|residential|unclassified|pedestrian"];out tags geom;')
    s, w, n, e = BBOX_AREA
    area = _overpass(f'[out:json][timeout:90];(way({s},{w},{n},{e})["building"];node({s},{w},{n},{e})["name"]["historic"];'
                     f'node({s},{w},{n},{e})["amenity"~"theatre|place_of_worship"]["name"];way({s},{w},{n},{e})["amenity"~"theatre|place_of_worship"]["name"];'
                     f'node({s},{w},{n},{e})["man_made"="clock"];);out tags geom;')
    OSM_DIR.mkdir(parents=True, exist_ok=True)
    RAW_ROADS.write_text(json.dumps(roads, ensure_ascii=False), encoding="utf-8")
    RAW_AREA.write_text(json.dumps(area, ensure_ascii=False), encoding="utf-8")


class Axis:
    """Droite d'ajustement de l'avenue ; t = abscisse (m), l = décalage latéral (m, + = nord)."""

    def __init__(self, pts):
        self.lat0 = sum(p[0] for p in pts) / len(pts)
        self.lon0 = sum(p[1] for p in pts) / len(pts)
        self.kx = 111320 * math.cos(math.radians(self.lat0))
        self.ky = 110574
        X = [self._xy(p) for p in pts]
        sxx = sum(x * x for x, _ in X); syy = sum(y * y for _, y in X); sxy = sum(x * y for x, y in X)
        a = 0.5 * math.atan2(2 * sxy, sxx - syy)
        self.ux, self.uy, self.angle = math.cos(a), math.sin(a), a

    def _xy(self, p):
        return ((p[1] - self.lon0) * self.kx, (p[0] - self.lat0) * self.ky)

    def tl(self, p):
        x, y = self._xy(p)
        return x * self.ux + y * self.uy, -x * self.uy + y * self.ux

    def point(self, t, l=0.0):
        x = t * self.ux - l * self.uy
        y = t * self.uy + l * self.ux
        return [round(self.lat0 + y / self.ky, 7), round(self.lon0 + x / self.kx, 7)]


def _name(tags):
    return tags.get("name:fr") or tags.get("name")


def _height(e):
    t = e["tags"]
    try:
        if "height" in t:
            return max(3.0, float(str(t["height"]).replace("m", "").strip()))
        if "building:levels" in t and float(t["building:levels"]) > 0:
            return float(t["building:levels"]) * 3.3 + 1.0
    except ValueError:
        pass
    n = (_name(t) or "").lower()
    if "cathédrale" in n or "cathedral" in n:
        return 30.0
    if "théâtre" in n or "theatre" in n:
        return 20.0
    return 13.0 + (e["id"] % 5) * 2.6  # immeubles haussmanniens/coloniaux : R+3 à R+6


def build():
    roads = json.loads(RAW_ROADS.read_text(encoding="utf-8"))["elements"]
    area = json.loads(RAW_AREA.read_text(encoding="utf-8"))["elements"]
    road_pts = [(p["lat"], p["lon"]) for w in roads if _name(w["tags"]) == ROAD_NAME for p in w["geometry"]]
    if not road_pts:
        raise RuntimeError("Avenue introuvable dans les données OSM")
    ax = Axis(road_pts)

    segments = []
    for key, name, t0, t1 in SEGMENTS:
        segments.append({"key": key, "name": name, "t0": t0, "t1": t1, "start": ax.point(t0), "end": ax.point(t1),
                         "length_m": round(t1 - t0, 1)})

    t_min, t_max = SEGMENTS[0][2], SEGMENTS[-1][3]
    streets, crossings = [], []
    for w in roads:
        tags = w["tags"]; nm = _name(tags); hw = tags.get("highway")
        if nm == ROAD_NAME:
            continue
        pts = [[round(p["lat"], 7), round(p["lon"], 7)] for p in w["geometry"]]
        streets.append({"name": nm, "type": hw, "width": STREET_WIDTH.get(hw, 6), "pts": pts})
        if hw in ("primary", "secondary", "tertiary", "residential") and nm:
            for a, b in zip(w["geometry"], w["geometry"][1:]):
                ta, la = ax.tl((a["lat"], a["lon"])); tb, lb = ax.tl((b["lat"], b["lon"]))
                if la * lb < 0 and min(abs(la), abs(lb)) < 80:
                    t = ta + (tb - ta) * (la / (la - lb))
                    if t_min + 25 < t < t_max - 25 and not any(abs(t - c["t"]) < 30 for c in crossings):
                        crossings.append({"t": round(t, 1), "name": nm, "type": hw})
            # intersections en T : la rue s'arrête sur une chaussée de l'avenue
            for p in (w["geometry"][0], w["geometry"][-1]):
                t, l = ax.tl((p["lat"], p["lon"]))
                if abs(l) < 24 and t_min + 25 < t < t_max - 25 and not any(abs(t - c["t"]) < 30 for c in crossings):
                    crossings.append({"t": round(t, 1), "name": nm, "type": hw})
    crossings.sort(key=lambda c: c["t"])

    buildings, landmarks = [], []
    for e in area:
        tags = e.get("tags", {})
        if e["type"] == "way" and "building" in tags and len(e.get("geometry", [])) >= 4:
            pts = [[round(p["lat"], 7), round(p["lon"], 7)] for p in e["geometry"]]
            nm = _name(tags)
            special = bool(nm) and any(k in tags for k in ("amenity", "historic", "tourism"))
            buildings.append({"id": e["id"], "pts": pts, "h": round(_height(e), 1), "name": nm if special else None,
                              "kind": "landmark" if special else "building"})
        if tags.get("name") and (e["type"] == "node" or "amenity" in tags or "historic" in tags):
            if e["type"] == "node":
                lat, lon = e["lat"], e["lon"]
            else:
                g = e["geometry"]; lat = sum(p["lat"] for p in g) / len(g); lon = sum(p["lon"] for p in g) / len(g)
            kind = tags.get("historic") or tags.get("amenity") or tags.get("man_made")
            if kind in ("monument", "theatre", "place_of_worship", "city_gate", "clock", "memorial"):
                landmarks.append({"name": _name(tags), "kind": kind, "lat": round(lat, 7), "lng": round(lon, 7)})

    out = {
        "source": "OpenStreetMap (Overpass API)", "attribution": ATTRIBUTION, "license": "ODbL",
        "built_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "road": {"name": ROAD_NAME, "city": "Tunis", "profile": PROFILE,
                 "axis": {"lat0": ax.lat0, "lon0": ax.lon0, "angle_deg": round(math.degrees(ax.angle), 3)},
                 "segments": segments, "crossings": crossings},
        "buildings": buildings, "streets": streets, "landmarks": landmarks,
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    return out


def load():
    if not OUT.exists():
        if RAW_ROADS.exists() and RAW_AREA.exists():
            return build()
        return None
    return json.loads(OUT.read_text(encoding="utf-8"))


if __name__ == "__main__":
    if "--fetch" in sys.argv:
        fetch()
    o = build()
    print(f"{len(o['road']['segments'])} segments, {len(o['road']['crossings'])} carrefours, "
          f"{len(o['buildings'])} bâtiments, {len(o['streets'])} rues, {len(o['landmarks'])} repères")
    for c in o["road"]["crossings"]:
        print("  carrefour", c["t"], c["name"], c["type"])
