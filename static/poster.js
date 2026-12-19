/* SmartRoad Twin — affiche « route physique ↔ jumeau numérique »
 * À gauche : le bloc urbain réaliste (même générateur que la scène 3D du jumeau).
 * À droite : le même bloc en hologramme (arêtes + points lumineux), relié par des flux de données.
 */
import * as THREE from 'three';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildCity, vehicleGeometry, VEHICLE_MAT, groundTexture, rng } from './twin-city.js?v=6';

const host = document.getElementById('stage');
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.9;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
host.appendChild(renderer.domElement);
const labels = new CSS2DRenderer(); labels.setSize(innerWidth, innerHeight); labels.domElement.className = 'labels';
document.body.appendChild(labels.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x020814);
// pas de brouillard : il éteindrait les lignes de l'hologramme
const camera = new THREE.PerspectiveCamera(32, innerWidth / innerHeight, 1, 4000);

// ---- Fond : dégradé + poussière de données
{
  const c = document.createElement('canvas'); c.width = 2; c.height = 512;
  const g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 512);
  gr.addColorStop(0, '#04122a'); gr.addColorStop(0.55, '#020a18'); gr.addColorStop(1, '#01040b');
  g.fillStyle = gr; g.fillRect(0, 0, 2, 512);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; scene.background = t;
}
function glowSprite() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.25, 'rgba(160,235,255,.9)'); r.addColorStop(1, 'rgba(60,200,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}
const SPRITE = glowSprite();
{
  const n = 1800, pos = new Float32Array(n * 3), R = rng(7);
  for (let i = 0; i < n; i++) { pos[i * 3] = (R() - 0.5) * 2200; pos[i * 3 + 1] = R() * 700 - 120; pos[i * 3 + 2] = -300 - R() * 1200; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  scene.add(new THREE.Points(g, new THREE.PointsMaterial({ size: 3, map: SPRITE, color: 0x3fb8ff, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending })));
}

// ---- Éclairage dramatique (côté réel)
scene.add(new THREE.HemisphereLight(0x9cc8ff, 0x10141c, 0.9));
const key = new THREE.DirectionalLight(0xfff0d8, 3.2); key.position.set(-260, 320, 180); key.castShadow = true;
key.shadow.mapSize.set(2048, 2048); Object.assign(key.shadow.camera, { left: -220, right: 220, top: 220, bottom: -220, near: 10, far: 1200 });
key.target.position.set(-170, 0, 0); scene.add(key, key.target);
const rim = new THREE.DirectionalLight(0x3fd8ff, 1.6); rim.position.set(200, 120, -300); scene.add(rim);

// ---- Réseau compact : un tronçon de boulevard (entrée, centre, sortie)
function segFrame(g) {
  const [ax, az] = g.start, [bx, bz] = g.end, dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz) || 1;
  return { ax, az, bx, bz, dx: dx / L, dz: dz / L, L, mx: (ax + bx) / 2, mz: (az + bz) / 2, rot: Math.atan2(dx, dz), rx: -dz / L, rz: dx / L };
}
const geom = (z0, z1) => ({ start: [0, z0], end: [0, z1], width_m: 14, lanes: 4, lane_width_m: 3.5 });
const net = { segments: [
  { segment_id: 1, geometry: geom(-120, -70), meta: { speed_limit_kmh: 70 } },
  { segment_id: 2, geometry: geom(-70, 75), meta: { speed_limit_kmh: 50 } },
  { segment_id: 3, geometry: geom(75, 120), meta: { speed_limit_kmh: 80 } },
] };
const pts = [[0, -120], [0, -70], [0, 75], [0, 120]];
const path = { segs: [], length: 0 };
for (let i = 1; i < pts.length; i++) { const L = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); path.segs.push({ ax: pts[i - 1][0], az: pts[i - 1][1], dx: 0, dz: 1, L, s0: path.length }); path.length += L; }
const pathAt = (s) => { const q = path.segs.find(q => s <= q.s0 + q.L) || path.segs[path.segs.length - 1]; return { x: q.ax, z: q.az + (s - q.s0), dx: 0, dz: 1 }; };
const city = buildCity(net, { segFrame, path, pathAt, sensors: [[9.2, -10], [-9.2, 40]], gateways: [], distToNetwork: (x) => Math.abs(x), compact: true });

// bloc réel : chaussée + ville + véhicules + capteurs + socle
const real = new THREE.Group();
real.add(city.road, city.city);
const carCols = [0xf4f4f4, 0x1d1f22, 0xb3202a, 0x1f4e8c, 0x8d99a6, 0xd9d4c5];
const cars = [];
[[5.25, -95, 1, 'car'], [1.75, -40, 1, 'van'], [5.25, 10, 1, 'bus'], [1.75, 55, 1, 'car'], [-1.75, 90, -1, 'car'], [-5.25, 30, -1, 'truck'], [-1.75, -20, -1, 'car'], [-5.25, -80, -1, 'car']]
  .forEach(([x, z, dir, type], i) => {
    const m = new THREE.Mesh(vehicleGeometry(type, carCols[i % carCols.length]), VEHICLE_MAT);
    m.position.set(dir > 0 ? -Math.abs(x) : Math.abs(x), 0.06, z); // circulation à droite
    m.rotation.y = dir > 0 ? 0 : Math.PI; m.castShadow = true; real.add(m); cars.push(m);
  });
const sensorMat = new THREE.MeshStandardMaterial({ color: 0xd5dade, metalness: 0.5, roughness: 0.4 });
[[9.2, -10], [-9.2, 40]].forEach(([x, z]) => {
  const p = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 4.6, 8), sensorMat); p.position.set(x, 2.45, z); p.castShadow = true;
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 8), new THREE.MeshStandardMaterial({ color: 0x3ecf8e, emissive: 0x3ecf8e, emissiveIntensity: 2 })); led.position.set(x, 5, z);
  real.add(p, led);
});
// nid-de-poule et faïençage visibles sur la chaussée réelle
const hole = new THREE.Mesh(new THREE.CircleGeometry(0.9, 18), new THREE.MeshStandardMaterial({ color: 0x121214, roughness: 1, polygonOffset: true, polygonOffsetFactor: -3 }));
hole.rotation.x = -Math.PI / 2; hole.position.set(-3, 0.08, -35); real.add(hole);
// socle (sol circulaire qui s'estompe)
function discTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 512;
  const g = c.getContext('2d'), r = g.createRadialGradient(256, 256, 120, 256, 256, 256);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 512, 512);
  return new THREE.CanvasTexture(c);
}
const gt = groundTexture(); gt.repeat.set(14, 14);
const base = new THREE.Mesh(new THREE.CircleGeometry(150, 64), new THREE.MeshStandardMaterial({ map: gt, alphaMap: discTexture(), transparent: true, roughness: 1 }));
base.rotation.x = -Math.PI / 2; base.receiveShadow = true; real.add(base);
real.traverse(o => { if (o.isMesh && o !== base) o.receiveShadow = true; });

// ---- Hologramme : arêtes + fils de fer + points lumineux
const HOLO = 0x3fd8ff;
function hologram(src) {
  const g = new THREE.Group();
  const lineMat = new THREE.LineBasicMaterial({ color: 0x5fe3ff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });
  const wireMat = new THREE.MeshBasicMaterial({ color: HOLO, wireframe: true, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false });
  const fillMat = new THREE.MeshBasicMaterial({ color: 0x0e5d96, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const P = [], v = new THREE.Vector3(), R = rng(3);
  src.updateMatrixWorld(true);
  src.traverse(o => {
    if (o === base) return;
    if (o.isInstancedMesh) {
      const m = new THREE.InstancedMesh(o.geometry, wireMat, o.count); m.instanceMatrix = o.instanceMatrix;
      m.matrixAutoUpdate = false; m.matrix.copy(o.matrixWorld); g.add(m);
    } else if (o.isMesh && o.geometry) {
      const big = o.geometry.attributes.position.count > 5000;
      const e = new THREE.LineSegments(new THREE.EdgesGeometry(o.geometry, 30), lineMat);
      e.matrixAutoUpdate = false; e.matrix.copy(o.matrixWorld); g.add(e);
      const f = new THREE.Mesh(o.geometry, fillMat); f.matrixAutoUpdate = false; f.matrix.copy(o.matrixWorld); g.add(f);
      const pos = o.geometry.attributes.position, step = big ? 4 : 2;
      for (let i = 0; i < pos.count; i += step) { if (R() < (big ? 0.5 : 0.35)) { v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld); P.push(v.x, v.y, v.z); } }
    }
  });
  // lignes de voies et grille au sol
  const lanePts = [];
  [-7, -3.5, 0, 3.5, 7].forEach(x => lanePts.push(x, 0.1, -120, x, 0.1, 120));
  const lanes = new THREE.BufferGeometry(); lanes.setAttribute('position', new THREE.Float32BufferAttribute(lanePts, 3));
  g.add(new THREE.LineSegments(lanes, new THREE.LineBasicMaterial({ color: 0x9ff0ff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending })));
  const grid = new THREE.PolarGridHelper(150, 16, 10, 96, 0x1f7fb0, 0x0e3f60);
  grid.material.transparent = true; grid.material.opacity = 0.45; grid.material.blending = THREE.AdditiveBlending; g.add(grid);
  const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  const pm = new THREE.PointsMaterial({ size: 2.6, map: SPRITE, color: 0x8fefff, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending });
  g.add(new THREE.Points(pg, pm));
  g.userData.pointsMat = pm; g.userData.lineMat = lineMat;
  return g;
}
const twin = hologram(real);

// ---- Mise en page : les deux blocs côte à côte, en légère diagonale
const L = new THREE.Group(), Rg = new THREE.Group();
L.add(real); Rg.add(twin);
L.position.set(-165, 0, 0); Rg.position.set(165, 0, 0);
L.rotation.y = Rg.rotation.y = -0.55;
scene.add(L, Rg);

// anneau de scan qui parcourt l'hologramme
const scan = new THREE.Mesh(new THREE.RingGeometry(10, 12, 96), new THREE.MeshBasicMaterial({ color: HOLO, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
scan.rotation.x = -Math.PI / 2; scan.position.y = 0.3; Rg.add(scan);

// ---- Flux de données réel → jumeau (arcs + paquets)
const flows = [];
const flowMat = new THREE.LineBasicMaterial({ color: HOLO, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending });
[[-120, 30, -40], [-150, 45, 20], [-185, 26, 60]].forEach(([x, y, z], i) => {
  const a = new THREE.Vector3(x, y, z), b = new THREE.Vector3(x + 300 + i * 10, y + 8, z - 20), m = a.clone().lerp(b, 0.5); m.y += 70 + i * 15;
  const curve = new THREE.QuadraticBezierCurve3(a, m, b);
  scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(80)), flowMat));
  for (let k = 0; k < 3; k++) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: SPRITE, color: 0xbff6ff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    s.scale.setScalar(7); scene.add(s); flows.push({ s, curve, t: k / 3 + i * 0.1 });
  }
});

// ---- Données affichées sur le jumeau (live si disponible)
function callout(html, x, y, z) {
  const el = document.createElement('div'); el.className = 'callout'; el.innerHTML = html;
  const o = new CSS2DObject(el); o.position.set(x, y, z); Rg.add(o); return el;
}
const C = {
  pci: callout('<b>État de la route</b><i>PCI —</i>', -40, 62, -60),
  defect: callout('<b>Défaut détecté · IA</b><i>Nid-de-poule</i>', -45, 4, -10),
  sensor: callout('<b>Capteur IoT · B1</b><i>— g</i>', 45, 22, -20),
  fc: callout('<b>Projection 10 ans</b><i>sans entretien : —</i>', 60, 48, 110),
};
async function loadData() {
  try {
    const net = await (await fetch('/api/twin/network')).json();
    const b = net.segments.find(s => s.segment_id === 2) || net.segments[0];
    const a = net.segments.find(s => s.segment_id === 1) || b;
    C.pci.innerHTML = `<b>État de la route · ${b.name.split(' - ')[0]}</b><i>PCI ${Math.round(b.pci)} · ${b.condition.label}</i>`;
    const sn = b.sensors?.[0];
    if (sn?.vibration != null) C.sensor.innerHTML = `<b>Capteur IoT · ${sn.uid}</b><i>${sn.vibration.toFixed(2)} g · trafic ${Math.round((sn.traffic || 0) * 100)} %</i>`;
    const d = (a.defects || []).find(x => x.class_name === 'D40');
    if (d) C.defect.innerHTML = `<b>Défaut détecté · IA</b><i>${d.class_label || 'Nid-de-poule'} · ${d.severity === 'high' ? 'grave' : 'moyen'}</i>`;
    const fc = await (await fetch(`/api/twin/segments/${a.segment_id}/forecast?horizon=10`)).json();
    C.fc.innerHTML = `<b>Projection 10 ans · ${a.name.split(' - ')[0]}</b><i>${Math.round(fc.start_pci)} → ${Math.round(fc.scenarios.do_nothing.final_pci)} sans entretien</i>`;
  } catch { /* données statiques de démonstration */ }
}
loadData(); setInterval(loadData, 5000);

// ---- Caméra & animation
// Navigation : molette = zoom (vers le curseur), clic gauche = tourner, clic droit = déplacer
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.dampingFactor = 0.08; controls.zoomToCursor = true;
controls.minDistance = 25; controls.maxDistance = 1300; controls.maxPolarAngle = Math.PI / 2 - 0.05;
const HOME = { pos: new THREE.Vector3(), tgt: new THREE.Vector3(0, -10, 0) };
function homeView() { const d = innerWidth / innerHeight < 1.5 ? 700 : 520; HOME.pos.set(0, d * 0.5, d); HOME.d = HOME.pos.distanceTo(HOME.tgt); }
function frame() {
  const w = innerWidth, h = innerHeight;
  camera.aspect = w / h; camera.updateProjectionMatrix();
  renderer.setSize(w, h); labels.setSize(w, h);
}
homeView(); camera.position.copy(HOME.pos); controls.target.copy(HOME.tgt); controls.update();
addEventListener('resize', () => { frame(); homeView(); }); frame();
// vol de caméra animé
let fly = null;
const ease = (k) => k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
function flyTo(pos, tgt, dur = 1.4) { fly = { t: 0, dur, p0: camera.position.clone(), p1: pos.clone(), t0: controls.target.clone(), t1: tgt.clone() }; }
function zoomOn(group, dist = 210) {
  const c = group.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 10, 0));
  flyTo(c.clone().add(new THREE.Vector3(dist * 0.25, dist * 0.55, dist * 0.8)), c);
}
renderer.domElement.addEventListener('pointerdown', () => { fly = null; });
// double-clic : zoom sur le côté cliqué
renderer.domElement.addEventListener('dblclick', (e) => zoomOn(e.clientX > innerWidth / 2 ? Rg : L, 160));
document.getElementById('btnZoomTwin').onclick = () => zoomOn(Rg);
document.getElementById('btnZoomReal').onclick = () => zoomOn(L);
document.getElementById('btnHome').onclick = () => flyTo(HOME.pos, HOME.tgt);
let paused = false, t = 0;
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const clock = new THREE.Clock();
function loop() {
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, clock.getDelta());
  if (!paused) t += dt;
  if (fly) { fly.t += dt / fly.dur; const k = ease(Math.min(1, fly.t)); camera.position.lerpVectors(fly.p0, fly.p1, k); controls.target.lerpVectors(fly.t0, fly.t1, k); if (fly.t >= 1) fly = null; }
  controls.update();
  // zoomé : on masque les textes de l'affiche et on calme le balancement
  const zf = clamp01((camera.position.distanceTo(controls.target) - 150) / (HOME.d - 150));
  document.body.classList.toggle('zoomed', zf < 0.75);
  const sway = Math.sin(t * 0.25) * 0.12 * zf;
  L.rotation.y = -0.55 + sway; Rg.rotation.y = -0.55 + sway;
  twin.userData.pointsMat.opacity = 0.7 + 0.25 * Math.sin(t * 2.2);
  twin.userData.lineMat.opacity = 0.45 + 0.12 * Math.sin(t * 1.3);
  const sc = (t * 0.35) % 1; scan.scale.setScalar(1 + sc * 12); scan.material.opacity = 0.6 * (1 - sc);
  flows.forEach(f => { f.t = (f.t + dt * 0.25) % 1; f.s.position.copy(f.curve.getPoint(f.t)); f.s.material.opacity = Math.sin(f.t * Math.PI); });
  renderer.render(scene, camera); labels.render(scene, camera);
}
loop();
document.getElementById('btnPause').onclick = (e) => { paused = !paused; e.target.textContent = paused ? 'Lecture' : 'Pause'; };

// ---- Export PNG : rendu WebGL + textes de l'affiche redessinés sur un canvas
function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
function drawText(ctx, el, k) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let n; while ((n = walker.nextNode())) {
    const txt = n.textContent.trim(); if (!txt) continue;
    const range = document.createRange(); range.selectNodeContents(n);
    const rects = [...range.getClientRects()]; const cs = getComputedStyle(n.parentElement);
    ctx.font = `${cs.fontWeight} ${parseFloat(cs.fontSize) * k}px ${cs.fontFamily}`; ctx.fillStyle = cs.color; ctx.textBaseline = 'top';
    ctx.shadowColor = cs.textShadow && cs.textShadow !== 'none' ? 'rgba(63,216,255,.6)' : 'transparent'; ctx.shadowBlur = 14 * k;
    const words = n.textContent.replace(/\s+/g, ' ').trim();
    if (rects.length <= 1) { const r = rects[0] || n.parentElement.getBoundingClientRect(); ctx.fillText(words, r.left * k, (r.top + 1) * k); }
    else { // texte réparti sur plusieurs lignes : on dessine ligne à ligne
      let line = '', idx = 0; const ws = words.split(' ');
      ws.forEach(wd => { const test = line ? line + ' ' + wd : wd; if (ctx.measureText(test).width > rects[idx].width * k + 2 && line) { ctx.fillText(line, rects[idx].left * k, (rects[idx].top + 1) * k); idx = Math.min(idx + 1, rects.length - 1); line = wd; } else line = test; });
      if (line) ctx.fillText(line, rects[idx].left * k, (rects[idx].top + 1) * k);
    }
    ctx.shadowBlur = 0;
  }
}
document.getElementById('btnPng').onclick = () => {
  document.body.classList.add('export');
  renderer.render(scene, camera);
  const k = renderer.getPixelRatio();
  const out = document.createElement('canvas'); out.width = renderer.domElement.width; out.height = renderer.domElement.height;
  const ctx = out.getContext('2d');
  ctx.drawImage(renderer.domElement, 0, 0);
  document.querySelectorAll('.chip, .callout').forEach(el => {
    const r = el.getBoundingClientRect(); if (!r.width) return;
    ctx.fillStyle = 'rgba(4,22,40,.85)'; ctx.strokeStyle = 'rgba(63,216,255,.6)'; ctx.lineWidth = 1.5 * k;
    roundRect(ctx, r.left * k, r.top * k, r.width * k, r.height * k, 8 * k); ctx.fill(); ctx.stroke();
  });
  document.querySelectorAll('.head, .side, .foot, .chip, .callout').forEach(el => drawText(ctx, el, k));
  const a = document.createElement('a'); a.download = 'SmartRoad_Twin_affiche.png'; a.href = out.toDataURL('image/png'); a.click();
  document.body.classList.remove('export');
};
