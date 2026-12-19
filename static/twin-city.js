/* SmartRoad Twin — construction procédurale de l'infrastructure urbaine (Three.js r160)
 *
 * Tout est généré par le code (aucun modèle 3D externe à télécharger) et optimisé :
 *  - bâtiments fusionnés par style (1 appel de rendu par style), façades texturées à l'échelle réelle ;
 *  - arbres, palmiers, oliviers, candélabres en InstancedMesh ;
 *  - véhicules = une géométrie fusionnée avec couleurs de sommets (1 appel de rendu par véhicule).
 * Style inspiré du contexte tunisien : maisons blanches à toits plats et volets bleus, palmiers,
 * immeubles crème en centre-ville, oliveraies et entrepôts en sortie de ville.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const SIDEWALK = 3.2;      // largeur des trottoirs (m)
export const CROSS_W = 7;         // largeur des rues transversales (m)

export function rng(seed) { let s = (seed >>> 0) || 1; return () => (s = (s * 16807) % 2147483647) / 2147483647; }
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------------------------------------------------------------------------
// Textures
// ---------------------------------------------------------------------------
function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function noise(ctx, w, h, base, spread, speck = 0) {
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const n = (Math.random() - 0.5) * spread, s = speck && Math.random() < speck ? 38 : 0;
    img.data[i * 4] = clamp(base[0] + n + s, 0, 255); img.data[i * 4 + 1] = clamp(base[1] + n + s, 0, 255);
    img.data[i * 4 + 2] = clamp(base[2] + n + s, 0, 255); img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}
function tex(c, { repeat = false, srgb = true } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8; t.userData.shared = true;
  return t;
}

/** Chaussée : 1 px = 2 cm, tuile de 24 m. Rives continues, axe double continu, voies séparées en tirets. */
export function asphaltTexture(lanes, laneW, oneway = false) {
  const px = 48, W = Math.round(lanes * laneW * px), H = 24 * px;
  const c = canvas(W, H), ctx = c.getContext('2d');
  noise(ctx, W, H, [55, 58, 63], 24, 0.02);
  // bandes de roulement plus claires, réparations plus sombres
  ctx.globalAlpha = 0.07; ctx.fillStyle = '#fff';
  for (let l = 0; l < lanes; l++) { const cx = (l + 0.5) * laneW * px; [-0.85, 0.85].forEach(o => ctx.fillRect(cx + (o - 0.3) * px, 0, 0.6 * px, H)); }
  ctx.globalAlpha = 0.12; ctx.fillStyle = '#000';
  for (let i = 0; i < 6; i++) ctx.fillRect(Math.random() * W, Math.random() * H, (1 + Math.random() * 3) * px, (1 + Math.random() * 4) * px);
  ctx.globalAlpha = 0.06;
  for (let i = 0; i < 40; i++) { ctx.beginPath(); ctx.ellipse(Math.random() * W, Math.random() * H, 10 + Math.random() * 40, 5 + Math.random() * 20, Math.random() * 3, 0, 7); ctx.fill(); }
  ctx.globalAlpha = 0.95; ctx.fillStyle = '#eeece4';
  const lw = 0.15 * px, inset = 0.25 * px;
  ctx.fillRect(inset, 0, lw, H); ctx.fillRect(W - inset - lw, 0, lw, H);
  for (let l = 1; l < lanes; l++) {
    const x = l * laneW * px;
    if (l === lanes / 2 && !oneway) { // axe : double ligne continue
      ctx.fillStyle = '#f2f0e6'; ctx.fillRect(x - 0.2 * px, 0, 0.12 * px, H); ctx.fillRect(x + 0.08 * px, 0, 0.12 * px, H);
    } else {
      ctx.fillStyle = '#eeece4';
      for (let y = 0; y < H; y += 6.5 * px) ctx.fillRect(x - 0.06 * px, y, 0.12 * px, 3 * px);
    }
  }
  const t = tex(c); t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.RepeatWrapping;
  return t;
}

function pavingTexture() {
  const c = canvas(128, 128), ctx = c.getContext('2d');
  noise(ctx, 128, 128, [196, 190, 178], 14);
  ctx.strokeStyle = 'rgba(90,85,78,.55)'; ctx.lineWidth = 2;
  for (let i = 0; i <= 4; i++) { ctx.beginPath(); ctx.moveTo(0, i * 32); ctx.lineTo(128, i * 32); ctx.stroke(); }
  for (let r = 0; r < 4; r++) for (let i = 0; i <= 4; i++) { const x = i * 32 + (r % 2) * 16; ctx.beginPath(); ctx.moveTo(x, r * 32); ctx.lineTo(x, r * 32 + 32); ctx.stroke(); }
  return tex(c, { repeat: true });
}

export function groundTexture() {
  const c = canvas(512, 512), ctx = c.getContext('2d');
  noise(ctx, 512, 512, [138, 132, 92], 26);
  for (let i = 0; i < 260; i++) {
    ctx.globalAlpha = 0.10 + Math.random() * 0.12;
    ctx.fillStyle = ['#7c8a4a', '#9a8a5c', '#6d7a3e', '#b3a27a'][i % 4];
    ctx.beginPath(); ctx.ellipse(Math.random() * 512, Math.random() * 512, 8 + Math.random() * 40, 6 + Math.random() * 30, Math.random() * 3, 0, 7); ctx.fill();
  }
  const t = tex(c, { repeat: true }); t.repeat.set(260, 260);
  return t;
}

function zebraTexture() {
  const c = canvas(256, 64), ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 64); ctx.fillStyle = 'rgba(240,238,230,.95)';
  for (let x = 6; x < 256; x += 32) ctx.fillRect(x, 0, 18, 64);
  const t = tex(c); return t;
}

function fieldTexture() {
  const c = canvas(256, 256), ctx = c.getContext('2d');
  noise(ctx, 256, 256, [150, 122, 84], 20);
  ctx.fillStyle = 'rgba(80,60,40,.28)';
  for (let y = 0; y < 256; y += 10) ctx.fillRect(0, y, 256, 4);
  return tex(c, { repeat: true });
}

/** Façades : 1 tuile = 1 travée × 1 étage (3,2 m × 3,2 m). */
function facadeTexture(style) {
  const c = canvas(128, 128), ctx = c.getContext('2d');
  if (style === 'warehouse') {
    for (let x = 0; x < 128; x += 8) { ctx.fillStyle = x % 16 ? '#b9bec2' : '#a7adb2'; ctx.fillRect(x, 0, 8, 128); }
    ctx.fillStyle = 'rgba(0,0,0,.08)'; ctx.fillRect(0, 118, 128, 10);
    return tex(c, { repeat: true });
  }
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 128, 128);
  noise(ctx, 128, 128, [244, 241, 234], 8);
  if (style === 'house') {
    // fenêtre + volets bleus (style tunisien)
    ctx.fillStyle = '#2e3c4c'; ctx.fillRect(48, 38, 32, 44);
    ctx.fillStyle = '#1f62b0'; ctx.fillRect(34, 38, 13, 44); ctx.fillRect(81, 38, 13, 44);
    ctx.fillStyle = 'rgba(255,255,255,.25)'; for (let y = 42; y < 82; y += 6) { ctx.fillRect(34, y, 13, 2); ctx.fillRect(81, y, 13, 2); }
    ctx.fillStyle = '#dcd6c8'; ctx.fillRect(44, 84, 40, 4);
  } else {
    // immeuble : grande baie vitrée + garde-corps
    const g = ctx.createLinearGradient(0, 30, 0, 96);
    g.addColorStop(0, '#5d7a96'); g.addColorStop(1, '#253445');
    ctx.fillStyle = '#d8d0bf'; ctx.fillRect(24, 26, 80, 74);
    ctx.fillStyle = g; ctx.fillRect(28, 30, 72, 66);
    ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.fillRect(30, 32, 20, 62);
    ctx.fillStyle = '#e7e2d6'; ctx.fillRect(62, 30, 4, 66);
    ctx.fillStyle = 'rgba(60,60,60,.8)'; ctx.fillRect(22, 80, 84, 3); for (let x = 24; x < 106; x += 8) ctx.fillRect(x, 80, 2, 18);
    ctx.fillStyle = 'rgba(0,0,0,.07)'; ctx.fillRect(0, 122, 128, 6);
  }
  return tex(c, { repeat: true });
}

function chevronTexture() {
  const c = canvas(64, 128), ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(255,255,255,.35)'; ctx.fillRect(0, 0, 64, 128);
  ctx.strokeStyle = 'rgba(255,255,255,1)'; ctx.lineWidth = 9; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(14, 78); ctx.lineTo(32, 50); ctx.lineTo(50, 78); ctx.stroke();
  const t = tex(c, { repeat: true }); return t;
}

function signTexture(speed) {
  const c = canvas(128, 128), ctx = c.getContext('2d');
  ctx.fillStyle = '#d9252b'; ctx.beginPath(); ctx.arc(64, 64, 62, 0, 7); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(64, 64, 46, 0, 7); ctx.fill();
  ctx.fillStyle = '#111'; ctx.font = 'bold 50px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(speed), 64, 68);
  return tex(c);
}

// ---------------------------------------------------------------------------
// Géométries utilitaires
// ---------------------------------------------------------------------------
function colorize(g, hex) {
  const col = new THREE.Color(hex); const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3); for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function stripUv(g) { g.deleteAttribute('uv'); return g; }

/** Boîte de bâtiment avec UV à l'échelle (fenêtres non déformées), toit mappé sur une zone de mur. */
function buildingBox(w, h, d, tint, roofTint) {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv;
  const dims = [[d, h], [d, h], null, null, [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let k = 0; k < 4; k++) {
    const i = f * 4 + k;
    if (!dims[f]) uv.setXY(i, 0.04, 0.04);
    else uv.setXY(i, uv.getX(i) * Math.max(1, Math.round(dims[f][0] / 3.2)), uv.getY(i) * Math.max(1, Math.round(dims[f][1] / 3.2)));
  }
  const col = new THREE.Color(tint), roof = new THREE.Color(roofTint ?? tint);
  const arr = new Float32Array(24 * 3);
  for (let i = 0; i < 24; i++) { const c = (i >= 8 && i < 16) ? roof : col; arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  g.translate(0, h / 2, 0);
  return g;
}

// ---------------------------------------------------------------------------
// Véhicules : géométrie fusionnée par type/couleur (1 draw call)
// ---------------------------------------------------------------------------
const VEH_CACHE = new Map();
export const VEHICLE_MAT = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.35 });
VEHICLE_MAT.userData.shared = true;
export const VEHICLE_SPECS = {
  car: { len: 4.3, speed: 1 }, van: { len: 4.9, speed: 0.95 }, bus: { len: 11.5, speed: 0.8 }, truck: { len: 10.5, speed: 0.78 },
};
export function vehicleGeometry(type, color) {
  const key = type + color; if (VEH_CACHE.has(key)) return VEH_CACHE.get(key);
  const parts = [];
  const box = (w, h, d, x, y, z, c) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(colorize(stripUv(g), c)); };
  const wheel = (x, z, r = 0.34, w = 0.26) => { const g = new THREE.CylinderGeometry(r, r, w, 14); g.rotateZ(Math.PI / 2); g.translate(x, r, z); parts.push(colorize(stripUv(g), 0x111214)); };
  if (type === 'car' || type === 'van') {
    const van = type === 'van';
    const L = van ? 4.9 : 4.3, W = van ? 1.95 : 1.8;
    box(W, van ? 1.25 : 0.6, L, 0, van ? 1.0 : 0.62, 0, color);
    if (van) box(W * 0.96, 0.55, 0.9, 0, 1.25, L / 2 - 0.35, 0x1c2733);
    else { box(W * 0.9, 0.5, 2.1, 0, 1.15, -0.25, 0x1c2733); box(W * 0.92, 0.06, 2.0, 0, 1.42, -0.25, color); }
    box(0.32, 0.12, 0.05, -W / 2 + 0.3, 0.72, L / 2 + 0.01, 0xfff6cf); box(0.32, 0.12, 0.05, W / 2 - 0.3, 0.72, L / 2 + 0.01, 0xfff6cf);
    box(0.3, 0.12, 0.05, -W / 2 + 0.3, 0.75, -L / 2 - 0.01, 0xd11c1c); box(0.3, 0.12, 0.05, W / 2 - 0.3, 0.75, -L / 2 - 0.01, 0xd11c1c);
    box(W + 0.02, 0.14, L * 0.98, 0, 0.36, 0, 0x2a2c30);
    const zx = L / 2 - 0.85; wheel(-W / 2 + 0.12, zx); wheel(W / 2 - 0.12, zx); wheel(-W / 2 + 0.12, -zx); wheel(W / 2 - 0.12, -zx);
  } else if (type === 'bus') {
    const L = 11.5, W = 2.5;
    box(W, 2.6, L, 0, 1.7, 0, 0xf2f2ee);
    box(W + 0.02, 0.85, L - 1.2, 0, 2.2, -0.3, 0x1c2733);
    box(W + 0.02, 0.18, L, 0, 1.2, 0, color);
    box(W * 0.95, 1.1, 0.05, 0, 2.1, L / 2 + 0.01, 0x22303d);
    box(0.35, 0.15, 0.05, -0.9, 0.85, L / 2 + 0.02, 0xfff6cf); box(0.35, 0.15, 0.05, 0.9, 0.85, L / 2 + 0.02, 0xfff6cf);
    wheel(-1.12, 3.8, 0.5, 0.3); wheel(1.12, 3.8, 0.5, 0.3); wheel(-1.12, -3.6, 0.5, 0.3); wheel(1.12, -3.6, 0.5, 0.3);
  } else { // camion
    box(2.45, 2.4, 2.3, 0, 1.75, 4.0, color);
    box(2.3, 0.7, 0.05, 0, 2.3, 5.16, 0x1c2733);
    box(2.55, 3.0, 7.6, 0, 2.15, -1.2, 0xe9e7e1);
    box(2.2, 0.25, 10.2, 0, 0.62, 0.2, 0x2a2c30);
    box(0.3, 0.14, 0.05, -0.95, 1.0, 5.17, 0xfff6cf); box(0.3, 0.14, 0.05, 0.95, 1.0, 5.17, 0xfff6cf);
    [4.0, -2.4, -3.8].forEach(z => { wheel(-1.1, z, 0.5, 0.32); wheel(1.1, z, 0.5, 0.32); });
  }
  const g = mergeGeometries(parts, false);
  parts.forEach(p => p.dispose());
  g.userData.shared = true;
  VEH_CACHE.set(key, g);
  return g;
}

// ---------------------------------------------------------------------------
// Construction de la ville
// ---------------------------------------------------------------------------
/**
 * @param net        état réseau (segments + géométries locales)
 * @param ctx        { segFrame, path, pathAt, sensors: [[x,z]], defects: [[x,z]] }
 * @returns { road, city, intersections, update(dt), segParts: Map, density: Map }
 */
export function buildCity(net, ctx) {
  const road = new THREE.Group(); road.name = 'road';
  const city = new THREE.Group(); city.name = 'city';
  const R = rng(20261218);
  const segs = net.segments.map(s => ({ s, f: ctx.segFrame(s.geometry), W: s.geometry.width_m, lanes: s.geometry.lanes, laneW: s.geometry.lane_width_m }));
  const W0 = segs[0]?.W || 14;

  // ---- Carrefours : jonctions entre segments + un carrefour au cœur de la zone centrale
  const inter = [];
  const OSM = ctx.osm || null;
  if (OSM) { // carrefours réels (rues qui croisent ou rejoignent l'avenue)
    const os = OSM.road.segments;
    OSM.road.crossings.forEach(c => {
      const i = os.findIndex(o => c.t >= o.t0 && c.t < o.t1);
      if (i >= 0 && segs[i]) inter.push({ seg: i, t: (c.t - os[i].t0) / (os[i].t1 - os[i].t0), name: c.name });
    });
  } else {
    segs.forEach((g, i) => {
      if (i > 0) inter.push({ seg: i, t: 0 });
      if (i === 1) inter.push({ seg: i, t: 0.6 });
    });
  }
  inter.forEach((it, k) => {
    const g = segs[it.seg], f = g.f;
    it.x = f.ax + f.dx * f.L * it.t; it.z = f.az + f.dz * f.L * it.t;
    it.dx = f.dx; it.dz = f.dz; it.rx = f.rx; it.rz = f.rz;
    it.s = ctx.path.segs[it.seg].s0 + it.t * ctx.path.segs[it.seg].L;
    it.phase = k * 9.5;
  });
  const nearInter = (x, z, r) => inter.some(it => Math.hypot(x - it.x, z - it.z) < r);
  const nearPts = (x, z, pts, r) => pts.some(p => Math.hypot(x - p[0], z - p[1]) < r);
  const alongInterGap = (gi, along, half) => inter.some(it => it.seg === gi && Math.abs(along - it.t * segs[gi].f.L) < half)
    || inter.some(it => it.seg === gi + 1 && it.t === 0 && Math.abs(along - segs[gi].f.L) < half);

  // ---- Matériaux partagés
  const asphaltCache = new Map();
  const pav = pavingTexture();
  const sidewalkMat = new THREE.MeshStandardMaterial({ map: pav, roughness: 0.95 });
  const curbMatBase = new THREE.MeshStandardMaterial({ color: 0xcfcac0, roughness: 0.8 });
  const zebra = zebraTexture();
  const zebraMat = new THREE.MeshStandardMaterial({ map: zebra, transparent: true, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -3 });
  const chevron = chevronTexture();
  const segParts = new Map(), density = new Map();

  const plane = (w, l, mat, y) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l), mat); m.rotation.x = -Math.PI / 2; m.position.y = y; m.receiveShadow = true; return m; };

  segs.forEach((g, gi) => {
    const { s, f, W } = g;
    const M = s.geometry.median_m || 0, SW = s.geometry.sidewalk_m || SIDEWALK, cw = (W - M) / 2;
    g.M = M; g.SW = SW; g.cw = cw;
    const grp = new THREE.Group(); grp.position.set(f.mx, 0, f.mz); grp.rotation.y = f.rot;
    // chaussée (une seule, ou deux chaussées à sens unique + terre-plein central)
    const roadMeshes = [];
    const lanesPer = M > 0 ? g.lanes / 2 : g.lanes;
    const key = `${lanesPer}-${g.laneW}-${M > 0}`;
    if (!asphaltCache.has(key)) asphaltCache.set(key, asphaltTexture(lanesPer, g.laneW, M > 0));
    (M > 0 ? [-1, 1] : [0]).forEach(side => {
      const at = asphaltCache.get(key).clone(); at.needsUpdate = true; at.repeat.set(1, f.L / 24); at.userData.shared = false;
      const rm = plane(M > 0 ? cw : W, f.L + 0.5, new THREE.MeshStandardMaterial({ map: at, roughness: 0.9 }), 0.06);
      rm.position.x = side * (M / 2 + cw / 2);
      rm.userData.pick = { type: 'segment', id: s.segment_id };
      grp.add(rm); roadMeshes.push(rm);
    });
    const roadMesh = roadMeshes[0];
    if (M > 0) { // terre-plein central piéton (promenade)
      const med = new THREE.Mesh(new THREE.BoxGeometry(M - 0.6, 0.18, f.L), sidewalkMat);
      med.geometry.attributes.uv.array.forEach((v, i, arr) => { arr[i] = i % 2 ? v * f.L / 1.6 : v * (M - 0.6) / 1.6; });
      med.position.y = 0.09; med.receiveShadow = true; grp.add(med);
      [-1, 1].forEach(side => { const c = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.22, f.L), curbMatBase); c.position.set(side * (M / 2 - 0.15), 0.11, 0); c.receiveShadow = true; grp.add(c); });
    }
    // trottoirs + bordures, interrompus aux carrefours
    const pieces = []; let a = -f.L / 2;
    const gaps = inter.filter(it => it.seg === gi).map(it => it.t * f.L - f.L / 2)
      .concat(inter.filter(it => it.seg === gi + 1).map(() => f.L / 2));
    gaps.sort((x, y) => x - y).forEach(c => { const lo = c - (CROSS_W / 2 + 0.6); if (lo > a) pieces.push([a, lo]); a = Math.max(a, c + CROSS_W / 2 + 0.6); });
    if (gi > 0 && inter.some(it => it.seg === gi && it.t === 0)) { /* déjà géré */ }
    if (a < f.L / 2) pieces.push([a, f.L / 2]);
    const curbTop = new THREE.MeshStandardMaterial({ color: 0xcfcac0, emissive: 0x000000, roughness: 0.7 });
    [-1, 1].forEach(side => pieces.forEach(([p0, p1]) => {
      const len = p1 - p0; if (len < 1) return;
      const cz = (p0 + p1) / 2;
      const sw = new THREE.Mesh(new THREE.BoxGeometry(SW, 0.16, len), sidewalkMat);
      sw.geometry.attributes.uv.array.forEach((v, i, arr) => { arr[i] = i % 2 ? v * len / 1.6 : v * SW / 1.6; });
      sw.position.set(side * (W / 2 + 0.3 + SW / 2), 0.08, cz); sw.receiveShadow = true;
      const curb = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, len), curbMatBase);
      curb.position.set(side * (W / 2 + 0.15), 0.1, cz); curb.receiveShadow = true; curb.castShadow = true;
      const top = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.03, len), curbTop);
      top.position.set(side * (W / 2 + 0.15), 0.215, cz);
      grp.add(sw, curb, top);
    }));
    // bande de sélection lumineuse le long des bordures
    const glowMat = new THREE.MeshBasicMaterial({ color: 0x4fb3ff, transparent: true, opacity: 0, depthWrite: false });
    [-1, 1].forEach(side => { const gl = plane(0.5, f.L, glowMat, 0.075); gl.position.x = side * (W / 2 - 0.35); grp.add(gl); });
    // surcouche de densité de trafic (une par sens, chevrons animés)
    const dens = [];
    [1, -1].forEach(dir => {
      const t = chevron.clone(); t.needsUpdate = true; t.repeat.set(1, f.L / 9); t.userData.shared = false;
      const m = new THREE.MeshBasicMaterial({ map: t, color: 0x3ecf8e, transparent: true, opacity: 0.55, depthWrite: false });
      const p = plane(M > 0 ? cw - 0.6 : W / 2 - 0.6, f.L, m, 0.1);
      // circulation à droite : le sens +1 roule sur le côté droit (= x local négatif), vers +z local
      p.position.x = -dir * (M > 0 ? M / 2 + cw / 2 : W / 4);
      p.rotation.z = dir > 0 ? Math.PI : 0;
      p.visible = false; grp.add(p);
      dens.push({ mesh: p, tex: t, dir });
    });
    density.set(s.segment_id, dens);
    road.add(grp);
    segParts.set(s.segment_id, { grp, roadMesh, roadMeshes, curbTop, glowMat, frame: f });

    // panneau de limitation de vitesse au début du segment (côté droit)
    const spd = s.meta?.speed_limit_kmh;
    if (spd) {
      const px = f.ax + f.dx * 14 + f.rx * (W / 2 + 1.0), pz = f.az + f.dz * 14 + f.rz * (W / 2 + 1.0);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 8), new THREE.MeshStandardMaterial({ color: 0x9aa3ab, metalness: 0.6, roughness: 0.4 }));
      pole.position.set(px, 1.3, pz); pole.castShadow = true;
      const sign = new THREE.Mesh(new THREE.CircleGeometry(0.42, 28), new THREE.MeshStandardMaterial({ map: signTexture(spd), side: THREE.DoubleSide }));
      sign.position.set(px, 2.5, pz); sign.rotation.y = f.rot + Math.PI;
      road.add(pole, sign);
    }
  });

  // ---- Jonctions de chaussée + carrefours
  inter.forEach(it => {
    const rot = Math.atan2(it.dx, it.dz);
    if (OSM) {
      const g = segs[it.seg], cgrp = new THREE.Group(); cgrp.position.set(it.x, 0, it.z); cgrp.rotation.y = rot;
      [-1, 1].forEach(side => { const zm = plane(g.cw || W0, 4, zebraMat, 0.09); zm.position.set(side * (g.M / 2 + g.cw / 2), 0.09, 0); cgrp.add(zm); });
      road.add(cgrp);
      it.lights = [];
      addLights(it, rot, true);
      return;
    }
    const jx = new THREE.Mesh(new THREE.CircleGeometry(W0 / 2 + 0.3, 36), new THREE.MeshStandardMaterial({ color: 0x3c3f44, roughness: 0.92 }));
    jx.rotation.x = -Math.PI / 2; jx.position.set(it.x, 0.058, it.z); jx.receiveShadow = true; road.add(jx);
    const cgrp = new THREE.Group(); cgrp.position.set(it.x, 0, it.z); cgrp.rotation.y = rot;
    const crossKey = '2-3.5'; if (!asphaltCache.has(crossKey)) asphaltCache.set(crossKey, asphaltTexture(2, 3.5));
    [-1, 1].forEach(side => {
      const len = 130;
      const t = asphaltCache.get(crossKey).clone(); t.needsUpdate = true; t.repeat.set(1, len / 24); t.userData.shared = false;
      const cr = plane(CROSS_W, len, new THREE.MeshStandardMaterial({ map: t, roughness: 0.9 }), 0.055);
      cr.rotation.z = Math.PI / 2; cr.position.x = side * (W0 / 2 + len / 2); cgrp.add(cr);
      [-1, 1].forEach(e => {
        const sw = new THREE.Mesh(new THREE.BoxGeometry(len - SIDEWALK, 0.16, 2.6), sidewalkMat);
        sw.position.set(side * (W0 / 2 + SIDEWALK + (len - SIDEWALK) / 2), 0.08, e * (CROSS_W / 2 + 1.3)); sw.receiveShadow = true; cgrp.add(sw);
      });
      // passage piéton sur la rue transversale
      const zc = plane(CROSS_W, 3.2, zebraMat, 0.08); zc.rotation.z = Math.PI / 2; zc.position.x = side * (W0 / 2 + SIDEWALK + 2); cgrp.add(zc);
      // passages piétons sur le boulevard
      const zm = plane(W0, 4, zebraMat, 0.09); zm.position.z = side * (CROSS_W / 2 + 3); cgrp.add(zm);
    });
    road.add(cgrp);
    it.lights = [];
    addLights(it, rot, false);
  });

  // feux tricolores : un par sens, côté droit, avant le carrefour
  function addLights(it, rot, mainOnly) {
    const lampGeo = new THREE.SphereGeometry(0.13, 12, 8);
    const mkLight = (along, lat, facing, axis) => {
      const g = new THREE.Group();
      const poleM = new THREE.MeshStandardMaterial({ color: 0x3b4148, metalness: 0.6, roughness: 0.5 });
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 4.8, 8), poleM); pole.position.y = 2.4; pole.castShadow = true;
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 4.2), poleM); arm.position.set(0, 4.7, 0); arm.rotation.y = Math.PI / 2;
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.38, 1.05, 0.32), new THREE.MeshStandardMaterial({ color: 0x15181b, roughness: 0.6 }));
      head.position.set(-2.0, 4.2, 0); head.castShadow = true;
      g.add(pole, arm, head);
      const mats = ['#ff3b30', '#ffb020', '#2ee06a'].map((c, i) => {
        const m = new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.05 });
        const l = new THREE.Mesh(lampGeo, m); l.position.set(-2.0, 4.52 - i * 0.32, 0.17); g.add(l); return m;
      });
      g.position.set(it.x + it.dx * along + it.rx * lat, 0.16, it.z + it.dz * along + it.rz * lat);
      g.rotation.y = facing;
      city.add(g);
      it.lights.push({ mats, axis });
    };
    // axe principal (sens + et sens −), axe secondaire
    const along0 = mainOnly ? 6 : CROSS_W / 2 + 5.5;
    mkLight(-along0, W0 / 2 + 0.9, rot + Math.PI, 'main');
    mkLight(along0, -(W0 / 2 + 0.9), rot, 'main');
    if (mainOnly) return;
    mkLight(CROSS_W / 2 + 1.2, W0 / 2 + 5.5, rot - Math.PI / 2, 'cross');
    mkLight(-(CROSS_W / 2 + 1.2), -(W0 / 2 + 5.5), rot + Math.PI / 2, 'cross');
  }

  // ---- Bâtiments par zone
  const styles = { house: [], apt: [], warehouse: [] };
  const tanks = [];
  const lots = (gi, side, cfg) => {
    const g = segs[gi], f = g.f; let along = 6 + R() * 6;
    while (along < f.L - 6) {
      const w = cfg.w[0] + R() * (cfg.w[1] - cfg.w[0]);
      const d = cfg.d[0] + R() * (cfg.d[1] - cfg.d[0]);
      const c = along + w / 2;
      if (c + w / 2 > f.L - 4) break;
      const setback = g.W / 2 + 0.3 + SIDEWALK + cfg.setback + d / 2 + (cfg.row || 0);
      const x = f.ax + f.dx * c + f.rx * setback * side, z = f.az + f.dz * c + f.rz * setback * side;
      if (!alongInterGap(gi, c, CROSS_W / 2 + w / 2 + 2.5) && !nearPts(x, z, ctx.sensors, 6) && R() > (cfg.skip || 0)) {
        const floors = cfg.floors[0] + Math.floor(R() * (cfg.floors[1] - cfg.floors[0] + 1));
        const h = floors * 3.2 + (cfg.style === 'warehouse' ? 0 : 0.6);
        const tints = cfg.tints;
        const geo = buildingBox(w, h, d, tints[Math.floor(R() * tints.length)], cfg.roof);
        geo.rotateY(f.rot); geo.translate(x, 0, z);
        styles[cfg.style].push(geo);
        if (cfg.style !== 'warehouse') {
          const n = 1 + Math.floor(R() * 3);
          for (let k = 0; k < n; k++) tanks.push([x + (R() - 0.5) * w * 0.6, h, z + (R() - 0.5) * d * 0.6]);
        }
      }
      along += w + cfg.gap[0] + R() * (cfg.gap[1] - cfg.gap[0]);
    }
  };
  if (!OSM) segs.forEach((g, gi) => {
    const zone = gi === 0 ? 'suburb' : gi === 1 ? 'center' : 'periurban';
    [-1, 1].forEach(side => {
      if (zone === 'center') {
        lots(gi, side, { style: 'apt', w: [13, 22], d: [13, 17], gap: [0.5, 2.5], setback: 0.6, floors: [3, 7], tints: [0xf1e7d2, 0xe9dcc2, 0xf3eee4, 0xe8d5bd], roof: 0xcfc6b5 });
        lots(gi, side, { style: 'apt', w: [16, 26], d: [14, 20], gap: [4, 10], setback: 0.6, row: 24, floors: [5, 10], tints: [0xece2cf, 0xf2ece0, 0xe2d2b8], roof: 0xc8bfae });
      } else if (zone === 'suburb') {
        lots(gi, side, { style: 'house', w: [9, 14], d: [9, 13], gap: [3, 8], setback: 4, floors: [1, 3], tints: [0xffffff, 0xfbf8f1, 0xf5efe3], roof: 0xe7e1d4, skip: 0.08 });
        lots(gi, side, { style: 'house', w: [9, 13], d: [9, 12], gap: [5, 12], setback: 4, row: 20, floors: [1, 2], tints: [0xffffff, 0xf6f1e6], roof: 0xe3ddd0, skip: 0.2 });
      } else if (side > 0) {
        lots(gi, side, { style: 'warehouse', w: [26, 42], d: [22, 32], gap: [14, 30], setback: 16, floors: [2, 3], tints: [0xd9dde0, 0xc9ced2, 0xdfd8ca], roof: 0x9ea5aa });
      }
    });
  });
  const facades = { house: facadeTexture('house'), apt: facadeTexture('apt'), warehouse: facadeTexture('warehouse') };
  Object.entries(styles).forEach(([k, arr]) => {
    if (!arr.length) return;
    const geo = mergeGeometries(arr, false); arr.forEach(a => a.dispose());
    const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: facades[k], vertexColors: true, roughness: 0.85 }));
    m.castShadow = true; m.receiveShadow = true; city.add(m);
  });
  if (tanks.length) {
    const tm = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.45, 0.45, 1.1, 12), new THREE.MeshStandardMaterial({ color: 0xe8e8e4, roughness: 0.5 }), tanks.length);
    const mm = new THREE.Matrix4();
    tanks.forEach((p, i) => { mm.makeTranslation(p[0], p[1] + 0.55, p[2]); tm.setMatrixAt(i, mm); });
    tm.castShadow = true; city.add(tm);
  }

  // ---- Végétation et mobilier urbain
  const M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), V = new THREE.Vector3(), Sc = new THREE.Vector3(), C = new THREE.Color();
  const palms = [], trees = [], olives = [], lights = [];
  const avoid = (x, z) => nearInter(x, z, CROSS_W / 2 + 6) || nearPts(x, z, ctx.sensors, 4) || nearPts(x, z, ctx.gateways || [], 4);
  segs.forEach((g, gi) => {
    const f = g.f;
    // candélabres des deux côtés, tous les 32 m
    for (let a = 8; a < f.L - 4; a += 32) [-1, 1].forEach(side => {
      const off = g.W / 2 + 0.7, along = a + (side > 0 ? 0 : 16);
      const x = f.ax + f.dx * along + f.rx * off * side, z = f.az + f.dz * along + f.rz * off * side;
      if (!avoid(x, z)) lights.push({ x, z, rot: f.rot + (side > 0 ? -Math.PI / 2 : Math.PI / 2) });
    });
    // terre-plein central (Bourguiba) : double rangée de ficus + candélabres centraux
    if (OSM && g.M > 0) {
      for (let a = 6; a < f.L - 4; a += 10) [-1, 1].forEach(side => {
        const off = g.M / 2 - 3.2, along = a + (side > 0 ? 5 : 0);
        const x = f.ax + f.dx * along + f.rx * off * side, z = f.az + f.dz * along + f.rz * off * side;
        if (!nearPts(x, z, ctx.landmarkPts || [], 9)) trees.push([x, z, 1.25 + R() * 0.45, 0.18]);
      });
      for (let a = 15; a < f.L - 4; a += 30) [-1, 1].forEach(side => {
        const x = f.ax + f.dx * a, z = f.az + f.dz * a;
        if (!nearPts(x, z, ctx.landmarkPts || [], 9)) lights.push({ x, z, y: 0.18, rot: f.rot + (side > 0 ? -Math.PI / 2 : Math.PI / 2) });
      });
    }
    // arbres d'alignement : palmiers (centre), arbres (entrée) — ficus sur trottoirs en ville réelle
    if (gi < 2 || OSM) for (let a = 16; a < f.L - 4; a += 16) [-1, 1].forEach(side => {
      const off = g.W / 2 + 0.3 + (g.SW || SIDEWALK) - 0.8, along = a + (side > 0 ? 8 : 0);
      const x = f.ax + f.dx * along + f.rx * off * side, z = f.az + f.dz * along + f.rz * off * side;
      if (!avoid(x, z) && !lights.some(l => Math.hypot(l.x - x, l.z - z) < 4)) (gi === 1 && !OSM ? palms : trees).push([x, z, 0.85 + R() * 0.35, 0.16]);
    });
    // oliveraie côté gauche de la sortie sud + champs
    if (gi === 2 && !OSM) {
      for (let a = 10; a < f.L - 10; a += 8) for (let off = 18; off < (ctx.compact ? 40 : 150); off += 8) {
        const x = f.ax + f.dx * (a + R() * 1.5) - f.rx * off, z = f.az + f.dz * (a + R() * 1.5) - f.rz * off;
        if (!avoid(x, z) && R() > 0.06) olives.push([x, z, 0.8 + R() * 0.4]);
      }
      if (!ctx.compact) {
      const field = plane(f.L * 0.8, 140, new THREE.MeshStandardMaterial({ map: fieldTexture(), roughness: 1 }), 0.02);
      field.material.map.repeat.set(f.L / 60, 3);
      field.rotation.z = Math.atan2(-f.dz, f.dx);
      const off = g.W / 2 + 120;
      field.position.set(f.mx + f.rx * off, 0.02, f.mz + f.rz * off); city.add(field);
      }
    }
  });
  // arbres épars en arrière-plan
  for (let i = 0; i < (ctx.compact || OSM ? 0 : 700); i++) {
    const at = ctx.pathAt(R() * ctx.path.length), side = R() < 0.5 ? -1 : 1, off = 60 + Math.pow(R(), 1.3) * 380;
    const x = at.x - at.dz * off * side + (R() - 0.5) * 30, z = at.z + at.dx * off * side + (R() - 0.5) * 30;
    if (ctx.distToNetwork(x, z) > 55) trees.push([x, z, 0.8 + R() * 0.8]);
  }
  const inst = (geo, mat, list, fn) => {
    if (!list.length) return null;
    const m = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((p, i) => { fn(p, i, m); m.setMatrixAt(i, M4); });
    m.castShadow = true; m.receiveShadow = false; city.add(m); return m;
  };
  // arbres feuillus (tronc + houppier)
  inst(new THREE.CylinderGeometry(0.16, 0.26, 2.8, 6), new THREE.MeshStandardMaterial({ color: 0x5a4632, roughness: 1 }), trees,
    (p) => { Sc.setScalar(p[2]); V.set(p[0], 1.4 * p[2] + (p[3] || 0), p[1]); M4.compose(V, Q.identity(), Sc); });
  const crowns = inst(new THREE.IcosahedronGeometry(2.3, 1), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true }), trees,
    (p, i, m) => { Sc.set(p[2], p[2] * 0.85, p[2]); V.set(p[0], 3.8 * p[2] + (p[3] || 0), p[1]); M4.compose(V, Q.setFromEuler(new THREE.Euler(0, i, 0)), Sc); C.setHSL(0.22 + (i % 7) * 0.012, 0.38, 0.27 + (i % 5) * 0.025); m.setColorAt(i, C); });
  // palmiers : tronc + couronne de palmes
  const frondParts = [];
  for (let k = 0; k < 9; k++) { const fr = new THREE.BoxGeometry(0.5, 0.06, 3.2); fr.translate(0, 0, 1.5); fr.rotateX(0.55); fr.rotateY(k / 9 * Math.PI * 2); frondParts.push(stripUv(fr)); }
  const frondGeo = mergeGeometries(frondParts);
  inst(new THREE.CylinderGeometry(0.17, 0.26, 7, 7), new THREE.MeshStandardMaterial({ color: 0x8a6f4f, roughness: 1 }), palms,
    (p) => { Sc.setScalar(p[2]); V.set(p[0], 3.5 * p[2], p[1]); M4.compose(V, Q.identity(), Sc); });
  inst(frondGeo, new THREE.MeshStandardMaterial({ color: 0x4f7a32, roughness: 0.85, side: THREE.DoubleSide }), palms,
    (p, i) => { Sc.setScalar(p[2]); V.set(p[0], 7 * p[2], p[1]); M4.compose(V, Q.setFromEuler(new THREE.Euler(0, i * 0.7, 0)), Sc); });
  // oliviers
  inst(new THREE.CylinderGeometry(0.14, 0.22, 1.4, 6), new THREE.MeshStandardMaterial({ color: 0x5e5040, roughness: 1 }), olives,
    (p) => { Sc.setScalar(p[2]); V.set(p[0], 0.7 * p[2], p[1]); M4.compose(V, Q.identity(), Sc); });
  inst(new THREE.IcosahedronGeometry(1.6, 1), new THREE.MeshStandardMaterial({ color: 0x7d8b62, roughness: 0.95, flatShading: true }), olives,
    (p, i) => { Sc.set(p[2] * 1.1, p[2] * 0.75, p[2] * 1.1); V.set(p[0], 2.0 * p[2], p[1]); M4.compose(V, Q.setFromEuler(new THREE.Euler(0, i, 0)), Sc); });
  // candélabres : mât + crosse + luminaire
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x8d969e, metalness: 0.7, roughness: 0.35 });
  inst(new THREE.CylinderGeometry(0.08, 0.13, 9, 8), poleMat, lights, (l) => { V.set(l.x, 4.5 + (l.y || 0), l.z); M4.compose(V, Q.identity(), Sc.set(1, 1, 1)); });
  inst(new THREE.BoxGeometry(2.4, 0.09, 0.09), poleMat, lights, (l) => { V.set(l.x, 8.9, l.z); Q.setFromEuler(new THREE.Euler(0, l.rot, 0)); const off = new THREE.Vector3(1.15, 0, 0).applyQuaternion(Q); V.add(off); M4.compose(V, Q, Sc.set(1, 1, 1)); });
  inst(new THREE.BoxGeometry(0.7, 0.16, 0.34), new THREE.MeshStandardMaterial({ color: 0xfff4cf, emissive: 0xffeab0, emissiveIntensity: 0.6 }), lights,
    (l) => { V.set(l.x, 8.82, l.z); Q.setFromEuler(new THREE.Euler(0, l.rot, 0)); const off = new THREE.Vector3(2.25, 0, 0).applyQuaternion(Q); V.add(off); M4.compose(V, Q, Sc.set(1, 1, 1)); });

  // abri de bus (zone centrale)
  const sB = segs[1];
  if (sB) {
    const f = sB.f, along = f.L * 0.3, off = sB.W / 2 + 0.3 + (sB.SW || SIDEWALK) - 0.9;
    const g = new THREE.Group();
    const glass = new THREE.MeshStandardMaterial({ color: 0xaed3e6, transparent: true, opacity: 0.35, roughness: 0.1, metalness: 0.2 });
    const frame = new THREE.MeshStandardMaterial({ color: 0x2b5d8a, metalness: 0.5, roughness: 0.4 });
    const roof = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.12, 1.6), frame); roof.position.y = 2.5;
    const back = new THREE.Mesh(new THREE.BoxGeometry(4, 2.2, 0.05), glass); back.position.set(0, 1.25, 0.75);
    const bench = new THREE.Mesh(new THREE.BoxGeometry(3, 0.1, 0.45), frame); bench.position.set(0, 0.5, 0.45);
    [-2, 2].forEach(x => { const p = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.5, 0.08), frame); p.position.set(x, 1.25, 0.75); g.add(p); });
    g.add(roof, back, bench); g.traverse(o => { if (o.isMesh) o.castShadow = true; });
    g.position.set(f.ax + f.dx * along + f.rx * off, 0.16, f.az + f.dz * along + f.rz * off); g.rotation.y = f.rot + Math.PI / 2;
    city.add(g);
  }
  // voitures stationnées dans les rues transversales
  const parkCols = [0xf4f4f4, 0x1d1f22, 0x8d99a6, 0xb3202a, 0x1f4e8c, 0xd9d4c5];
  if (!OSM) inter.forEach((it, k) => [-1, 1].forEach(side => {
    for (let n = 0; n < 4; n++) {
      if (R() < 0.35) continue;
      const along = W0 / 2 + SIDEWALK + 14 + n * 6.5;
      const v = new THREE.Mesh(vehicleGeometry('car', parkCols[(k + n) % parkCols.length]), VEHICLE_MAT);
      const lat = CROSS_W / 2 - 1.1;
      v.position.set(it.x + it.rx * along * side + it.dx * lat, 0.06, it.z + it.rz * along * side + it.dz * lat);
      v.rotation.y = Math.atan2(it.rx * side, it.rz * side); v.castShadow = true;
      city.add(v);
    }
  }));

  // ---- Ville réelle (OpenStreetMap) : sol urbain, rues, bâtiments extrudés, monuments
  const landmarks = [];
  if (OSM) {
    const toL = (p) => ctx.toLocal(p[0], p[1]);
    const ctr = segs.reduce((a, g) => [a[0] + g.f.mx / segs.length, a[1] + g.f.mz / segs.length], [0, 0]);
    // sol urbain (dalles grises) autour du centre-ville
    { const c = canvas(256, 256), x = c.getContext('2d'); noise(x, 256, 256, [168, 164, 156], 16);
      const t = tex(c, { repeat: true }); t.repeat.set(300, 300);
      const gnd = plane(1700, 1300, new THREE.MeshStandardMaterial({ map: t, roughness: 1 }), 0.01);
      gnd.rotation.z = Math.atan2(-segs[0].f.dz, segs[0].f.dx); gnd.position.set(ctr[0], 0.01, ctr[1]); city.add(gnd); }
    // rues réelles (rubans)
    const rp = [], rc = [];
    const cAsph = new THREE.Color(0x404348), cPed = new THREE.Color(0xc2b9a8);
    OSM.streets.forEach(st => {
      const P = st.pts.map(toL); if (P.every(q => Math.hypot(q[0] - ctr[0], q[1] - ctr[1]) > 700)) return;
      const w = (st.width || 7) / 2, col = st.type === 'pedestrian' ? cPed : cAsph, y = st.type === 'pedestrian' ? 0.045 : 0.035;
      for (let i = 1; i < P.length; i++) {
        const [ax, az] = P[i - 1], [bx, bz] = P[i], L = Math.hypot(bx - ax, bz - az) || 1, nx = -(bz - az) / L * w, nz = (bx - ax) / L * w;
        const q = [[ax + nx, az + nz], [ax - nx, az - nz], [bx - nx, bz - nz], [bx + nx, bz + nz]];
        [[0, 1, 2], [0, 2, 3]].forEach(tri => tri.forEach(k => { rp.push(q[k][0], y, q[k][1]); rc.push(col.r, col.g, col.b); }));
      }
    });
    if (rp.length) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(rp, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(rc, 3)); g.computeVertexNormals();
      const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide })); m.receiveShadow = true; city.add(m);
    }
    // bâtiments : extrusion des empreintes OSM à leur hauteur (tag height / niveaux / estimation)
    const walls = { p: [], n: [], u: [], c: [] }, caps = { p: [], n: [], u: [], c: [] };
    const tints = [0xf4efe6, 0xefe6d6, 0xf7f3ec, 0xe9dfcc, 0xf2ead9, 0xece4d8];
    const named = /Théâtre Municipal|Cathédrale Saint|Hôtel du Lac|Africa|Bab El Bhar|Marché Central|Cathédrale Grecque/;
    OSM.buildings.forEach((b, bi) => {
      let P = b.pts.map(toL);
      if (P.length > 3 && Math.hypot(P[0][0] - P[P.length - 1][0], P[0][1] - P[P.length - 1][1]) < 0.01) P = P.slice(0, -1);
      if (P.length < 3) return;
      const cx = P.reduce((a, q) => a + q[0], 0) / P.length, cz = P.reduce((a, q) => a + q[1], 0) / P.length;
      if (ctx.distToNetwork(cx, cz) < W0 / 2 + 4) return;
      let geo;
      try { geo = new THREE.ExtrudeGeometry(new THREE.Shape(P.map(q => new THREE.Vector2(q[0], -q[1]))), { depth: b.h, bevelEnabled: false }); } catch { return; }
      geo.rotateX(-Math.PI / 2);
      const col = new THREE.Color(b.kind === 'landmark' ? 0xe3d2b0 : tints[bi % tints.length]);
      const pa = geo.attributes.position, na = geo.attributes.normal, ua = geo.attributes.uv;
      geo.groups.forEach(gr => {
        const T = gr.materialIndex === 0 ? caps : walls, k = gr.materialIndex === 0 ? 0.82 : 1;
        for (let i = gr.start; i < gr.start + gr.count; i++) {
          T.p.push(pa.getX(i), pa.getY(i), pa.getZ(i)); T.n.push(na.getX(i), na.getY(i), na.getZ(i));
          T.u.push(ua.getX(i), ua.getY(i)); T.c.push(col.r * k, col.g * k, col.b * k);
        }
      });
      geo.dispose();
      if (b.name && named.test(b.name)) landmarks.push({ name: b.name, x: cx, z: cz, h: b.h });
      if (b.kind !== 'landmark' && bi % 3 === 0) tanks.push([cx, b.h, cz]);
    });
    const mk = (T, mat) => {
      if (!T.p.length) return;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(T.p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(T.n, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(T.u, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(T.c, 3));
      const m = new THREE.Mesh(g, mat); m.castShadow = true; m.receiveShadow = true; city.add(m);
    };
    const fac = facadeTexture('apt').clone(); fac.needsUpdate = true; fac.repeat.set(1 / 3.2, -1 / 3.2);
    mk(walls, new THREE.MeshStandardMaterial({ map: fac, vertexColors: true, roughness: 0.85 }));
    mk(caps, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
    if (tanks.length) {
      const tm = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.45, 0.45, 1.1, 12), new THREE.MeshStandardMaterial({ color: 0xe8e8e4, roughness: 0.5 }), tanks.length);
      const mm = new THREE.Matrix4(); tanks.forEach((p, i) => { mm.makeTranslation(p[0], p[1] + 0.55, p[2]); tm.setMatrixAt(i, mm); }); city.add(tm);
    }
    // monuments de la place du 14 Janvier
    OSM.landmarks.forEach(l => {
      const [x, z] = toL([l.lat, l.lng]);
      if (/Horloge/i.test(l.name)) { city.add(clockTower(x, z, segs[0].f.rot)); landmarks.push({ name: "Tour de l'Horloge", x, z, h: 34 }); }
      else if (/Statue/i.test(l.name)) { city.add(statue(x, z, segs[0].f.rot)); landmarks.push({ name: 'Statue de Bourguiba', x, z, h: 9 }); }
    });
  }

  // ---- Cycle des feux
  const CYCLE = { green: 18, yellow: 3, red: 14 };
  const T = CYCLE.green + CYCLE.yellow + CYCLE.red;
  let clock = 0;
  const mainState = (it) => { const p = (clock + it.phase) % T; return p < CYCLE.green ? 'green' : p < CYCLE.green + CYCLE.yellow ? 'yellow' : 'red'; };
  const crossState = (it) => { const ms = mainState(it); if (ms !== 'red') return 'red'; const p = (clock + it.phase) % T - CYCLE.green - CYCLE.yellow; return p < CYCLE.red - 3 ? 'green' : 'yellow'; };
  const setLamps = (mats, st) => { const on = { red: 0, yellow: 1, green: 2 }[st]; mats.forEach((m, i) => { m.emissiveIntensity = i === on ? 2.2 : 0.04; }); };
  const update = (dt) => {
    clock += dt;
    inter.forEach(it => { const ms = mainState(it), cs = crossState(it); it.state = ms; it.lights.forEach(l => setLamps(l.mats, l.axis === 'main' ? ms : cs)); });
  };
  update(0);
  return { road, city, intersections: inter, update, segParts, density, landmarks };
}

// ---------------------------------------------------------------------------
// Monuments (géométrie simplifiée)
// ---------------------------------------------------------------------------
function clockFaceTexture() {
  const c = canvas(256, 256), g = c.getContext('2d');
  g.fillStyle = '#f4efe2'; g.fillRect(0, 0, 256, 256);
  g.fillStyle = '#fbfaf5'; g.beginPath(); g.arc(128, 128, 100, 0, 7); g.fill();
  g.strokeStyle = '#2a2a2a'; g.lineWidth = 6; g.stroke();
  for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2; g.beginPath(); g.moveTo(128 + Math.sin(a) * 80, 128 - Math.cos(a) * 80); g.lineTo(128 + Math.sin(a) * 92, 128 - Math.cos(a) * 92); g.lineWidth = 5; g.stroke(); }
  const now = new Date(), h = (now.getHours() % 12 + now.getMinutes() / 60) / 12 * Math.PI * 2, m = now.getMinutes() / 60 * Math.PI * 2;
  g.lineCap = 'round'; g.lineWidth = 9; g.beginPath(); g.moveTo(128, 128); g.lineTo(128 + Math.sin(h) * 50, 128 - Math.cos(h) * 50); g.stroke();
  g.lineWidth = 6; g.beginPath(); g.moveTo(128, 128); g.lineTo(128 + Math.sin(m) * 76, 128 - Math.cos(m) * 76); g.stroke();
  return tex(c);
}
function clockTower(x, z, rot) {
  const g = new THREE.Group();
  const stone = new THREE.MeshStandardMaterial({ color: 0xece6da, roughness: 0.8 });
  const steel = new THREE.MeshStandardMaterial({ color: 0x9aa4ad, metalness: 0.7, roughness: 0.3 });
  const base = new THREE.Mesh(new THREE.BoxGeometry(6, 1.2, 6), stone); base.position.y = 0.6;
  const shaft = new THREE.Mesh(new THREE.BoxGeometry(3.2, 24, 3.2), stone); shaft.position.y = 13.2;
  const ribs = new THREE.Mesh(new THREE.BoxGeometry(3.6, 24, 1.0), steel); ribs.position.y = 13.2;
  const ribs2 = ribs.clone(); ribs2.rotation.y = Math.PI / 2;
  const head = new THREE.Mesh(new THREE.BoxGeometry(4.4, 4.4, 4.4), stone); head.position.y = 27.4;
  const faceMat = new THREE.MeshStandardMaterial({ map: clockFaceTexture(), roughness: 0.6 });
  for (let k = 0; k < 4; k++) { const f = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 3.6), faceMat); f.position.y = 27.4; f.rotation.y = k * Math.PI / 2; f.translateZ(2.22); g.add(f); }
  const top = new THREE.Mesh(new THREE.ConeGeometry(3.4, 3.6, 4), steel); top.position.y = 31.4; top.rotation.y = Math.PI / 4;
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 4, 6), steel); mast.position.y = 35;
  g.add(base, shaft, ribs, ribs2, head, top, mast);
  g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  g.position.set(x, 0.18, z); g.rotation.y = rot;
  return g;
}
function statue(x, z, rot) {
  const g = new THREE.Group();
  const stone = new THREE.MeshStandardMaterial({ color: 0xd9d2c4, roughness: 0.8 });
  const bronze = new THREE.MeshStandardMaterial({ color: 0x5a4a32, metalness: 0.6, roughness: 0.45 });
  const ped = new THREE.Mesh(new THREE.BoxGeometry(3.2, 3.4, 5.5), stone); ped.position.y = 1.7;
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.3, 3.0), bronze); body.position.y = 4.6;
  const neck = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.4, 0.7), bronze); neck.position.set(0, 5.6, 1.4); neck.rotation.x = -0.5;
  const headH = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.6, 1.0), bronze); headH.position.set(0, 6.3, 1.9);
  [[-0.4, 1.1], [0.4, 1.1], [-0.4, -1.1], [0.4, -1.1]].forEach(([lx, lz]) => { const l = new THREE.Mesh(new THREE.BoxGeometry(0.25, 1.3, 0.25), bronze); l.position.set(lx, 3.95, lz); g.add(l); });
  const rider = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.4, 1.5, 8), bronze); rider.position.set(0, 5.9, -0.2);
  const rHead = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), bronze); rHead.position.set(0, 6.9, -0.2);
  g.add(ped, body, neck, headH, rider, rHead);
  g.traverse(o => { if (o.isMesh) o.castShadow = true; });
  g.position.set(x, 0.18, z); g.rotation.y = rot;
  return g;
}
