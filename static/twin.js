/* SmartRoad Twin — Poste de commande du jumeau numérique (Three.js r160, module ES)
 *
 * - Scène 3D géoréférencée (projection locale en mètres, même repère que le backend)
 * - Chaussée texturée, marquages, accotements, environnement (ciel, végétation, éclairage)
 * - Défauts positionnés par chaînage/décalage (nids-de-poule, fissures, faïençage)
 * - Capteurs IoT animés en temps réel (WebSocket), trafic simulé piloté par la télémétrie
 * - Carte d'état (PCI) en surcouche, sélection/inspecteur, vol caméra, parcours virtuel
 * - Relecture temporelle (time-travel), projection Monte-Carlo et stratégies (LCC)
 * - Carte 2D Leaflet synchronisée sur le même état backend
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { buildCity, vehicleGeometry, VEHICLE_MAT, VEHICLE_SPECS, groundTexture as cityGround, rng } from './twin-city.js?v=7';

// ---------------------------------------------------------------------------
// Utilitaires
// ---------------------------------------------------------------------------
// Les éléments optionnels retirés de la page renvoient un élément détaché (pas d'erreur).
const $ = (id) => document.getElementById(id) || document.createElement('div');
const has = (id) => !!document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (v, d = 1) => (v == null || isNaN(v)) ? '—' : Number(v).toFixed(d);
const fmtInt = (v) => (v == null || isNaN(v)) ? '—' : Math.round(v).toLocaleString('fr-FR');
const fmtDate = (iso) => { if (!iso) return '—'; const d = new Date(iso); return isNaN(d) ? iso : d.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }); };
const ago = (iso) => {
  if (!iso) return '—';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `il y a ${Math.round(s)} s`;
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  return `il y a ${Math.round(s / 86400)} j`;
};
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

const SEV_COLOR = { high: '#ef6b4f', medium: '#e9c547', low: '#3ecf8e' };
const CLASS_LABEL = { D00: 'Fissure longitudinale', D10: 'Fissure transversale', D20: 'Fissuration en faïençage', D40: 'Nid-de-poule' };
const SEV_LABEL = { high: 'Haute', medium: 'Moyenne', low: 'Faible' };
const STATUS_LABEL = { confirmed: 'Confirmé', pending: 'IA — en attente', repaired: 'Réparé', rejected: 'Rejeté' };
const SENSOR_COLOR = { live: '#3ecf8e', stale: '#e9c547', offline: '#ef6b4f' };
const PRIORITY_BADGE = { critique: 'bad', haute: 'bad', moyenne: 'warn', basse: 'good' };

function defectColor(d) {
  const st = d.status_at || d.status;
  if (st === 'pending') return '#4fb3ff';
  if (st === 'repaired') return '#8a96a3';
  return SEV_COLOR[d.severity] || '#e9c547';
}
function pciColor(p) {
  // rampe continue rouge → orange → jaune → vert
  const stops = [[0, [155, 35, 53]], [25, [239, 107, 79]], [45, [242, 155, 69]], [62, [233, 197, 71]], [78, [143, 211, 107]], [100, [62, 207, 142]]];
  for (let i = 1; i < stops.length; i++) {
    if (p <= stops[i][0]) {
      const [a, ca] = stops[i - 1], [b, cb] = stops[i];
      const t = (p - a) / (b - a);
      return `rgb(${ca.map((c, k) => Math.round(lerp(c, cb[k], t))).join(',')})`;
    }
  }
  return 'rgb(62,207,142)';
}

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  const tok = localStorage.getItem('srt_token');
  if (tok) headers.Authorization = 'Bearer ' + tok;
  const res = await fetch(path, { ...opts, headers });
  if (!res.ok) {
    let msg = res.statusText;
    try { const j = await res.json(); msg = j.detail || msg; } catch { /* noop */ }
    if (res.status === 403) msg += ' — connectez-vous avec un compte opérateur ou gestionnaire.';
    throw new Error(msg);
  }
  return res.json();
}

// ---------------------------------------------------------------------------
// État applicatif
// ---------------------------------------------------------------------------
const S = {
  started: false,
  visible: false,
  network: null,
  state: null,          // état détaillé du segment sélectionné
  selectedSeg: null,
  selection: null,      // {type:'defect'|'sensor'|'segment', id}
  mode: 'live',         // live | replay
  replayAt: null,
  timeline: null,
  forecast: null,
  scenario: null,
  events: [],
  evScope: 'all',
  layers: { defects: true, sensors: true, traffic: true, density: false, heatmap: false, labels: true, environment: true },
  filters: { classes: new Set(['D40', 'D20', 'D00', 'D10']), severities: new Set(['high', 'medium', 'low']), status: '', severity: '' },
  futureScn: 'do_nothing', futureYears: 0, fcAll: null,
  lastSync: null,
  wsOpen: false,
};

// ---------------------------------------------------------------------------
// Textures procédurales
// ---------------------------------------------------------------------------
function noiseCanvas(w, h, base, spread, speck = 0) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const n = (Math.random() - 0.5) * spread;
    const s = speck && Math.random() < speck ? 40 : 0;
    img.data[i * 4] = clamp(base[0] + n + s, 0, 255);
    img.data[i * 4 + 1] = clamp(base[1] + n + s, 0, 255);
    img.data[i * 4 + 2] = clamp(base[2] + n + s, 0, 255);
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function asphaltTexture(lanes, laneW) {
  // 1 px = 1,5 cm ; tuile de 24 m de long
  const width = lanes * laneW;
  const pxPerM = 64;
  const W = Math.round(width * pxPerM), H = 24 * pxPerM;
  const c = noiseCanvas(W, H, [58, 61, 66], 26, 0.015);
  const ctx = c.getContext('2d');
  // traces de roues (légèrement plus claires/polies)
  ctx.globalAlpha = 0.06; ctx.fillStyle = '#ffffff';
  for (let l = 0; l < lanes; l++) {
    const cx = (l + 0.5) * laneW * pxPerM;
    [-0.9, 0.9].forEach(o => ctx.fillRect(cx + o * pxPerM - 0.3 * pxPerM, 0, 0.6 * pxPerM, H));
  }
  // taches
  ctx.globalAlpha = 0.08; ctx.fillStyle = '#000';
  for (let i = 0; i < 30; i++) { ctx.beginPath(); ctx.ellipse(Math.random() * W, Math.random() * H, 10 + Math.random() * 40, 6 + Math.random() * 25, Math.random() * 3, 0, 7); ctx.fill(); }
  ctx.globalAlpha = 0.95; ctx.fillStyle = '#eceae2';
  // lignes de rive
  const edge = 0.15 * pxPerM, inset = 0.25 * pxPerM;
  ctx.fillRect(inset, 0, edge, H); ctx.fillRect(W - inset - edge, 0, edge, H);
  // axe discontinu (3 m / 3,5 m)
  for (let l = 1; l < lanes; l++) {
    const x = l * laneW * pxPerM - 0.06 * pxPerM;
    for (let y = 0; y < H; y += 6.5 * pxPerM) ctx.fillRect(x, y, 0.12 * pxPerM, 3 * pxPerM);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

function groundTexture() {
  const c = noiseCanvas(256, 256, [112, 121, 78], 30);
  const ctx = c.getContext('2d');
  ctx.globalAlpha = 0.18;
  for (let i = 0; i < 60; i++) {
    ctx.fillStyle = Math.random() < 0.5 ? '#8a7a55' : '#5d6b3c';
    ctx.beginPath(); ctx.arc(Math.random() * 256, Math.random() * 256, 4 + Math.random() * 18, 0, 7); ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(600, 600);
  tex.anisotropy = 8;
  return tex;
}

function alligatorTexture(seed = 1) {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const ctx = c.getContext('2d');
  let r = seed * 9301 + 49297;
  const rnd = () => ((r = (r * 9301 + 49297) % 233280) / 233280);
  ctx.strokeStyle = 'rgba(12,12,14,0.95)'; ctx.lineWidth = 2.2; ctx.lineCap = 'round';
  const pts = [];
  for (let i = 0; i < 46; i++) pts.push([24 + rnd() * 208, 24 + rnd() * 208]);
  pts.forEach(p => {
    const near = pts.map(q => [q, Math.hypot(q[0] - p[0], q[1] - p[1])]).sort((a, b) => a[1] - b[1]).slice(1, 4);
    near.forEach(([q]) => {
      ctx.beginPath(); ctx.moveTo(p[0], p[1]);
      const mx = (p[0] + q[0]) / 2 + (rnd() - 0.5) * 10, my = (p[1] + q[1]) / 2 + (rnd() - 0.5) * 10;
      ctx.quadraticCurveTo(mx, my, q[0], q[1]); ctx.stroke();
    });
  });
  const g = ctx.createRadialGradient(128, 128, 60, 128, 128, 128);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,1)');
  ctx.globalCompositeOperation = 'destination-out'; ctx.fillStyle = g; ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ---------------------------------------------------------------------------
// Scène Three.js
// ---------------------------------------------------------------------------
const G = {
  renderer: null, labelRenderer: null, scene: null, camera: null, controls: null,
  sun: null, sunDir: new THREE.Vector3(), clock: new THREE.Clock(),
  groups: {}, pickables: [], pinScalers: [], pulses: [], sensorObjs: new Map(), defectObjs: new Map(),
  segObjs: new Map(), vehicles: [], path: null, fly: null, drive: null, hover: null,
  raycaster: new THREE.Raycaster(), pointer: new THREE.Vector2(), asphalt: new Map(), allig: [],
};

function initScene() {
  const host = $('tw3d');
  const w = host.clientWidth || 900, h = host.clientHeight || 560;
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setSize(w, h);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.62;
  host.appendChild(renderer.domElement);

  const labelRenderer = new CSS2DRenderer();
  labelRenderer.setSize(w, h);
  labelRenderer.domElement.className = 'tw-labels';
  host.appendChild(labelRenderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0xc9d6df, 0.0011);
  const camera = new THREE.PerspectiveCamera(50, w / h, 0.3, 30000);
  camera.position.set(-300, 500, 600);

  // Ciel physique + soleil
  const sky = new Sky();
  sky.scale.setScalar(20000);
  const u = sky.material.uniforms;
  u.turbidity.value = 6; u.rayleigh.value = 1.4; u.mieCoefficient.value = 0.004; u.mieDirectionalG.value = 0.82;
  const phi = THREE.MathUtils.degToRad(90 - 38), theta = THREE.MathUtils.degToRad(215);
  G.sunDir.setFromSphericalCoords(1, phi, theta);
  u.sunPosition.value.copy(G.sunDir);
  scene.add(sky);

  scene.add(new THREE.HemisphereLight(0xdfeaf5, 0x5a5440, 1.1));
  const sun = new THREE.DirectionalLight(0xfff2dc, 2.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera; sc.left = -140; sc.right = 140; sc.top = 140; sc.bottom = -140; sc.near = 1; sc.far = 1200;
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.6;
  scene.add(sun); scene.add(sun.target);

  // Sol
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(12000, 12000), new THREE.MeshStandardMaterial({ map: cityGround(), roughness: 1 }));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; ground.name = 'ground';
  scene.add(ground);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI / 2 - 0.04; controls.minDistance = 4; controls.maxDistance = 4000;
  controls.screenSpacePanning = false; controls.zoomToCursor = true;

  Object.assign(G, { renderer, labelRenderer, scene, camera, controls, sun });
  ['road', 'defects', 'sensors', 'traffic', 'heatmap', 'environment', 'labels', 'future', 'iot'].forEach(k => { G.groups[k] = new THREE.Group(); G.groups[k].name = k; scene.add(G.groups[k]); });

  new ResizeObserver(() => resize()).observe(host);
  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('click', onClick);
  renderer.domElement.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; if (G.fly) G.fly = null; });
  loop();
}

function resize() {
  const host = $('tw3d'); if (!G.renderer || !host.clientWidth) return;
  const w = host.clientWidth, h = host.clientHeight;
  G.camera.aspect = w / h; G.camera.updateProjectionMatrix();
  G.renderer.setSize(w, h); G.labelRenderer.setSize(w, h);
}

function disposeGroup(g) {
  while (g.children.length) {
    const o = g.children.pop();
    o.traverse(n => {
      if (n.isCSS2DObject && n.element && n.element.parentNode) n.element.parentNode.removeChild(n.element);
      if (n.geometry && !n.geometry.userData?.shared) n.geometry.dispose();
      if (n.material) (Array.isArray(n.material) ? n.material : [n.material]).forEach(m => { if (m.userData?.shared) return; if (m.map && !m.map.userData?.shared) m.map.dispose(); m.dispose(); });
    });
  }
}

function label(html, cls = '') {
  const el = document.createElement('div');
  el.className = 'tw-lbl ' + cls; el.innerHTML = html;
  return new CSS2DObject(el);
}

// --- Construction du réseau routier -----------------------------------------
function segFrame(geom) {
  const [ax, az] = geom.start, [bx, bz] = geom.end;
  const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz) || 1;
  return { ax, az, bx, bz, dx: dx / L, dz: dz / L, L, mx: (ax + bx) / 2, mz: (az + bz) / 2, rot: Math.atan2(dx, dz), rx: -dz / L, rz: dx / L };
}

function buildRoad(net) {
  disposeGroup(G.groups.road); disposeGroup(G.groups.environment); disposeGroup(G.groups.heatmap); disposeGroup(G.groups.labels);
  G.segObjs.clear();
  const pathPts = [];
  net.segments.forEach((s, i) => { const f = segFrame(s.geometry); if (i === 0) pathPts.push([f.ax, f.az]); pathPts.push([f.bx, f.bz]); });
  G.path = buildPath(pathPts);
  const sensors = net.segments.flatMap(s => (s.sensors_geo || []).map(x => x.local));
  G.gateways = net.segments.map(s => gatewayPos(s));
  const toLocal = (lat, lng) => { const o = net.origin, kx = 111320 * Math.cos(o.lat * Math.PI / 180); return [(lng - o.lng) * kx, -(lat - o.lat) * 110574]; };
  const landmarkPts = (S.osm?.landmarks || []).map(l => toLocal(l.lat, l.lng));
  const city = buildCity(net, { segFrame, path: G.path, pathAt, sensors, gateways: G.gateways.map(g => [g.x, g.z]), distToNetwork: (x, z) => distToNetwork(x, z, net), osm: S.osm, toLocal, landmarkPts });
  G.city = city;
  G.groups.road.add(city.road);
  G.groups.environment.add(city.city);
  const pickRoad = [];
  net.segments.forEach(s => {
    const part = city.segParts.get(s.segment_id), f = part.frame, W = s.geometry.width_m;
    (part.roadMeshes || [part.roadMesh]).forEach(m => pickRoad.push(m));
    const lb = label(`<b>${esc(s.name)}</b><span>PCI ${fmt(s.pci, 0)} · ${esc(s.condition.label)}</span>`, 'seg');
    lb.position.set(f.mx + f.rx * (W / 2 + 12), 14, f.mz + f.rz * (W / 2 + 12));
    G.groups.labels.add(lb);
    G.segObjs.set(s.segment_id, { grp: part.grp, curbMat: part.curbTop, sel: { material: part.glowMat }, frame: f, road: part.roadMesh, seg: s, label: lb });
    buildHeatmap(s, f, W);
  });
  G.pickRoad = pickRoad;
  // repères réels (monuments, théâtre, cathédrale…)
  (city.landmarks || []).forEach(l => {
    const lb = label(`<b>${esc(l.name)}</b><span>OpenStreetMap</span>`, 'seg landmark');
    lb.position.set(l.x, (l.h || 15) + 6, l.z); G.groups.labels.add(lb);
  });
  updateNetworkVisuals(true);
  applyLayers();
}

function buildPath(pts) {
  const segs = []; let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
    const L = Math.hypot(bx - ax, bz - az);
    segs.push({ ax, az, bx, bz, L, s0: acc, dx: (bx - ax) / L, dz: (bz - az) / L }); acc += L;
  }
  return { segs, length: acc };
}
function pathAt(s) {
  const P = G.path; s = clamp(s, 0, P.length);
  let k = P.segs.findIndex(q => s <= q.s0 + q.L); if (k < 0) k = P.segs.length - 1;
  const q = P.segs[k], t = (s - q.s0);
  return { x: q.ax + q.dx * t, z: q.az + q.dz * t, dx: q.dx, dz: q.dz, idx: k };
}

function buildHeatmap(s, f, W) {
  const cw = 32, ch = 512;
  const c = document.createElement('canvas'); c.width = cw; c.height = ch;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(cw, ch);
  const L = f.L;
  const defs = (s.defects || []).filter(d => d.status === 'confirmed' && d.deduct);
  for (let y = 0; y < ch; y++) {
    const along = (y / ch) * L;
    for (let x = 0; x < cw; x++) {
      const lat = (x / cw - 0.5) * W;
      const medHalf = (s.geometry?.median_m || 0) / 2;
      let ded = 0;
      defs.forEach(d => {
        const da = along - d.t * L, dl = lat - (-d.offset_m);
        ded += d.deduct * Math.exp(-(da * da) / (2 * 22 * 22) - (dl * dl) / (2 * 2.2 * 2.2));
      });
      const p = clamp(s.pci + (100 - s.pci) * 0.6 - ded * 1.1, 0, 100);
      const m = pciColor(p).match(/\d+/g).map(Number);
      const i = (y * cw + x) * 4;
      img.data[i] = m[0]; img.data[i + 1] = m[1]; img.data[i + 2] = m[2]; img.data[i + 3] = Math.abs(lat) < medHalf ? 0 : 150;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(W, L), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2;
  const grp = new THREE.Group(); grp.position.set(f.mx, 0.095, f.mz); grp.rotation.y = f.rot; grp.add(m);
  G.groups.heatmap.add(grp);
}

function distToNetwork(x, z, net) {
  let best = Infinity;
  net.segments.forEach(s => {
    const f = segFrame(s.geometry);
    const t = clamp((x - f.ax) * f.dx + (z - f.az) * f.dz, 0, f.L);
    best = Math.min(best, Math.hypot(x - (f.ax + f.dx * t), z - (f.az + f.dz * t)));
  });
  return best;
}

// --- Défauts -------------------------------------------------------------------
function crackGeometry(len, transverse, seed) {
  let s = seed * 131 + 7; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const pts = []; const n = Math.max(6, Math.round(len * 4));
  for (let i = 0; i <= n; i++) {
    const t = i / n - 0.5;
    const j = (rnd() - 0.5) * 0.22;
    pts.push(transverse ? new THREE.Vector3(t * len, 0, j) : new THREE.Vector3(j, 0, t * len));
  }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), n * 3, 0.035, 4, false);
}

function buildDefects(state) {
  disposeGroup(G.groups.defects);
  G.defectObjs.clear(); G.pinScalers = []; G.pulses = G.pulses.filter(p => p.kind !== 'defect');
  if (!state) return;
  const seg = G.segObjs.get(state.segment.id); if (!seg) return;
  const f = seg.frame;
  state.defects.forEach(d => {
    if (!passFilters(d)) return;
    const st = d.status_at || d.status;
    if (st === 'rejected') return;
    const [x, z] = d.position.local;
    const color = new THREE.Color(defectColor(d));
    const grp = new THREE.Group(); grp.position.set(x, 0, z);
    const pick = { type: 'defect', id: d.id };
    const repaired = st === 'repaired';
    // marque sur la chaussée
    let decal;
    if (d.class_name === 'D40') {
      const r = clamp(Math.max(d.position.est_width_m, d.position.est_length_m) / 2, 0.35, 1.6);
      const geo = new THREE.CircleGeometry(r, 18);
      const pos = geo.attributes.position;
      for (let i = 1; i < pos.count; i++) { const k = 0.75 + Math.random() * 0.4; pos.setX(i, pos.getX(i) * k); pos.setY(i, pos.getY(i) * k); }
      decal = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: repaired ? 0x2b2d31 : 0x141416, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2 }));
      decal.rotation.x = -Math.PI / 2; decal.position.y = 0.075;
      if (!repaired) {
        const rim = new THREE.Mesh(new THREE.RingGeometry(r * 0.95, r * 1.15, 24), new THREE.MeshStandardMaterial({ color: 0x55524c, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1 }));
        rim.rotation.x = -Math.PI / 2; rim.position.y = 0.072; grp.add(rim);
      }
    } else if (d.class_name === 'D20') {
      const sz = clamp(Math.sqrt(d.position.est_area_m2) * 1.6, 1.2, 4.5);
      if (!G.allig.length) for (let i = 0; i < 3; i++) { const t = alligatorTexture(i + 1); t.userData.shared = true; G.allig.push(t); }
      decal = new THREE.Mesh(new THREE.PlaneGeometry(sz, sz), new THREE.MeshBasicMaterial({ map: G.allig[d.id % 3], transparent: true, opacity: repaired ? 0.25 : 0.9, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
      decal.rotation.x = -Math.PI / 2; decal.position.y = 0.08;
    } else {
      const len = clamp(Math.max(d.position.est_length_m, d.position.est_width_m), 1.2, 5);
      decal = new THREE.Mesh(crackGeometry(len, d.class_name === 'D10', d.id), new THREE.MeshStandardMaterial({ color: repaired ? 0x24262a : 0x0e0e10, roughness: 1 }));
      decal.position.y = 0.07; decal.scale.y = 0.3;
    }
    decal.rotation.z = 0;
    const decalWrap = new THREE.Group(); decalWrap.rotation.y = f.rot; decalWrap.add(decal);
    decal.userData.pick = pick; grp.add(decalWrap);
    // repère surélevé (taille constante à l'écran)
    const pin = new THREE.Group();
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.2, 6), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: repaired ? 0.4 : 0.85 }));
    stem.position.y = 1.1;
    const head = new THREE.Mesh(d.class_name === 'D40' ? new THREE.OctahedronGeometry(0.34) : new THREE.SphereGeometry(0.3, 16, 12),
      new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.55, transparent: repaired, opacity: repaired ? 0.5 : 1 }));
    head.position.y = 2.4; head.userData.pick = pick; head.castShadow = true;
    pin.add(stem, head); grp.add(pin);
    G.pinScalers.push({ obj: pin, base: 1 });
    if (st === 'pending' || (d.severity === 'high' && st === 'confirmed')) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.8, 1.0, 40), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.12; grp.add(ring);
      G.pulses.push({ mesh: ring, t: Math.random(), period: st === 'pending' ? 1.6 : 2.4, max: 3.2, kind: 'defect', loop: true });
    }
    const lb = label(`#${d.id} · ${d.class_name}`, 'defect ' + (st === 'pending' ? 'pending' : d.severity));
    lb.position.set(0, 3.2, 0); pin.add(lb);
    G.groups.defects.add(grp);
    G.defectObjs.set(d.id, { grp, head, d, label: lb, decal: decalWrap, pin });
  });
  refreshPickables();
}

// --- Capteurs IoT + passerelles (liaisons radio simulées) --------------------
function gatewayPos(s) {
  const f = segFrame(s.geometry), W = s.geometry.width_m, t = 0.5, off = W / 2 + 2.4;
  return { segment_id: s.segment_id, x: f.ax + f.dx * f.L * t + f.rx * off, z: f.az + f.dz * f.L * t + f.rz * off, rot: f.rot };
}
const LINK_COLOR = { live: 0x3ecf8e, stale: 0xe9c547, offline: 0xef6b4f };
function buildSensors(net) {
  disposeGroup(G.groups.sensors);
  G.sensorObjs.clear(); G.gwObjs = new Map(); G.packets = G.packets || [];
  const poleMat = new THREE.MeshStandardMaterial({ color: 0xc9ced3, metalness: 0.5, roughness: 0.45 });
  const boxMat = new THREE.MeshStandardMaterial({ color: 0xeef1f3, roughness: 0.5 });
  const panelMat = new THREE.MeshStandardMaterial({ color: 0x1d3557, metalness: 0.4, roughness: 0.25 });
  const cabMat = new THREE.MeshStandardMaterial({ color: 0xc4cad0, metalness: 0.4, roughness: 0.5 });
  net.segments.forEach(s => {
    // passerelle (edge gateway LoRa) : armoire + antenne
    const gp = (G.gateways || []).find(g => g.segment_id === s.segment_id) || gatewayPos(s);
    const gw = new THREE.Group(); gw.position.set(gp.x, 0.16, gp.z); gw.rotation.y = gp.rot;
    const cab = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.5, 0.55), cabMat); cab.position.y = 0.75; cab.castShadow = true;
    const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 3.4, 6), poleMat); ant.position.y = 3.2;
    const gwLedMat = new THREE.MeshStandardMaterial({ color: 0x4fb3ff, emissive: 0x4fb3ff, emissiveIntensity: 1.2 });
    const gled = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 8), gwLedMat); gled.position.y = 4.95;
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 60, 6, 1, true), new THREE.MeshBasicMaterial({ color: 0x4fb3ff, transparent: true, opacity: 0.08, depthWrite: false }));
    beam.position.y = 35;
    gw.add(cab, ant, gled, beam);
    const glb = label(`<b>Passerelle IoT</b><span class="v">LoRaWAN · simulée</span>`, 'sensor gw'); glb.position.set(0, 6.2, 0); gw.add(glb);
    G.groups.sensors.add(gw);
    const top = new THREE.Vector3(gp.x, 5.1, gp.z);
    G.gwObjs.set(s.segment_id, { grp: gw, ledMat: gwLedMat, top, label: glb });
    (s.sensors_geo || []).forEach(sn => {
      const [x, z] = sn.local;
      const grp = new THREE.Group(); grp.position.set(x, 0.16, z);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 4.6, 10), poleMat); pole.position.y = 2.3; pole.castShadow = true;
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.75, 0.35), boxMat); box.position.set(0, 2.6, 0.18); box.castShadow = true;
      const panel = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.04, 0.7), panelMat); panel.position.set(0, 4.75, 0); panel.rotation.x = -0.5; panel.castShadow = true;
      const ledMat = new THREE.MeshStandardMaterial({ color: SENSOR_COLOR[sn.state], emissive: SENSOR_COLOR[sn.state], emissiveIntensity: 1.6 });
      const led = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 12), ledMat); led.position.y = 5.05;
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.45, 0.25, 12), boxMat); base.position.y = 0.12;
      [pole, box, panel, led, base].forEach(o => { o.userData.pick = { type: 'sensor', id: sn.id }; grp.add(o); });
      const lb = label(`<b>${esc(sn.uid)}</b><span class="v">—</span>`, 'sensor ' + sn.state);
      lb.position.set(0, 6.2, 0); grp.add(lb);
      G.groups.sensors.add(grp);
      // liaison radio capteur → passerelle (arc), couleur = état de connexion
      const a = new THREE.Vector3(x, 5.2, z), mid = a.clone().lerp(top, 0.5); mid.y += 10;
      const curve = new THREE.QuadraticBezierCurve3(a, mid, top);
      const linkMat = new THREE.MeshBasicMaterial({ color: LINK_COLOR[sn.state], transparent: true, opacity: sn.state === 'offline' ? 0.15 : 0.45, depthWrite: false });
      const link = new THREE.Mesh(new THREE.TubeGeometry(curve, 32, 0.045, 5, false), linkMat);
      G.groups.sensors.add(link);
      G.sensorObjs.set(sn.id, { grp, ledMat, label: lb, uid: sn.uid, segment_id: s.segment_id, state: sn.state, curve, linkMat });
    });
  });
  refreshPickables();
}

const packetGeo = new THREE.SphereGeometry(0.32, 10, 8);
function sensorPulse(sensorId, vib) {
  const o = G.sensorObjs.get(sensorId); if (!o || !S.layers.sensors) return;
  const strong = vib >= 0.8;
  const color = strong ? 0xef6b4f : 0x4fb3ff;
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.6, 0.75, 40), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.15;
  o.grp.add(ring);
  G.pulses.push({ mesh: ring, t: 0, period: 1.6, max: strong ? 9 : 5, kind: 'sensor', loop: false, parent: o.grp });
  o.ledMat.emissiveIntensity = 4;
  // paquet de données qui voyage jusqu'à la passerelle puis remonte vers le serveur
  const pk = new THREE.Mesh(packetGeo, new THREE.MeshBasicMaterial({ color: strong ? 0xff7a66 : 0x9fe1ff }));
  pk.position.copy(o.curve.getPoint(0)); G.groups.sensors.add(pk);
  G.packets.push({ mesh: pk, curve: o.curve, t: 0, dur: 1.1, phase: 'link', seg: o.segment_id });
}
function updatePackets(dt) {
  if (!G.packets) return;
  for (let i = G.packets.length - 1; i >= 0; i--) {
    const p = G.packets[i];
    p.t += dt / p.dur;
    if (p.phase === 'link') {
      p.mesh.position.copy(p.curve.getPoint(Math.min(1, p.t)));
      if (p.t >= 1) { p.phase = 'up'; p.t = 0; p.dur = 0.9; const gw = G.gwObjs?.get(p.seg); if (gw) gw.ledMat.emissiveIntensity = 4; }
    } else {
      p.mesh.position.y = 5.1 + p.t * 55; p.mesh.material.opacity = 1 - p.t; p.mesh.material.transparent = true;
      if (p.t >= 1) { p.mesh.parent?.remove(p.mesh); p.mesh.material.dispose(); G.packets.splice(i, 1); }
    }
  }
  G.gwObjs?.forEach(g => { if (g.ledMat.emissiveIntensity > 1.2) g.ledMat.emissiveIntensity = Math.max(1.2, g.ledMat.emissiveIntensity - dt * 5); });
}

function updateSensorVisual(id, state, vib, traf) {
  const o = G.sensorObjs.get(id); if (!o) return;
  if (state && state !== o.state) {
    o.state = state;
    o.ledMat.color.set(SENSOR_COLOR[state]); o.ledMat.emissive.set(SENSOR_COLOR[state]);
    o.linkMat.color.set(LINK_COLOR[state]); o.linkMat.opacity = state === 'offline' ? 0.15 : 0.45;
    o.label.element.className = 'tw-lbl sensor ' + state;
  }
  if (vib != null) {
    const v = o.label.element.querySelector('.v');
    if (v) v.textContent = `${Number(vib).toFixed(2)} g · ${traf != null ? Math.round(traf * 100) + ' %' : ''}`;
  }
}

// --- Trafic simulé : 2 voies par sens, suivi de véhicule, feux tricolores ---------
const CAR_COLORS = [0xf4f4f4, 0x1d1f22, 0x8d99a6, 0xb3202a, 0x1f4e8c, 0xd9d4c5, 0x50565d, 0x2f6b4f, 0xc9c9c9];
const BUS_COLORS = [0x1f7a4d, 0x1f4e8c, 0xc0392b];
const TRUCK_COLORS = [0x2b5aa0, 0xc0392b, 0xf2f2ee, 0x2f6b4f];
const pick = (a) => a[Math.floor(Math.random() * a.length)];
function roadWidth() { return S.network?.segments[0]?.geometry.width_m || 14; }
function trafficTarget() {
  const segs = S.network?.segments || [];
  const avg = segs.length ? segs.reduce((a, s) => a + (s.traffic_last ?? 0.4), 0) / segs.length : 0.4;
  return Math.round(10 + avg * 46);
}
function spawnVehicle(dir, lane) {
  const r = Math.random();
  const type = r < 0.05 ? 'bus' : r < 0.13 ? 'truck' : r < 0.27 ? 'van' : 'car';
  if (type === 'bus' || type === 'truck') lane = 1;
  const color = type === 'bus' ? pick(BUS_COLORS) : type === 'truck' ? pick(TRUCK_COLORS) : pick(CAR_COLORS);
  const mesh = new THREE.Mesh(vehicleGeometry(type, color), VEHICLE_MAT); mesh.castShadow = true;
  const spec = VEHICLE_SPECS[type];
  const v = { mesh, dir, lane, type, len: spec.len, k: spec.speed * (0.88 + Math.random() * 0.22), s: dir > 0 ? -30 : G.path.length + 30, cur: 11 };
  G.groups.traffic.add(mesh); G.vehicles.push(v);
}
function medianWidth() { return S.network?.segments[0]?.geometry.median_m || 0; }
function laneOffset(v) { const M = medianWidth(); return v.dir * (M / 2 + (v.lane === 1 ? 5.25 : 1.75)); }
function updateTraffic(dt) {
  if (!G.path || !S.layers.traffic) return;
  const L = G.path.length, perLane = Math.ceil(trafficTarget() / 4);
  [1, -1].forEach(dir => [0, 1].forEach(lane => {
    const inLane = G.vehicles.filter(v => v.dir === dir && v.lane === lane);
    const spawnS = dir > 0 ? -30 : L + 30;
    if (inLane.length < perLane && Math.random() < dt * 0.9 && !inLane.some(v => Math.abs(v.s - spawnS) < 22)) spawnVehicle(dir, lane);
  }));
  const hazards = [];
  (S.network?.segments || []).forEach(s => (s.defects || []).forEach(d => {
    if (d.status === 'confirmed' && (d.class_name === 'D40' || d.severity === 'high')) hazards.push(d.local);
  }));
  const groups = {};
  G.vehicles.forEach(v => (groups[v.dir + ':' + v.lane] ||= []).push(v));
  const inter = G.city?.intersections || [];
  const halfW = roadWidth() / 2;
  Object.values(groups).forEach(arr => {
    arr.sort((a, b) => (b.s - a.s) * a.dir);
    arr.forEach((v, i) => {
      const p = pathAt(clamp(v.s, 0, L));
      const seg = S.network.segments[p.idx];
      let target = ((seg?.meta?.speed_limit_kmh || 60) / 3.6) * v.k;
      const lead = arr[i - 1];
      if (lead) { const gap = (lead.s - v.s) * v.dir - (lead.len + v.len) / 2; target = Math.min(target, Math.max(0, (gap - 3) * 0.9)); }
      for (const it of inter) {
        const dist = (it.s - v.s) * v.dir - (halfW * 0 + 3.5 + 7) - v.len / 2;
        if (dist > -1 && dist < 70 && it.state !== 'green' && !(it.state === 'yellow' && dist < 8)) target = Math.min(target, Math.max(0, dist * 0.45));
      }
      const px = p.x - p.dz * laneOffset(v), pz = p.z + p.dx * laneOffset(v);
      for (const h of hazards) { if (Math.hypot(h[0] - px, h[1] - pz) < 28) { target *= 0.6; break; } }
      v.cur = Math.max(0, v.cur + clamp(target - v.cur, -8 * dt, 2.6 * dt));
      v.s += v.dir * v.cur * dt;
    });
  });
  for (let i = G.vehicles.length - 1; i >= 0; i--) {
    const v = G.vehicles[i];
    if (v.s < -60 || v.s > L + 60) { G.groups.traffic.remove(v.mesh); G.vehicles.splice(i, 1); continue; }
    const p = pathAt(clamp(v.s, 0, L));
    const off = laneOffset(v);
    const ext = v.s < 0 ? v.s : v.s > L ? v.s - L : 0;
    v.mesh.position.set(p.x + p.dx * ext - p.dz * off, 0.06, p.z + p.dz * ext + p.dx * off);
    v.mesh.rotation.y = Math.atan2(p.dx * v.dir, p.dz * v.dir);
  }
}

// --- Picking / survol ---------------------------------------------------------
function refreshPickables() {
  G.pickables = [];
  [G.groups.defects, G.groups.sensors].forEach(g => g.visible && g.traverse(o => { if (o.isMesh && o.userData.pick) G.pickables.push(o); }));
  (G.pickRoad || []).forEach(r => G.pickables.push(r));
}

function pickAt(ev) {
  const r = G.renderer.domElement.getBoundingClientRect();
  G.pointer.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  G.raycaster.setFromCamera(G.pointer, G.camera);
  const hits = G.raycaster.intersectObjects(G.pickables, false);
  // priorité : défaut/capteur > segment
  const pri = hits.find(h => h.object.userData.pick.type !== 'segment') || hits[0];
  return pri ? { ...pri.object.userData.pick, point: pri.point } : null;
}

let hoverRaf = 0;
function onPointerMove(ev) {
  if (hoverRaf) return;
  hoverRaf = requestAnimationFrame(() => {
    hoverRaf = 0;
    const p = pickAt(ev);
    const tip = $('twTooltip');
    const host = $('tw3d').getBoundingClientRect();
    if (!p) { tip.style.display = 'none'; G.renderer.domElement.style.cursor = ''; return; }
    G.renderer.domElement.style.cursor = 'pointer';
    let html = '';
    if (p.type === 'defect') {
      const d = G.defectObjs.get(p.id)?.d;
      if (d) html = `<b>#${d.id} ${esc(CLASS_LABEL[d.class_name])}</b><br>${esc(SEV_LABEL[d.severity])} · ${esc(STATUS_LABEL[d.status_at] || d.status_at)}<br>PK ${fmt(d.position.chainage_m, 0)} m`;
    } else if (p.type === 'sensor') {
      const o = G.sensorObjs.get(p.id); if (o) html = `<b>${esc(o.uid)}</b><br>${esc({ live: 'Temps réel', stale: 'Donnée ancienne', offline: 'Hors ligne' }[o.state])}`;
    } else if (p.type === 'segment') {
      const s = G.segObjs.get(p.id)?.seg; if (s) html = `<b>${esc(s.name)}</b><br>PCI ${fmt(s.pci, 0)} · ${esc(s.condition.label)}`;
    }
    tip.innerHTML = html; tip.style.display = html ? 'block' : 'none';
    tip.style.left = (ev.clientX - host.left + 14) + 'px'; tip.style.top = (ev.clientY - host.top + 14) + 'px';
  });
}

let downAt = null;
function onClick(ev) {
  if (downAt && Math.hypot(ev.clientX - downAt[0], ev.clientY - downAt[1]) > 5) return; // c'était un glisser
  const p = pickAt(ev); if (!p) return;
  if (p.type === 'segment' && p.id !== S.selectedSeg) { selectSegment(p.id, { fly: true }); return; }
  select(p.type, p.id, { fly: p.type !== 'segment' });
}

// --- Caméra -------------------------------------------------------------------
function flyTo(target, camPos, dur = 1.4) {
  G.fly = { t: 0, dur, p0: G.camera.position.clone(), p1: camPos.clone(), t0: G.controls.target.clone(), t1: target.clone() };
}

function viewNetwork() {
  if (!S.network) return;
  const box = new THREE.Box3();
  S.network.segments.forEach(s => { box.expandByPoint(new THREE.Vector3(s.geometry.start[0], 0, s.geometry.start[1])); box.expandByPoint(new THREE.Vector3(s.geometry.end[0], 0, s.geometry.end[1])); });
  const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3()).length();
  flyTo(c, c.clone().add(new THREE.Vector3(-0.2 * size, 0.26 * size, 0.32 * size)), 1.8);
}
function viewSegment(id = S.selectedSeg) {
  const o = G.segObjs.get(id); if (!o) return;
  const f = o.frame, c = new THREE.Vector3(f.mx, 0, f.mz);
  const d = f.L * 0.75;
  flyTo(c, c.clone().add(new THREE.Vector3(f.rx * d * 0.85 - f.dx * d * 0.35, d * 0.55, f.rz * d * 0.85 - f.dz * d * 0.35)));
}
function viewStreet() {
  const o = G.segObjs.get(S.selectedSeg); if (!o) return;
  const f = o.frame, W = roadWidth(), a = f.L * 0.12, off = W / 2 + 0.7;
  const pos = new THREE.Vector3(f.ax + f.dx * a + f.rx * off, 2.0, f.az + f.dz * a + f.rz * off);
  const lt = medianWidth() > 0 ? medianWidth() / 2 + 3.5 : -1.5;
  const tgt = new THREE.Vector3(f.ax + f.dx * (a + 45) + f.rx * lt, 1.6, f.az + f.dz * (a + 45) + f.rz * lt);
  flyTo(tgt, pos, 1.8);
}
function viewTop() {
  const o = G.segObjs.get(S.selectedSeg); const f = o?.frame;
  const c = f ? new THREE.Vector3(f.mx, 0, f.mz) : G.controls.target.clone();
  flyTo(c, c.clone().add(new THREE.Vector3(0.01, (f?.L || 500) * 1.25, 0.01)));
}
function viewDefect(id) {
  const o = G.defectObjs.get(id); if (!o) return;
  const f = G.segObjs.get(S.selectedSeg).frame;
  const c = o.grp.position.clone();
  flyTo(c, c.clone().add(new THREE.Vector3(f.rx * 9 - f.dx * 7, 7, f.rz * 9 - f.dz * 7)));
}
function viewSensor(id) {
  const o = G.sensorObjs.get(id); if (!o) return;
  const c = o.grp.position.clone().add(new THREE.Vector3(0, 2.5, 0));
  const f = G.segObjs.get(o.segment_id)?.frame;
  flyTo(c, c.clone().add(new THREE.Vector3((f?.dx || 1) * 12, 6, (f?.dz || 0) * 12)));
}

function toggleDrive() {
  if (G.drive) { stopDrive(); return; }
  const o = G.segObjs.get(S.selectedSeg); if (!o || !G.path) return;
  const k = S.network.segments.findIndex(s => s.segment_id === S.selectedSeg);
  G.drive = { s: G.path.segs[k]?.s0 ?? 0, speed: 14 };
  G.controls.enabled = false; G.fly = null;
  $('twDriveBtn').classList.add('on'); $('twDriveBtn').textContent = '■ Arrêter le parcours';
  $('twDriveHud').style.display = 'block';
}
function stopDrive() {
  G.drive = null; G.controls.enabled = true;
  $('twDriveBtn').classList.remove('on'); $('twDriveBtn').textContent = '▶ Parcours virtuel';
  $('twDriveHud').style.display = 'none';
  viewSegment();
}
function updateDrive(dt) {
  const D = G.drive; if (!D) return;
  D.s += D.speed * dt;
  if (D.s > G.path.length - 5) { stopDrive(); return; }
  const p = pathAt(D.s), ahead = pathAt(D.s + 25);
  const off = roadWidth() / 2 - 1.75;
  G.camera.position.set(p.x - p.dz * off, 1.6, p.z + p.dx * off);
  G.controls.target.set(ahead.x - ahead.dz * off, 0.9, ahead.z + ahead.dx * off);
  G.camera.lookAt(G.controls.target);
  const seg = S.network.segments[p.idx];
  const segStart = G.path.segs[p.idx].s0;
  const near = (S.state?.defects || []).filter(d => (d.status_at === 'confirmed' || d.status_at === 'pending'))
    .map(d => ({ d, dist: Math.hypot(d.position.local[0] - p.x, d.position.local[1] - p.z) }))
    .filter(o => o.dist < 60).sort((a, b) => a.dist - b.dist)[0];
  $('twDriveHud').innerHTML = `<div class="dh-k">INSPECTION VIRTUELLE</div><div class="dh-v">${esc(seg?.name || '')}</div>
    <div class="dh-row"><span>PK</span><b>${fmt(D.s - segStart, 0)} m</b><span>Vitesse</span><b>${Math.round(D.speed * 3.6)} km/h</b><span>PCI</span><b>${fmt(seg?.pci, 0)}</b></div>
    ${near ? `<div class="dh-alert">⚠ ${esc(CLASS_LABEL[near.d.class_name])} #${near.d.id} à ${Math.round(near.dist)} m</div>` : ''}`;
  if (S.network.segments[p.idx] && S.network.segments[p.idx].segment_id !== S.selectedSeg) selectSegment(S.network.segments[p.idx].segment_id, { fly: false, keepDrive: true });
}

// --- Boucle de rendu -------------------------------------------------------------
function loop() {
  requestAnimationFrame(loop);
  if (!S.visible) return;
  const dt = Math.min(0.05, G.clock.getDelta());
  if (G.fly) {
    G.fly.t += dt / G.fly.dur;
    const k = ease(Math.min(1, G.fly.t));
    G.camera.position.lerpVectors(G.fly.p0, G.fly.p1, k);
    G.controls.target.lerpVectors(G.fly.t0, G.fly.t1, k);
    if (G.fly.t >= 1) G.fly = null;
  }
  updateDrive(dt);
  if (!G.drive) G.controls.update();
  updateTraffic(dt);
  if (G.city) G.city.update(dt);
  updatePackets(dt);
  // segment sélectionné : liseré lumineux pulsé
  const pulse = 0.3 + 0.25 * Math.sin(performance.now() / 320);
  G.segObjs.forEach((o, id) => { o.sel.material.opacity = id === S.selectedSeg ? pulse : 0; });
  // densité de trafic : chevrons qui défilent (plus lents quand c'est saturé)
  if (S.layers.density && G.city) G.city.density.forEach((arr, id) => {
    const seg = S.network?.segments.find(x => x.segment_id === id); const tr = seg?.traffic_last ?? 0.4;
    arr.forEach(d => { d.tex.offset.y += dt * (0.25 + (1 - tr) * 1.1); });
  });
  // pulsations
  for (let i = G.pulses.length - 1; i >= 0; i--) {
    const p = G.pulses[i];
    p.t += dt / p.period;
    if (p.t >= 1) {
      if (p.loop) p.t = 0;
      else { (p.parent || p.mesh.parent)?.remove(p.mesh); p.mesh.geometry.dispose(); p.mesh.material.dispose(); G.pulses.splice(i, 1); continue; }
    }
    const s = 1 + p.t * (p.max - 1);
    p.mesh.scale.set(s, s, s); p.mesh.material.opacity = 0.85 * (1 - p.t);
  }
  G.sensorObjs.forEach(o => { if (o.ledMat.emissiveIntensity > 1.6) o.ledMat.emissiveIntensity = Math.max(1.6, o.ledMat.emissiveIntensity - dt * 6); });
  // repères à taille constante
  const cam = G.camera.position;
  G.pinScalers.forEach(p => {
    const wp = p.obj.parent.position;
    const d = cam.distanceTo(wp);
    const s = clamp(d / 28, 1, 14);
    p.obj.scale.setScalar(s);
  });
  // ombre qui suit la caméra
  const tgt = G.controls.target;
  G.sun.position.copy(tgt).addScaledVector(G.sunDir, 500); G.sun.target.position.copy(tgt);
  const dist = cam.distanceTo(tgt);
  const sc = G.sun.shadow.camera, ext = clamp(dist * 0.9, 60, 600);
  if (Math.abs(sc.right - ext) > 10) { sc.left = -ext; sc.right = ext; sc.top = ext; sc.bottom = -ext; sc.updateProjectionMatrix(); }
  // étiquettes : masquer quand trop loin
  // le CSS2DRenderer ne tient compte que de .visible de l'objet lui-même
  const L = S.layers;
  const dDef = G.drive ? 90 : 450, dSen = G.drive ? 140 : 800;
  G.defectObjs.forEach(o => { o.label.visible = L.labels && L.defects && cam.distanceTo(o.grp.position) < dDef; });
  G.sensorObjs.forEach(o => { o.label.visible = L.labels && L.sensors && cam.distanceTo(o.grp.position) < dSen; });
  G.groups.labels.traverse(o => { if (o.isCSS2DObject) o.visible = L.labels && !G.drive; });
  // plan proche dynamique : précision de profondeur correcte de la vue embarquée à la vue réseau
  G.scene.fog.density = 0.0011 * clamp(260 / Math.max(dist, 1), 0.28, 1); // brume légère en vue d'ensemble
  const near = G.drive ? 0.2 : clamp(dist * 0.012, 0.3, 25);
  if (Math.abs(G.camera.near - near) / near > 0.1) { G.camera.near = near; G.camera.updateProjectionMatrix(); }
  G.renderer.render(G.scene, G.camera);
  G.labelRenderer.render(G.scene, G.camera);
}

function applyLayers() {
  G.groups.defects.visible = S.layers.defects;
  G.groups.sensors.visible = S.layers.sensors;
  G.groups.traffic.visible = S.layers.traffic;
  G.groups.heatmap.visible = S.layers.heatmap;
  G.groups.environment.visible = S.layers.environment;
  G.groups.labels.visible = S.layers.labels;
  G.city?.density.forEach(arr => arr.forEach(d => { d.mesh.visible = !!S.layers.density; }));
  if (!S.layers.traffic) { G.vehicles.forEach(v => G.groups.traffic.remove(v.mesh)); G.vehicles = []; }
  refreshPickables();
}

// ---------------------------------------------------------------------------
// Données & synchronisation
// ---------------------------------------------------------------------------
async function loadNetwork() {
  const q = S.mode === 'replay' && S.replayAt ? `?at=${encodeURIComponent(S.replayAt)}` : '';
  if (S.osm === undefined) { try { S.osm = await api('/api/twin/osm'); } catch { S.osm = null; } }
  const net = await api('/api/twin/network' + q);
  const rebuild = !S.network || S.network.segments.length !== net.segments.length;
  S.network = net;
  if (rebuild) { buildRoad(net); } else { updateNetworkVisuals(); }
  buildSensors(net);
  renderSegTabs(); renderStatusBar(); renderMap();
  return net;
}

const COND_SCALE = [[85, 'Bon'], [70, 'Satisfaisant'], [55, 'Passable'], [40, 'Médiocre'], [25, 'Très médiocre'], [10, 'Grave'], [0, 'Ruiné']];
function conditionOf(p) { const c = COND_SCALE.find(([m]) => p >= m) || COND_SCALE[6]; return { label: c[1], color: pciColor(p) }; }
function densityColor(tr) { return tr < 0.35 ? '#3ecf8e' : tr < 0.6 ? '#e9c547' : tr < 0.8 ? '#f29b45' : '#ef6b4f'; }
/** Couleurs/étiquettes des segments (réel ou projeté) + densité de trafic. */
function updateNetworkVisuals(skipHeat = false) {
  S.network.segments.forEach(s => {
    const o = G.segObjs.get(s.segment_id); if (!o) return;
    o.seg = s;
    const proj = S.mode === 'future' && s._f;
    const pci = proj ? s._f.pci : s.pci, col = pciColor(pci);
    o.curbMat.color.set(col); o.curbMat.emissive.set(col); o.curbMat.emissiveIntensity = 0.45;
    o.label.element.innerHTML = `<b>${esc(s.name)}</b><span>${proj ? 'PCI projeté' : 'PCI'} ${fmt(pci, 0)} · ${esc(conditionOf(pci).label)}</span>`;
    o.label.element.classList.toggle('proj', !!proj);
    G.city?.density.get(s.segment_id)?.forEach(d => d.mesh.material.color.set(densityColor(s.traffic_last ?? 0.4)));
  });
  if (!skipHeat) rebuildHeatmaps();
  applyLayers();
}
function rebuildHeatmaps() {
  disposeGroup(G.groups.heatmap);
  S.network.segments.forEach(s => {
    const o = G.segObjs.get(s.segment_id); if (!o) return;
    const src = (S.mode === 'future' && s._f)
      ? { ...s, pci: s._f.pci, defects: s._f.repaired ? [] : (s.defects || []).map(d => ({ ...d, deduct: d.deduct ? d.deduct * s._f.growth : d.deduct })) }
      : s;
    buildHeatmap(src, o.frame, s.geometry.width_m);
  });
}

async function loadState() {
  if (!S.selectedSeg) return;
  const q = S.mode === 'replay' && S.replayAt ? `?at=${encodeURIComponent(S.replayAt)}` : '';
  S.state = await api(`/api/twin/segments/${S.selectedSeg}/state${q}`);
  buildDefects(S.state);
  renderState(); renderExplain(); renderTelemetry(); renderInspector(); renderMapDefects(); renderWeather();
  G.segObjs.forEach((o, id) => { o.sel.material.opacity = id === S.selectedSeg ? 0.16 : 0; });
}

async function selectSegment(id, { fly = true, keepDrive = false } = {}) {
  S.selectedSeg = id;
  if (!keepDrive && G.drive) stopDrive();
  if (!S.selection || S.selection.type !== 'segment' || S.selection.id !== id) S.selection = { type: 'segment', id };
  const gs = $('globalSegment');
  if (gs && gs.value !== String(id)) { gs.value = String(id); gs.dispatchEvent(new Event('change')); }
  renderSegTabs();
  await loadState();
  if (S.mode === 'future') applyFuture();
  if (fly) viewSegment(id);
  loadForecast(); renderEvents();
}

function select(type, id, { fly = false } = {}) {
  S.selection = { type, id };
  renderInspector();
  if (fly) { if (type === 'defect') viewDefect(id); if (type === 'sensor') viewSensor(id); }
  G.defectObjs.forEach((o, did) => { o.head.material.emissiveIntensity = did === id && type === 'defect' ? 1.6 : 0.55; });
  highlightMapDefect(type === 'defect' ? id : null);
}

// --- Barre de statut / onglets -----------------------------------------------
function renderStatusBar() {
  const n = S.network?.network; if (!n) return;
  $('twNetPci').innerHTML = `<span style="color:${pciColor(n.pci_weighted)}">${fmt(n.pci_weighted, 1)}</span> <span class="muted">${esc(n.condition.label)}</span>`;
  $('twNetLen').textContent = `${fmt(n.length_m / 1000, 2)} km`;
  $('twNetSensors').textContent = `${n.sensors_live}/${n.sensors_total}`;
  $('twNetBelow').textContent = `${n.segments_below_intervention} seg.`;
  $('twModelVer').textContent = 'v' + (S.network.model_version || '');
  renderSync();
}
function renderSync() {
  const dot = $('twSyncDot'), lbl = $('twSyncLabel'), age = $('twSyncAge');
  if (S.mode === 'replay') { dot.className = 'sync-dot replay'; lbl.textContent = 'RELECTURE'; age.textContent = fmtDate(S.replayAt); return; }
  if (S.mode === 'future') { dot.className = 'sync-dot future'; lbl.textContent = 'PROJECTION SIMULÉE'; age.textContent = `· dans ${fmt(S.futureYears, 1)} an(s)`; return; }
  if (!S.wsOpen) { dot.className = 'sync-dot off'; lbl.textContent = 'Hors ligne'; age.textContent = ''; return; }
  const a = S.lastSync ? (Date.now() - S.lastSync) / 1000 : null;
  const stale = a == null || a > 15;
  dot.className = 'sync-dot ' + (stale ? 'stale' : 'live');
  lbl.textContent = stale ? 'Synchronisation lente' : 'Synchronisé';
  age.textContent = a == null ? '' : `· ${a < 1 ? '<1' : Math.round(a)} s`;
}
function renderSegTabs() {
  const box = $('twSegTabs'); if (!S.network) return;
  box.innerHTML = S.network.segments.map(s => `
    <button class="seg-tab ${s.segment_id === S.selectedSeg ? 'on' : ''}" data-id="${s.segment_id}">
      <i style="background:${pciColor(s.pci)}"></i><span>${esc(s.name.replace(/^Segment\s*/i, ''))}</span><b>${fmt(s.pci, 0)}</b>
    </button>`).join('');
  box.querySelectorAll('.seg-tab').forEach(b => b.onclick = () => selectSegment(+b.dataset.id));
}

// --- Météo réelle (Open-Meteo) ----------------------------------------------------
async function loadWeather() { try { S.weather = await api('/api/weather'); renderWeather(); } catch { /* noop */ } }
function renderWeather() {
  const w = S.weather, el = $('twWeather'); if (!w) return;
  if (!w.available) { el.innerHTML = '<span class="wx-ic">☁</span><span class="muted">Météo indisponible</span>'; return; }
  const c = w.current || {};
  el.innerHTML = `<span class="wx-ic">${esc(c.icon || '☁')}</span><b>${fmt(c.temperature, 0)} °C</b><span class="muted">${esc(c.label || '')} · ${fmt(c.humidity, 0)} %</span>`
    + `<span class="wx-rain" title="Cumul de pluie des 30 derniers jours">🌧 ${fmt(w.rain_30d_mm, 1)} mm / 30 j</span>`;
  const eb = S.state?.indicators?.env_breakdown;
  el.title = `Météo réelle de Tunis — ${w.attribution}\nPluie 30 j : ${w.rain_30d_mm} mm · 7 j : ${w.rain_7d_mm} mm · jours ≥ 32 °C : ${w.hot_days_30d}`
    + (eb ? `\nEffet sur la dégradation : pluie +${eb.rain} · chaleur +${eb.heat} · trafic +${eb.traffic} · humidité +${eb.moisture} → ×${eb.total}` : '');
}

// --- Carte d'état ---------------------------------------------------------------
function renderState() {
  const st = S.state; if (!st) return;
  const i = st.indicators;
  $('twStateRoad').textContent = `${st.road?.name || ''} · ${fmt(st.geometry.length_m, 0)} m · ${st.geometry.lanes} voies`;
  $('twStateName').textContent = st.segment.name;
  const pb = $('twStatePriority'); pb.className = 'badge ' + (PRIORITY_BADGE[i.priority] || 'muted'); pb.textContent = 'Priorité ' + i.priority;
  const arc = $('twGaugeArc'); const L = arc.getTotalLength();
  arc.style.strokeDasharray = `${L}`; arc.style.strokeDashoffset = `${L * (1 - i.pci / 100)}`; arc.style.stroke = pciColor(i.pci);
  $('twGaugeNum').textContent = fmt(i.pci, 0);
  $('twCondLabel').textContent = i.condition.label; $('twCondLabel').style.color = i.condition.color;
  $('twCondSub').textContent = st.mode === 'replay' ? `État au ${fmtDate(st.as_of)}` : 'Note de santé de la route sur 100';
  $('twConfBar').style.width = i.confidence + '%';
  $('twConfBar').style.background = i.confidence >= 75 ? '#3ecf8e' : i.confidence >= 50 ? '#e9c547' : '#ef6b4f';
  $('twConfLabel').textContent = `Confiance des données ${fmt(i.confidence, 0)} %`;
  $('twConfLabel').title = i.confidence_reasons.join('\n');
  $('twIri').innerHTML = i.iri != null ? `${fmt(i.iri, 2)} <small>m/km</small>` : '—';
  $('twRisk').innerHTML = `<span class="risk-${i.risk.level.replace(/é/g, 'e')}">${fmt(i.risk.score, 0)}</span> <small>${esc(i.risk.level)}</small>`;
  $('twRul').innerHTML = i.rul_years == null ? '> 30 <small>ans</small>' : `${fmt(i.rul_years, 1)} <small>ans</small>`;
  $('twRate').innerHTML = `−${fmt(i.deterioration_rate, 1)} <small>PCI/an</small>`;
  $('twDefects').innerHTML = `${i.confirmed_defects} <small>conf.</small> · ${i.pending_defects} <small>att.</small>`;
  $('twSensors').textContent = `${i.sensors_live}/${i.sensors_total}`;
  $('twVib').innerHTML = st.iot.count ? `${fmt(st.iot.vibration_last, 2)} <small>g</small>` : '—';
  $('twTraffic').innerHTML = st.iot.count ? `${Math.round(st.iot.traffic_last * 100)} <small>%</small>` : '—';
}

function liveUpdateState(c) {
  // mise à jour légère depuis le flux twin_state (sans recharger)
  if (!S.state || S.mode !== 'live' || c.segment_id !== S.selectedSeg) return;
  const i = S.state.indicators;
  i.pci = c.pci; i.condition = c.condition; i.iri = c.iri; i.risk = c.risk; i.rul_years = c.rul_years; i.confidence = c.confidence;
  i.priority = c.priority; i.sensors_live = c.sensors_live; i.sensors_total = c.sensors_total;
  S.state.iot.vibration_last = c.vibration_last; S.state.iot.traffic_last = c.traffic_last; S.state.as_of = c.last_ts || S.state.as_of;
  renderState();
}

// --- Inspecteur -------------------------------------------------------------------
function kv(k, v) { return `<div class="kv"><span>${k}</span><b>${v}</b></div>`; }

function renderInspector() {
  const box = $('twInspector'), type = $('twInspType');
  const sel = S.selection, st = S.state;
  if (!sel || !st) { type.textContent = '—'; return; }
  const replay = S.mode !== 'live';
  if (sel.type === 'defect') {
    const d = st.defects.find(x => x.id === sel.id);
    if (!d) { box.innerHTML = '<div class="muted">Défaut non visible à cette date.</div>'; return; }
    type.textContent = 'Défaut';
    const status = d.status_at;
    const maint = (st.maintenance || []).find(m => m.defect_id === d.id && m.status === 'planned');
    const done = (st.maintenance || []).find(m => m.defect_id === d.id && m.status === 'completed');
    const dd = d.deduct;
    box.innerHTML = `
      <div class="insp-title"><i style="background:${defectColor(d)}"></i>#${d.id} — ${esc(CLASS_LABEL[d.class_name])}</div>
      <div class="insp-badges"><span class="badge ${d.severity === 'high' ? 'bad' : d.severity === 'medium' ? 'warn' : 'good'}">${SEV_LABEL[d.severity]}</span>
        <span class="badge ${status === 'confirmed' ? 'good' : status === 'pending' ? 'info' : 'muted'}">${STATUS_LABEL[status] || status}</span>
        <span class="badge muted">${esc(d.source)}</span></div>
      <div class="kv-grid">
        ${kv('Position', `PK ${fmt(d.position.chainage_m, 0)} m · ${d.position.offset_m >= 0 ? 'droite' : 'gauche'} ${fmt(Math.abs(d.position.offset_m), 1)} m`)}
        ${kv('Confiance IA', `${Math.round(d.confidence * 100)} %`)}
        ${kv('Dimensions (est.)', `${fmt(d.position.est_width_m, 1)} × ${fmt(d.position.est_length_m, 1)} m · ${fmt(d.position.est_area_m2, 1)} m²`)}
        ${kv('Observé', fmtDate(d.created_at))}
        ${dd ? kv('Déduction PCI', `${fmt(dd.effective, 1)} pts <small>(base ${dd.dv} × croissance ${dd.growth})</small>`) : kv('Déduction PCI', '<span class="muted">non comptée</span>')}
        ${d.repaired_at ? kv('Réparé le', fmtDate(d.repaired_at)) : ''}
      </div>
      ${d.notes ? `<div class="insp-note">${esc(d.notes)}</div>` : ''}
      ${d.media_id ? `<div class="muted small">Image source : média #${d.media_id}</div>` : ''}
      <div class="insp-actions">
        ${replay ? '<div class="muted small">Actions indisponibles en mode relecture.</div>' : ''}
        ${!replay && status === 'pending' ? `<button class="btn primary small" data-act="confirm">✓ Confirmer</button><button class="btn small" data-act="reject">✕ Rejeter</button>` : ''}
        ${!replay && status === 'confirmed' && !maint ? `<button class="btn primary small" data-act="plan">Planifier la réparation</button>` : ''}
        ${!replay && maint ? `<div class="insp-maint">Intervention planifiée le ${fmtDate(maint.scheduled_at)} — ${esc(maint.action_type)}</div><button class="btn primary small" data-act="complete" data-mid="${maint.id}">⚒ Clôturer : réparation réalisée</button>` : ''}
        ${done ? `<div class="insp-maint ok">Réparation réalisée le ${fmtDate(done.completed_at)}</div>` : ''}
        <button class="btn small" data-act="focus">Centrer la vue</button>
      </div>
      <div class="status-msg" id="twInspMsg"></div>`;
    box.querySelectorAll('[data-act]').forEach(b => b.onclick = () => defectAction(d, b.dataset.act, b.dataset.mid));
  } else if (sel.type === 'sensor') {
    const s = st.sensors.find(x => x.id === sel.id) || null;
    const so = G.sensorObjs.get(sel.id);
    type.textContent = 'Capteur IoT';
    if (!s) { box.innerHTML = `<div class="insp-title">${esc(so?.uid || '')}</div><div class="muted">Capteur d'un autre segment — sélectionnez ce segment pour le détail.</div>`; return; }
    const m = s.latest || {};
    box.innerHTML = `
      <div class="insp-title"><i style="background:${SENSOR_COLOR[s.health.state]}"></i>${esc(s.sensor_uid)}</div>
      <div class="insp-badges"><span class="badge ${s.health.state === 'live' ? 'good' : s.health.state === 'stale' ? 'warn' : 'bad'}">${esc(s.health.label)}</span><span class="badge muted">${esc(s.type)}</span><span class="badge warn">simulé</span></div>
      <div class="kv-grid">
        ${kv('Position', `PK ${fmt(s.position.chainage_m, 0)} m · côté ${s.position.side > 0 ? 'droit' : 'gauche'}`)}
        ${kv('Dernière mesure', `${fmtDate(m.timestamp)} <small>(${s.health.age_s ?? '—'} s)</small>`)}
        ${kv('Vibration', `${fmt(m.vibration, 3)} g`)}
        ${kv('Température', `${fmt(m.temperature, 1)} °C`)}
        ${kv('Humidité', `${fmt(m.humidity, 1)} %`)}
        ${kv('Trafic', m.traffic_level != null ? `${Math.round(m.traffic_level * 100)} %` : '—')}
      </div>
      <canvas class="spark" id="twSpark" width="320" height="70"></canvas>
      <div class="muted small">Vibration — 40 dernières mesures du capteur</div>
      <div class="insp-actions"><button class="btn small" data-act="focus">Centrer la vue</button></div>`;
    box.querySelector('[data-act=focus]').onclick = () => viewSensor(s.id);
    api(`/api/sensors/${s.id}/measurements?limit=40`).then(rows => drawSpark($('twSpark'), rows.map(r => r.vibration), 0.8)).catch(() => { });
  } else {
    type.textContent = 'Segment';
    const meta = st.segment.metadata || {};
    const i = st.indicators;
    box.innerHTML = `
      <div class="insp-title"><i style="background:${i.condition.color}"></i>${esc(st.segment.name)}</div>
      <div class="kv-grid">
        ${kv('Longueur', `${fmt(st.geometry.length_m, 0)} m · ${st.geometry.lanes} × ${st.geometry.lane_width_m} m`)}
        ${kv('Revêtement', esc(meta.surface || '—'))}
        ${kv('Couche de base', esc(meta.base_layer || '—'))}
        ${kv('Construction / réfection', `${meta.construction_year || '—'} / ${meta.last_rehab_year || '—'}`)}
        ${kv('TMJA', `${fmtInt(meta.aadt)} véh./j`)}
        ${kv('Vitesse limite', meta.speed_limit_kmh ? meta.speed_limit_kmh + ' km/h' : '—')}
        ${kv('Drainage', esc(meta.drainage || '—'))}
        ${kv('Dernière inspection', i.last_inspection ? `${fmtDate(i.last_inspection)} <small>(${i.inspection_age_days} j)</small>` : 'aucune')}
        ${kv('Défauts réparés', i.repaired_defects)}
      </div>
      <div class="insp-list">${st.defects.filter(d => d.status_at !== 'rejected').map(d => `
        <button class="insp-li" data-id="${d.id}"><i style="background:${defectColor(d)}"></i>#${d.id} ${esc(d.class_name)} <span>${esc(STATUS_LABEL[d.status_at] || d.status_at)} · PK ${fmt(d.position.chainage_m, 0)}</span></button>`).join('') || '<div class="muted small">Aucun défaut.</div>'}</div>`;
    box.querySelectorAll('.insp-li').forEach(b => b.onclick = () => select('defect', +b.dataset.id, { fly: true }));
  }
}

async function defectAction(d, act, mid) {
  const msg = $('twInspMsg');
  const set = (t, cls = '') => { if (msg) { msg.className = 'status-msg ' + cls; msg.textContent = t; } };
  try {
    if (act === 'focus') { viewDefect(d.id); return; }
    set('Traitement…');
    if (act === 'confirm' || act === 'reject') {
      await api(`/api/defects/${d.id}`, { method: 'PATCH', body: JSON.stringify({ status: act === 'confirm' ? 'confirmed' : 'rejected' }) });
    } else if (act === 'plan') {
      const label = d.class_name === 'D40' ? 'Réparation nid-de-poule' : d.class_name === 'D20' ? 'Reprise localisée du faïençage' : 'Pontage de fissure';
      await api('/api/maintenance', { method: 'POST', body: JSON.stringify({ segment_id: S.selectedSeg, defect_id: d.id, action_type: label }) });
    } else if (act === 'complete') {
      const r = await api(`/api/maintenance/${mid}/complete`, { method: 'POST' });
      toast({ level: 'good', title: 'Jumeau mis à jour', message: `PCI ${r.pci_before} → ${r.pci_after}` });
    }
    await Promise.all([loadNetwork(), loadState()]);
    select('defect', d.id);
    loadForecast();
  } catch (e) { set(e.message, 'error'); }
}

function drawSpark(cv, vals, thr) {
  if (!cv || !vals.length) return;
  const ctx = cv.getContext('2d'), W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  const max = Math.max(thr * 1.1, ...vals), min = 0;
  const y = v => H - 6 - (v - min) / (max - min) * (H - 12);
  ctx.strokeStyle = 'rgba(239,107,79,.5)'; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(0, y(thr)); ctx.lineTo(W, y(thr)); ctx.stroke(); ctx.setLineDash([]);
  const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, 'rgba(79,179,255,.35)'); g.addColorStop(1, 'rgba(79,179,255,0)');
  ctx.beginPath(); vals.forEach((v, i) => { const x = i / (vals.length - 1 || 1) * W; i ? ctx.lineTo(x, y(v)) : ctx.moveTo(x, y(v)); });
  ctx.strokeStyle = '#4fb3ff'; ctx.lineWidth = 1.6; ctx.stroke();
  ctx.lineTo(W, H); ctx.lineTo(0, H); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
}

// --- Explicabilité ------------------------------------------------------------
function renderExplain() {
  const st = S.state; if (!st || !has('twDeducts')) return;
  const tot = st.deduct_breakdown.reduce((a, b) => a + b.effective, 0) || 1;
  $('twDeducts').innerHTML = st.deduct_breakdown.length ? `
    <div class="ded-title">Contribution des défauts confirmés au CDV</div>
    ${st.deduct_breakdown.sort((a, b) => b.effective - a.effective).map(b => `
      <div class="ded-row"><span>#${b.id} ${esc(b.class_name)} <small>${esc(SEV_LABEL[b.severity])}</small></span>
        <div class="ded-bar"><i style="width:${(b.effective / tot * 100).toFixed(1)}%;background:${SEV_COLOR[b.severity]}"></i></div>
        <b>${fmt(b.effective, 1)}</b></div>`).join('')}` : '<div class="muted small">Aucune déduction : aucun défaut confirmé.</div>';
  $('twExplain').innerHTML = st.explanation.map(e => `<li>${esc(e)}</li>`).join('');
  $('twRecos').innerHTML = st.recommendations.length ? `<div class="ded-title">Recommandations (règles transparentes)</div>` + st.recommendations.map(r => `
    <div class="reco"><span class="reco-u u-${esc(r.urgency.replace(/\s/g, '-'))}">${esc(r.urgency)}</span><div><b>${esc(r.action)}</b><div class="muted small">${esc(r.reason)}</div></div></div>`).join('') : '';
}

// --- Télémétrie -------------------------------------------------------------------
let teleChart = null;
function renderTelemetry() {
  const st = S.state; if (!st || !window.Chart || !has('twTeleChart')) return;
  const sr = st.iot.series || { t: [], vibration: [], traffic: [] };
  const labels = sr.t.map(t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  const mean = st.iot.vibration_mean, sd = st.iot.vibration_std || 0;
  const data = {
    labels,
    datasets: [
      { label: 'Vibration (g)', data: sr.vibration, borderColor: '#4fb3ff', backgroundColor: 'rgba(79,179,255,.12)', fill: true, tension: 0.3, pointRadius: 0, borderWidth: 1.8, yAxisID: 'y' },
      { label: 'Ligne de base +3σ', data: sr.t.map(() => mean + 3 * sd), borderColor: 'rgba(239,107,79,.6)', borderDash: [5, 4], pointRadius: 0, borderWidth: 1, yAxisID: 'y' },
      { label: 'Trafic (%)', data: sr.traffic.map(v => v * 100), borderColor: '#e9c547', pointRadius: 0, borderWidth: 1.4, tension: 0.3, yAxisID: 'y2' },
    ],
  };
  if (!teleChart) {
    teleChart = new Chart($('twTeleChart'), {
      type: 'line', data,
      options: {
        responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false },
        plugins: { legend: { labels: { color: '#a9bdd0', boxWidth: 10, font: { size: 10 } } } },
        scales: {
          x: { ticks: { color: '#6f8396', maxTicksLimit: 6, font: { size: 10 } }, grid: { color: 'rgba(255,255,255,.04)' } },
          y: { position: 'left', ticks: { color: '#7fb9e6', font: { size: 10 } }, grid: { color: 'rgba(255,255,255,.05)' }, suggestedMin: 0 },
          y2: { position: 'right', min: 0, max: 100, ticks: { color: '#d8bd5a', font: { size: 10 } }, grid: { display: false } },
        },
      },
    });
  } else { teleChart.data = data; teleChart.update('none'); }
  $('twTeleStats').innerHTML = st.iot.count ? `
    <div><span>RMS</span><b>${fmt(st.iot.vibration_rms, 3)} g</b></div>
    <div><span>Écart (z)</span><b class="${Math.abs(st.iot.vibration_z) >= 3 ? 'bad' : ''}">${fmt(st.iot.vibration_z, 1)} σ</b></div>
    <div><span>Temp. moy.</span><b>${fmt(st.iot.temperature_mean, 1)} °C</b></div>
    <div><span>Humidité moy.</span><b>${fmt(st.iot.humidity_mean, 0)} %</b></div>` : '<div class="muted">Aucune mesure.</div>';
}

function teleAppend(m) {
  if (!teleChart || !S.state || S.mode !== 'live' || m.roadSegmentId !== S.selectedSeg) return;
  const d = teleChart.data;
  d.labels.push(new Date(m.timestamp).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  d.datasets[0].data.push(m.measurements.vibration);
  d.datasets[1].data.push(d.datasets[1].data[d.datasets[1].data.length - 1]);
  d.datasets[2].data.push(m.measurements.trafficLevel * 100);
  if (d.labels.length > 60) { d.labels.shift(); d.datasets.forEach(x => x.data.shift()); }
  teleChart.update('none');
}

// --- Prévision ---------------------------------------------------------------
let fcChart = null;
async function loadForecast() {
  if (!S.selectedSeg) return;
  const h = has('twHorizon') ? $('twHorizon').value : 10;
  try {
    const [fc, snaps] = await Promise.all([
      api(`/api/twin/segments/${S.selectedSeg}/forecast?horizon=${h}`),
      api(`/api/twin/segments/${S.selectedSeg}/snapshots?limit=500`),
    ]);
    S.forecast = fc; S.snaps = snaps;
    if (!S.scenario || !fc.scenarios[S.scenario]) S.scenario = fc.recommended;
    renderForecast();
  } catch (e) { $('twReco').innerHTML = `<span class="muted">Prévision indisponible : ${esc(e.message)}</span>`; }
}

function wxNote() {
  const w = S.state?.weather, eb = S.state?.indicators?.env_breakdown;
  if (!w?.available || !eb) return '';
  return `<div class="muted small">🌧 Météo réelle prise en compte : ${fmt(w.rain_30d_mm, 1)} mm de pluie sur 30 j, ${w.hot_days_30d} jour(s) ≥ 32 °C → facteur de dégradation ×${fmt(eb.total, 2)}.</div>`;
}
function renderForecast() {
  // Version simple : 2 lignes seulement, pour le segment sélectionné.
  const fc = S.forecast; if (!fc || !window.Chart) return;
  const none = fc.scenarios.do_nothing, best = fc.scenarios[fc.recommended];
  const repair = fc.recommended === 'do_nothing' ? null : best;
  const segName = fc.segment_name || '';
  $('twFcTitle').textContent = `Prévision du ${segName.split(' - ')[0]} sur ${fc.horizon_years} ans`;
  // ne garder qu'un point par an (lignes plus lisibles)
  const yearly = (arr) => fc.t.map((t, i) => ({ x: t, y: arr[i] })).filter(p => Math.abs(p.x - Math.round(p.x)) < 1e-6);
  const ds = [{ label: 'Sans réparation', data: yearly(none.p50), borderColor: '#ef6b4f', backgroundColor: '#ef6b4f', borderWidth: 3, pointRadius: 3, tension: 0.3 }];
  if (repair) ds.push({ label: 'Avec réparation', data: yearly(repair.p50), borderColor: '#3ecf8e', backgroundColor: '#3ecf8e', borderWidth: 3, pointRadius: 3, tension: 0.3 });
  $('twScnTabs').innerHTML = ds.map(d => `<span class="scn on" style="--c:${d.borderColor}"><i></i>${d.label}</span>`).join('');
  const opts = {
    responsive: true, maintainAspectRatio: false, animation: { duration: 300 }, parsing: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: { callbacks: { title: (it) => it[0].parsed.x === 0 ? "Aujourd'hui" : `Dans ${it[0].parsed.x} an(s)`, label: (it) => `${it.dataset.label} : ${fmt(it.parsed.y, 0)}/100` } },
    },
    scales: {
      x: { type: 'linear', min: 0, max: fc.horizon_years, ticks: { stepSize: 1, color: '#8399ad', font: { size: 11 }, callback: (v) => v === 0 ? "Auj." : `+${v} an${v > 1 ? 's' : ''}` }, grid: { color: 'rgba(255,255,255,.04)' } },
      y: { min: 0, max: 100, title: { display: true, text: 'Note de santé (sur 100)', color: '#8399ad', font: { size: 11 } }, ticks: { stepSize: 25, color: '#8399ad', font: { size: 11 } }, grid: { color: 'rgba(255,255,255,.06)' } },
    },
  };
  if (fcChart) fcChart.destroy();
  fcChart = new Chart($('twForecastChart'), { type: 'line', data: { datasets: ds }, options: opts });
  const cur$ = fc.assumptions.currency;
  const last = (arr) => Math.round(arr[arr.length - 1]);
  $('twReco').innerHTML = repair
    ? `<div class="reco-main">Sans réparation, la note passe de <b>${Math.round(fc.start_pci)}</b> à <b style="color:#ef6b4f">${last(none.p50)}</b> en ${fc.horizon_years} ans.
       Avec réparation maintenant, elle reste à <b style="color:#3ecf8e">${last(repair.p50)}</b>.</div>
       <div class="muted small">Coût estimé : ${fmtInt(repair.npv_total)} ${cur$} avec réparation, contre ${fmtInt(none.npv_total)} ${cur$} sans (travaux + usure des véhicules).</div>${wxNote()}`
    : `${wxNote()}<div class="reco-main">Ce segment est en bon état : aucune réparation n'est nécessaire pour l'instant. Sans entretien, la note passera de <b>${Math.round(fc.start_pci)}</b> à <b>${last(none.p50)}</b> en ${fc.horizon_years} ans.</div>`;
}

// --- Événements ----------------------------------------------------------------
const EV_ICON = { iot_anomaly: '⚠', inspection: '⌖', defect_confirmed: '✓', defect_rejected: '✕', defect_repaired: '⚒', defect_pending: '↺', maintenance_planned: '◷', maintenance_completed: '⚒', model: '⚙', system: '◈' };
async function loadEvents() {
  try { S.events = await api('/api/twin/events?limit=80'); renderEvents(); } catch { /* noop */ }
}
function simpleMsg(e) {
  if (e.kind === 'iot_anomaly' && e.data && e.data.vibration != null)
    return `Vibration inhabituelle : ${Number(e.data.vibration).toFixed(2)} g (normale ≈ ${Number(e.data.baseline).toFixed(2)} g). Possible passage de poids lourd ou défaut.`;
  return e.message;
}
function simpleTitle(e) {
  return e.kind === 'iot_anomaly' ? String(e.title).replace('Anomalie vibratoire', 'Vibration anormale') : e.title;
}
// Journal « live » : vide tant que l'utilisateur n'a pas lancé le live,
// puis alimenté au rythme du flux (une ligne par réception de mesures, une carte par alerte).
const FEED = { running: false, startedAt: null, items: [] };
function feedToggle() {
  FEED.running = !FEED.running;
  if (FEED.running) { FEED.startedAt = new Date().toISOString(); FEED.items = []; }
  const b = document.getElementById('twFeedBtn');
  if (b) { b.textContent = FEED.running ? '■ Arrêter' : '▶ Démarrer le live'; b.classList.toggle('primary', !FEED.running); }
  renderEvents();
}
function feedPush(item) {
  FEED.items.unshift(item);
  if (FEED.items.length > 60) FEED.items.length = 60;
}
function feedMeasurement(m) {
  if (!FEED.running) return;
  const top = FEED.items[0];
  const v = m.measurements.vibration, uid = m.sensorId;
  if (top && top.type === 'tick' && top.ts === m.timestamp) {
    top.count++;
    if (v > top.max) { top.max = v; top.maxUid = uid; }
    top.trafSum += m.measurements.trafficLevel;
  } else {
    feedPush({ type: 'tick', id: 'tick-' + m.timestamp, ts: m.timestamp, count: 1, max: v, maxUid: uid, trafSum: m.measurements.trafficLevel });
    renderEvents('tick-' + m.timestamp); return;
  }
  renderEvents();
}
function renderEvents(newId = null) {
  const box = $('twEvents');
  const segName = (id) => S.network?.segments.find(s => s.segment_id === id)?.name || 'Réseau';
  if (!FEED.running && !FEED.items.length) {
    box.innerHTML = `<div class="feed-empty"><div class="feed-ic">◉</div><b>Live arrêté</b>
      <span>Cliquez sur « Démarrer le live » pour suivre les mesures des capteurs et les alertes au fur et à mesure.</span></div>`;
    return;
  }
  const head = FEED.running
    ? `<div class="evt-live"><span class="sync-dot live"></span><div><b>Live en cours</b><div class="evt-m">Démarré à ${new Date(FEED.startedAt).toLocaleTimeString('fr-FR')} · ${FEED.items.filter(i => i.type === 'tick').length} réception(s) · ${FEED.items.filter(i => i.type === 'event').length} alerte(s)</div></div></div>`
    : `<div class="evt-live paused"><span class="sync-dot replay"></span><div><b>Live arrêté</b><div class="evt-m">Journal figé — cliquez sur « Démarrer le live » pour reprendre.</div></div></div>`;
  box.innerHTML = head + FEED.items.map(it => it.type === 'tick' ? `
    <div class="evt-tick ${it.id === newId ? 'is-new' : ''}">
      <span class="tick-dot"></span>
      <span class="tick-txt">${it.count} capteur(s) · trafic moyen ${Math.round(it.trafSum / it.count * 100)} % · vibration max ${fmt(it.max, 2)} g <small>(${esc(it.maxUid)})</small></span>
      <span class="evt-ago" data-ts="${esc(it.ts)}">${ago(it.ts)}</span>
    </div>` : `
    <div class="evt lv-${esc(it.e.level)} ${it.id === newId ? 'is-new' : ''}" data-seg="${it.e.segment_id || ''}">
      <div class="evt-ic">${EV_ICON[it.e.kind] || '•'}</div>
      <div class="evt-body"><div class="evt-t"><b>${esc(simpleTitle(it.e))}</b><span class="evt-ago" data-ts="${esc(it.e.ts)}">${ago(it.e.ts)}</span></div>
        <div class="evt-m">${esc(simpleMsg(it.e))}</div><div class="evt-s">${esc(segName(it.e.segment_id))}</div></div>
    </div>`).join('');
  box.querySelectorAll('.evt[data-seg]').forEach(el => el.onclick = () => { const id = +el.dataset.seg; if (id) selectSegment(id); });
  if (newId != null) box.scrollTo({ top: 0, behavior: 'smooth' });
}
// fait « avancer » les durées relatives chaque seconde
function tickEventTimes() {
  document.querySelectorAll('#twEvents .evt-ago[data-ts]').forEach(el => { if (el.dataset.ts) el.textContent = ago(el.dataset.ts); });
}
function toast(e) {
  const box = $('twToasts'); if (!box) return;
  const el = document.createElement('div');
  el.className = 'toast lv-' + (e.level || 'info');
  el.innerHTML = `<b>${esc(e.title)}</b><span>${esc(e.message || '')}</span>`;
  box.appendChild(el);
  setTimeout(() => el.classList.add('out'), 4200); setTimeout(() => el.remove(), 4800);
}

// --- Carte 2D --------------------------------------------------------------------
const M = { map: null, segLayer: null, defLayer: null, sensLayer: null, defMarkers: new Map() };
function toGeo(x, z) {
  const o = S.network.origin; const kx = 111320 * Math.cos(o.lat * Math.PI / 180);
  return [o.lat - z / 110574, o.lng + x / kx];
}
function initMap() {
  if (M.map || !window.L) return;
  M.map = L.map('twMap', { zoomControl: true, attributionControl: true });
  const dark = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', { maxZoom: 20, maxNativeZoom: 16, attribution: 'Fond &copy; Esri' });
  const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 20, maxNativeZoom: 19, attribution: 'Imagerie &copy; Esri' });
  const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' });
  dark.addTo(M.map);
  L.control.layers({ 'Sombre': dark, 'Satellite': sat, 'OSM': osm }, null, { position: 'topright' }).addTo(M.map);
  L.control.scale({ imperial: false }).addTo(M.map);
  M.segLayer = L.layerGroup().addTo(M.map); M.defLayer = L.layerGroup().addTo(M.map); M.sensLayer = L.layerGroup().addTo(M.map);
}
function renderMap() {
  if (!S.network) return;
  initMap(); if (!M.map) return;
  M.segLayer.clearLayers(); M.sensLayer.clearLayers();
  const all = [];
  S.network.segments.forEach(s => {
    const sel = s.segment_id === S.selectedSeg;
    if (sel) L.polyline(s.coords, { color: '#4fb3ff', weight: 16, opacity: 0.35 }).addTo(M.segLayer);
    const line = L.polyline(s.coords, { color: pciColor(s.pci), weight: sel ? 8 : 6, opacity: 0.95 }).addTo(M.segLayer);
    line.bindTooltip(`<b>${esc(s.name)}</b><br>PCI ${fmt(s.pci, 0)} · ${esc(s.condition.label)}<br>Risque ${fmt(s.risk.score, 0)} (${esc(s.risk.level)})`, { sticky: true });
    line.on('click', () => selectSegment(s.segment_id));
    all.push(...s.coords);
    (s.sensors_geo || []).forEach(sn => {
      const ll = toGeo(sn.local[0], sn.local[1]);
      L.marker(ll, { icon: L.divIcon({ className: '', html: `<div class="map-sensor ${sn.state}"></div>`, iconSize: [12, 12] }) })
        .addTo(M.sensLayer).bindTooltip(`${esc(sn.uid)} — ${sn.state}`).on('click', () => { selectSegment(s.segment_id, { fly: false }).then(() => select('sensor', sn.id, { fly: true })); });
    });
  });
  if (!M.fitted && all.length) { M.map.fitBounds(L.latLngBounds(all).pad(0.15)); M.fitted = true; }
  renderMapDefects();
  setTimeout(() => M.map.invalidateSize(), 50);
}
function passFilters(d) {
  const F = S.filters;
  if (!F.classes.has(d.class_name)) return false;
  const st = d.status_at || d.status;
  if (F.status && st !== F.status) return false;
  if (F.severity && d.severity !== F.severity) return false;
  if (F.severities && !F.severities.has(d.severity)) return false;
  return st !== 'rejected';
}
function renderMapDefects() {
  if (!M.map || !S.network) return;
  M.defLayer.clearLayers(); M.defMarkers.clear();
  S.network.segments.forEach(s => (s.defects || []).forEach(d => {
    if (!passFilters(d)) return;
    const ll = d.lat != null ? [d.lat, d.lng] : toGeo(d.local[0], d.local[1]);
    const mk = L.circleMarker(ll, { radius: 7, color: '#0b1016', weight: 1.5, fillColor: defectColor(d), fillOpacity: 0.95 }).addTo(M.defLayer);
    mk.bindTooltip(`<b>#${d.id} ${esc(CLASS_LABEL[d.class_name])}</b><br>${esc(SEV_LABEL[d.severity])} · ${esc(STATUS_LABEL[d.status] || d.status)}`);
    mk.on('click', async () => { if (s.segment_id !== S.selectedSeg) await selectSegment(s.segment_id, { fly: false }); select('defect', d.id, { fly: true }); });
    M.defMarkers.set(d.id, mk);
  }));
}
function highlightMapDefect(id) {
  M.defMarkers.forEach((mk, did) => mk.setStyle({ radius: did === id ? 11 : 7, weight: did === id ? 3 : 1.5, color: did === id ? '#ffffff' : '#0b1016' }));
}

// --- Barre du temps : passé (relecture) · aujourd'hui (live) · futur (projection) ---
const NOW_POS = 700, FUT_YEARS = 10;
async function loadTimeline() {
  try {
    S.timeline = await api('/api/twin/timeline');
    const t0 = new Date(S.timeline.start).getTime() - 3600e3, t1 = Date.now();
    S.timeline.t0 = t0; S.timeline.t1 = t1;
    $('twTimeMarks').innerHTML = S.timeline.marks.map(m => {
      const p = clamp((new Date(m.ts).getTime() - t0) / (t1 - t0), 0, 1) * NOW_POS / 10;
      return `<i class="mk ${m.kind}" style="left:${p}%" title="${esc(m.label)} — ${fmtDate(m.ts)}"></i>`;
    }).join('');
  } catch { /* noop */ }
}
function sliderToTime(v) { const T = S.timeline; return new Date(T.t0 + (T.t1 - T.t0) * v / NOW_POS); }
let replayTimer = 0;
function onTimeInput() { applyTimeValue(+$('twTime').value, true); }
async function applyTimeValue(v, debounce = false) {
  if (Math.abs(v - NOW_POS) <= 4) { if (S.mode !== 'live') await goLive(false); return; }
  if (v > NOW_POS) { await enterFuture((v - NOW_POS) / (1000 - NOW_POS) * FUT_YEARS); return; }
  if (!S.timeline) return;
  const t = sliderToTime(v);
  $('twTimeLabel').textContent = t.toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
  clearTimeout(replayTimer);
  if (debounce) replayTimer = setTimeout(() => enterReplay(t), 160); else await enterReplay(t);
}
function setModePill(mode, text) { $('twModePill').className = 'mode-pill ' + mode; $('twModePill').textContent = text; $('twLiveBtn').classList.toggle('live', mode === 'live'); $('twScnToggle').style.display = mode === 'future' ? 'flex' : 'none'; }
async function enterReplay(t) {
  if (S.mode === 'future') leaveFuture();
  S.mode = 'replay'; S.replayAt = t.toISOString().replace(/\.\d+Z$/, 'Z');
  setModePill('replay', 'RELECTURE');
  G.vehicles.forEach(v => G.groups.traffic.remove(v.mesh)); G.vehicles = [];
  await loadNetwork(); await loadState();
  renderSync(); renderEvents();
}
async function goLive(stop = true) {
  if (stop) stopPlay();
  if (S.mode === 'future') leaveFuture();
  S.mode = 'live'; S.replayAt = null;
  $('twTime').value = NOW_POS; $('twTimeLabel').textContent = 'Temps réel';
  setModePill('live', 'LIVE');
  await loadNetwork(); await loadState(); renderSync(); renderEvents();
}

// Projection : PCI médian (Monte-Carlo) de chaque segment, croissance des défauts,
// apparition de nouveaux défauts probables. Deux hypothèses : sans entretien / avec entretien conseillé.
async function ensureForecasts() {
  if (S.fcAll) return S.fcAll;
  const list = await Promise.all(S.network.segments.map(s => api(`/api/twin/segments/${s.segment_id}/forecast?horizon=${FUT_YEARS}`)));
  S.fcAll = Object.fromEntries(list.map(f => [f.segment_id, f]));
  return S.fcAll;
}
function interpAt(T, arr, y) { const i = T.findIndex(t => t >= y); if (i <= 0) return arr[0]; const k = (y - T[i - 1]) / (T[i] - T[i - 1]); return arr[i - 1] + (arr[i] - arr[i - 1]) * k; }
async function enterFuture(years) {
  if (S.mode === 'replay') { S.mode = 'live'; S.replayAt = null; await loadNetwork(); await loadState(); }
  S.mode = 'future'; S.futureYears = years;
  setModePill('future', 'PROJECTION');
  const d = new Date(Date.now() + years * 365.25 * 864e5);
  $('twTimeLabel').textContent = `${d.toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' })} (+${fmt(years, 1)} an)`;
  try { await ensureForecasts(); } catch (e) { toast({ level: 'high', title: 'Projection indisponible', message: e.message }); return; }
  applyFuture(); renderSync(); renderEvents();
}
function applyFuture() {
  const y = S.futureYears;
  S.network.segments.forEach(s => {
    const fc = S.fcAll?.[s.segment_id]; if (!fc) return;
    const key = S.futureScn === 'best' ? fc.recommended : 'do_nothing';
    const sc = fc.scenarios[key];
    const repaired = key !== 'do_nothing' && sc.actions.some(a => a.t <= y + 1e-6);
    const growth = repaired ? 1 : Math.min(1.9, 1 + 0.025 * (fc.env_factor || 1.2) * y * 12);
    s._f = { pci: interpAt(fc.t, sc.p50, y), growth, repaired, key };
  });
  updateNetworkVisuals();
  // défauts existants : grossissent (sans entretien) ou disparaissent (réparés)
  const sel = S.network.segments.find(s => s.segment_id === S.selectedSeg);
  G.defectObjs.forEach(o => {
    const st = o.d.status_at;
    const rep = sel?._f?.repaired && st === 'confirmed';
    o.decal.visible = !rep; o.pin.visible = !rep;
    o.decal.scale.setScalar(rep ? 1 : Math.sqrt(sel?._f?.growth || 1));
  });
  buildFutureDefects();
  renderFutureState();
}
function buildFutureDefects() {
  disposeGroup(G.groups.future);
  S.network.segments.forEach(s => {
    if (!s._f || s._f.repaired) return;
    const n = clamp(Math.floor((s.pci - s._f.pci) / 9), 0, 12);
    if (!n) return;
    const f = segFrame(s.geometry), W = s.geometry.width_m, R = rng(s.segment_id * 97);
    for (let k = 0; k < n; k++) {
      const M = s.geometry.median_m || 0;
      const t = 0.05 + R() * 0.9, pot = R() < 0.45;
      const lat = M > 0 ? (R() < 0.5 ? -1 : 1) * (M / 2 + 0.8 + R() * ((W - M) / 2 - 1.6)) : (R() - 0.5) * (W - 2);
      const x = f.ax + f.dx * f.L * t + f.rx * lat, z = f.az + f.dz * f.L * t + f.rz * lat;
      const grp = new THREE.Group(); grp.position.set(x, 0, z);
      const r = 0.4 + R() * 0.7;
      const mark = pot
        ? new THREE.Mesh(new THREE.CircleGeometry(r, 16), new THREE.MeshStandardMaterial({ color: 0x18181a, roughness: 1, transparent: true, opacity: 0.85, polygonOffset: true, polygonOffsetFactor: -2 }))
        : new THREE.Mesh(new THREE.PlaneGeometry(0.12, 2 + R() * 3), new THREE.MeshStandardMaterial({ color: 0x111113, roughness: 1, transparent: true, opacity: 0.85, polygonOffset: true, polygonOffsetFactor: -2 }));
      mark.rotation.x = -Math.PI / 2; mark.rotation.z = pot ? 0 : -f.rot + (R() < 0.5 ? 0 : Math.PI / 2); mark.position.y = 0.08;
      const ring = new THREE.Mesh(new THREE.RingGeometry(1.4, 1.7, 32), new THREE.MeshBasicMaterial({ color: 0xb28dff, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide }));
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.12;
      grp.add(mark, ring);
      G.groups.future.add(grp);
    }
  });
}
function leaveFuture() {
  S.network?.segments.forEach(s => { delete s._f; });
  disposeGroup(G.groups.future);
  G.defectObjs.forEach(o => { o.decal.visible = true; o.pin.visible = true; o.decal.scale.setScalar(1); });
}
function renderFutureState() {
  const s = S.network.segments.find(x => x.segment_id === S.selectedSeg); if (!s?._f) return;
  const p = s._f.pci, c = conditionOf(p);
  const arc = $('twGaugeArc'); const L = arc.getTotalLength?.() || 150;
  arc.style.strokeDasharray = `${L}`; arc.style.strokeDashoffset = `${L * (1 - p / 100)}`; arc.style.stroke = c.color;
  $('twGaugeNum').textContent = fmt(p, 0);
  $('twCondLabel').textContent = c.label; $('twCondLabel').style.color = c.color;
  $('twCondSub').textContent = `Projection simulée dans ${fmt(S.futureYears, 1)} an(s) — ${s._f.key === 'do_nothing' ? 'sans entretien' : 'avec entretien conseillé'}`;
  // indicateurs projetés (mêmes formules que le moteur)
  const fc = S.fcAll?.[s.segment_id], sc = fc?.scenarios[s._f.key];
  const tr = s.traffic_last ?? 0.4;
  const risk = 100 * (1 / (1 + Math.exp(-(55 - p) / 8))) * (0.5 + 0.5 * tr);
  const lvl = risk >= 60 ? 'critique' : risk >= 35 ? 'élevé' : risk >= 15 ? 'modéré' : 'faible';
  $('twRisk').innerHTML = `<span class="risk-${lvl.replace(/é/g, 'e')}">${fmt(risk, 0)}</span> <small>${lvl}</small>`;
  const ytc = sc?.years_to_critical;
  $('twRul').innerHTML = ytc == null ? '> 10 <small>ans</small>' : (ytc - S.futureYears <= 0 ? '<span class="risk-critique">atteint</span>' : `${fmt(ytc - S.futureYears, 1)} <small>ans</small>`);
  const projN = s._f.repaired ? 0 : clamp(Math.floor((s.pci - p) / 9), 0, 12);
  const conf = s._f.repaired ? 0 : (s.confirmed_defects || 0);
  $('twDefects').innerHTML = `${conf} <small>actuels</small> · ${projN} <small>projetés</small>`;
  const pr = p < 40 ? 'critique' : p < 55 ? 'haute' : p < 70 ? 'moyenne' : 'basse';
  const pb = $('twStatePriority'); pb.className = 'badge ' + (PRIORITY_BADGE[pr] || 'muted'); pb.textContent = 'Priorité ' + pr;
}
let playIv = 0;
function stopPlay() { clearInterval(playIv); playIv = 0; $('twPlayBtn').textContent = '▶'; }
function togglePlay() {
  if (playIv) { stopPlay(); return; }
  let v = +$('twTime').value; if (v >= 995) v = 0;
  $('twPlayBtn').textContent = '❚❚';
  let busy = false;
  playIv = setInterval(async () => {
    if (busy) return; busy = true;
    v += v < NOW_POS ? 18 : 4;
    if (v >= 1000) { v = 1000; stopPlay(); }
    $('twTime').value = v;
    try { await applyTimeValue(v); } finally { busy = false; }
  }, 160);
}

// --- Fiche modèle ------------------------------------------------------------
const MODEL_FIELDS = [
  ['thresholds.pci_intervention', "Seuil d'intervention (PCI)"], ['thresholds.pci_critical', 'Seuil critique (PCI)'],
  ['secondary_deduct_factor', 'Facteur déductions secondaires'], ['growth_rate_per_month', 'Croissance défauts / mois'],
  ['deterioration.base_rate', 'Taux de dégradation de base (PCI/an)'], ['deterioration.sigma', 'Incertitude σ (Monte-Carlo)'],
  ['economics.discount_rate', "Taux d'actualisation"], ['economics.unit_costs.overlay_m2', 'Coût rechargement (TND/m²)'],
  ['economics.unit_costs.pothole_patch_m2', 'Coût réparation nid-de-poule (TND/m²)'], ['thresholds.z_anomaly', 'Seuil anomalie IoT (σ)'],
];
const getPath = (o, p) => p.split('.').reduce((a, k) => a?.[k], o);
async function openModel() {
  const card = await api('/api/twin/model');
  $('twModelBody').innerHTML = `
    <div class="model-grid">
      <div>
        <h4>Formules</h4>
        ${Object.entries(card.formulas).map(([k, v]) => `<div class="formula"><span>${esc(k.toUpperCase())}</span>${esc(v)}</div>`).join('')}
        <h4>Hypothèses & limites</h4>
        <ul class="explain-list">${card.assumptions.map(a => `<li>${esc(a)}</li>`).join('')}</ul>
      </div>
      <div>
        <h4>Paramètres (configurables)</h4>
        ${MODEL_FIELDS.map(([p, l]) => `<div class="form-row inline"><label>${esc(l)}</label><input type="number" step="any" data-p="${p}" value="${getPath(card.config, p)}"></div>`).join('')}
        <h4>Échelle d'état (ASTM D6433)</h4>
        <div class="scale">${card.condition_scale.map(c => `<span style="background:${c.color}">${c.min}+ ${esc(c.label)}</span>`).join('')}</div>
        <div class="muted small" style="margin-top:8px">Modification réservée aux rôles admin / gestionnaire. Version du moteur : v${esc(card.version)}.</div>
      </div>
    </div>`;
  $('twModelMsg').textContent = '';
  $('twModelModal').classList.add('show');
}
async function saveModel() {
  const patch = {};
  $('twModelBody').querySelectorAll('input[data-p]').forEach(inp => {
    const keys = inp.dataset.p.split('.'); let o = patch;
    keys.slice(0, -1).forEach(k => { o[k] = o[k] || {}; o = o[k]; });
    o[keys[keys.length - 1]] = parseFloat(inp.value);
  });
  const msg = $('twModelMsg');
  try {
    await api('/api/twin/model', { method: 'PUT', body: JSON.stringify(patch) });
    msg.className = 'status-msg success'; msg.textContent = 'Paramètres enregistrés — jumeau recalculé.';
    await Promise.all([loadNetwork(), loadState()]); loadForecast();
  } catch (e) { msg.className = 'status-msg error'; msg.textContent = e.message; }
}

// ---------------------------------------------------------------------------
// WebSocket (relayé par app.js)
// ---------------------------------------------------------------------------
let reloadTimer = 0;
window.addEventListener('srt:wsstatus', (e) => { S.wsOpen = e.detail === 'open'; renderSync(); });
window.addEventListener('srt:ws', (e) => {
  const msg = e.detail; if (!msg || !S.started) return;
  if (msg.type === 'hello') { S.wsOpen = true; }
  if (msg.type === 'twin_state') {
    S.lastSync = Date.now();
    if (S.mode !== 'live' || !S.network) { renderSync(); return; }
    const byId = new Map(msg.data.segments.map(s => [s.segment_id, s]));
    let pciChanged = false;
    S.network.segments.forEach(s => {
      const n = byId.get(s.segment_id); if (!n) return;
      if (Math.abs(n.pci - s.pci) >= 0.1) pciChanged = true;
      Object.assign(s, n);
      n.sensors.forEach(sn => updateSensorVisual(sn.id, sn.state, sn.vibration, sn.traffic));
      liveUpdateState(n);
    });
    S.network.network = msg.data.network;
    renderStatusBar(); renderSegTabs();
    updateNetworkVisuals(!pciChanged); if (pciChanged) renderMap();
  } else if (msg.type === 'iot_measurement') {
    if (S.mode !== 'live') return;
    sensorPulse(msg.data.sensor_db_id, msg.data.measurements.vibration);
    updateSensorVisual(msg.data.sensor_db_id, 'live', msg.data.measurements.vibration, msg.data.measurements.trafficLevel);
    teleAppend(msg.data);
    feedMeasurement(msg.data);
  } else if (msg.type === 'weather') {
    S.weather = msg.data; renderWeather();
  } else if (msg.type === 'twin_event') {
    S.events.unshift(msg.data); S.events = S.events.slice(0, 120);
    if (FEED.running) { feedPush({ type: 'event', id: 'evt-' + msg.data.id, e: msg.data }); renderEvents('evt-' + msg.data.id); }
    if (S.visible) toast(msg.data);
  } else if (msg.type === 'twin_update') {
    S.fcAll = null;
    if (S.mode !== 'live') return;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(async () => {
      await loadNetwork();
      if (msg.data.segment_id === S.selectedSeg) { await loadState(); loadForecast(); }
    }, 250);
  }
});

// ---------------------------------------------------------------------------
// Démarrage
// ---------------------------------------------------------------------------
async function start() {
  if (S.started) return;
  S.started = true;
  initScene();
  // UI bindings
  $('twLayers').querySelectorAll('input[data-layer]').forEach(inp => inp.onchange = () => { S.layers[inp.dataset.layer] = inp.checked; applyLayers(); });
  document.querySelectorAll('.tw-views button').forEach(b => b.onclick = () => {
    const v = b.dataset.view;
    if (v === 'drive') { toggleDrive(); return; }
    if (G.drive) stopDrive();
    ({ network: viewNetwork, segment: () => viewSegment(), top: viewTop, street: viewStreet })[v]();
  });
  $('twLiveBtn').onclick = goLive;
  $('twFeedBtn').onclick = feedToggle; $('twPlayBtn').onclick = togglePlay;
  $('twTime').addEventListener('input', onTimeInput);
  document.querySelectorAll('#twScnToggle button').forEach(b => b.onclick = () => {
    S.futureScn = b.dataset.scn; document.querySelectorAll('#twScnToggle button').forEach(x => x.classList.toggle('on', x === b));
    if (S.mode === 'future') applyFuture();
  });
  document.querySelectorAll('#twSevChips .chip').forEach(c => c.onclick = () => {
    c.classList.toggle('on'); const v = c.dataset.sev; S.filters.severities.has(v) ? S.filters.severities.delete(v) : S.filters.severities.add(v);
    renderMapDefects(); buildDefects(S.state); if (S.mode === 'future') applyFuture();
  });
  document.querySelectorAll('#twClsChips .chip').forEach(c => c.onclick = () => {
    c.classList.toggle('on'); c.dataset.cls.split(',').forEach(v => c.classList.contains('on') ? S.filters.classes.add(v) : S.filters.classes.delete(v));
    renderMapDefects(); buildDefects(S.state); if (S.mode === 'future') applyFuture();
  });
  $('twLayersToggle').onclick = () => $('twLayers').classList.toggle('collapsed');
  $('twHorizon').onchange = loadForecast;
  $('twModelBtn').onclick = openModel; $('twModelClose').onclick = () => $('twModelModal').classList.remove('show'); $('twModelSave').onclick = saveModel;
  document.querySelectorAll('.tw-events .seg-toggle button').forEach(b => b.onclick = () => {
    S.evScope = b.dataset.scope; document.querySelectorAll('.tw-events .seg-toggle button').forEach(x => x.classList.toggle('on', x === b)); renderEvents();
  });
  $('twMapFilters').querySelectorAll('.chip').forEach(c => c.onclick = () => {
    c.classList.toggle('on'); const v = c.dataset.v;
    if (S.filters.classes.has(v)) S.filters.classes.delete(v); else S.filters.classes.add(v);
    renderMapDefects(); buildDefects(S.state);
  });
  $('twFilterStatus').onchange = (e) => { S.filters.status = e.target.value; renderMapDefects(); buildDefects(S.state); };
  $('twFilterSev').onchange = (e) => { S.filters.severity = e.target.value; renderMapDefects(); buildDefects(S.state); };
  $('globalSegment')?.addEventListener('change', (e) => { const id = +e.target.value; if (id && id !== S.selectedSeg && S.visible) selectSegment(id); });
  setInterval(() => { if (S.visible) { renderSync(); tickEventTimes(); } }, 1000);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && G.drive) stopDrive(); });

  try {
    await loadNetwork();
    const gs = +($('globalSegment')?.value || 0);
    const first = S.network.segments.find(s => s.segment_id === gs) || S.network.segments[0];
    S.selectedSeg = first?.segment_id;
    await loadState();
    viewNetwork();
    setTimeout(() => viewSegment(), 1700);
    loadForecast(); renderEvents(); loadTimeline(); loadWeather();
    setInterval(loadWeather, 600000);
  } catch (e) {
    $('twLoading').innerHTML = `<span class="error">Impossible de charger le jumeau : ${esc(e.message)}</span>`;
    return;
  }
  $('twLoading').classList.add('hide');
}

window.addEventListener('srt:page', (e) => {
  S.visible = e.detail === 'twin';
  if (S.visible) {
    start().then(() => {
      resize(); G.clock.getDelta();
      if (M.map) setTimeout(() => M.map.invalidateSize(), 60);
      const gs = +($('globalSegment')?.value || 0);
      if (gs && gs !== S.selectedSeg && S.network) selectSegment(gs);
      loadTimeline();
    });
  } else if (G.drive) stopDrive();
});
// au cas où la page twin serait déjà active au chargement du module
if (document.getElementById('page-twin')?.classList.contains('active')) window.dispatchEvent(new CustomEvent('srt:page', { detail: 'twin' }));
window.__srtTwin = { S, G };
