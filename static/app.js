/* SmartRoad Twin - Frontend MVP */
(() => {
  const API = '';
  let token = localStorage.getItem('srt_token') || '';
  let currentUser = { name: 'Visiteur Démo', role: 'viewer' };
  let segments = [];
  let roads = [];
  let selectedSegmentId = null;
  let iotChart = null;
  let iotMessages = [];
  let ws = null;
  let lastDetections = [];
  let lastImage = null;

  // ---------- utils ----------
  const $ = (id) => document.getElementById(id);
  const qs = (s, el=document) => el.querySelector(s);
  const qsa = (s, el=document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmtDate = (iso) => {
    if (!iso) return '-';
    const d = new Date(iso);
    if (isNaN(d)) return iso;
    return d.toLocaleString('fr-FR');
  };
  const shortDate = (iso) => {
    if (!iso) return '-';
    const d = new Date(iso);
    if (isNaN(d)) return iso;
    return d.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
  };
  const clsLabel = {D00:'Fissure longitudinale',D10:'Fissure transversale',D20:'Fissuration en faïençage',D40:'Nid-de-poule'};
  const sevLabel = {low:'Faible',medium:'Moyenne',high:'Haute'};
  const sevBadge = (s) => s==='high' ? '<span class="badge bad">Haute</span>' : s==='medium' ? '<span class="badge warn">Moyenne</span>' : '<span class="badge good">Faible</span>';
  const statusBadge = (s) => ({confirmed:'<span class="badge good">Confirmé</span>', pending:'<span class="badge info">En attente</span>', rejected:'<span class="badge muted">Rejeté</span>'}[s] || `<span class="badge muted">${esc(s)}</span>`);
  const priorityBadge = (p) => ({critique:'<span class="badge bad">Critique</span>',haute:'<span class="badge bad">Haute</span>',moyenne:'<span class="badge warn">Moyenne</span>',basse:'<span class="badge good">Basse</span>'}[p] || esc(p));

  async function api(path, opts={}) {
    const headers = opts.headers || {};
    if (!(opts.body instanceof FormData)) headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    if (token) headers['Authorization'] = 'Bearer ' + token;
    const res = await fetch(API + path, { ...opts, headers });
    if (!res.ok) {
      let msg = 'Erreur API';
      try { const j = await res.json(); msg = j.detail || j.message || JSON.stringify(j); } catch { msg = res.statusText; }
      throw new Error(msg);
    }
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) return res.json();
    return res.text();
  }

  // ---------- navigation ----------
  function showPage(name) {
    qsa('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.page === name));
    qsa('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + name));
    const titles = {dashboard:'Tableau de bord', twin:'Jumeau numérique — poste de commande', inspection:'Inspection & IA', iot:'IoT temps réel', simulation:'Simulation de maintenance', history:'Historique & traçabilité'};
    $('pageTitle').textContent = titles[name] || name;
    emit('srt:page', name);
    if (name === 'dashboard') refreshDashboard();
    if (name === 'iot') { refreshIot(); renderIotChart(); }
    if (name === 'simulation') { refreshSimDefects(); refreshSimList(); }
    if (name === 'history') refreshHistory();
    if (name === 'inspection') { syncInspSegment(); }
  }

  // ---------- init / global data ----------
  async function loadGlobal() {
    roads = await api('/api/roads');
    // flatten segments
    const all = [];
    for (const r of roads) {
      const segs = await api(`/api/roads/${r.id}/segments`);
      segs.forEach(s => { s.road_name = r.name; all.push(s); });
    }
    segments = all;
    if (!selectedSegmentId && segments.length) selectedSegmentId = segments[0].id;
    populateSegmentSelects();
  }

  function populateSegmentSelects() {
    const opts = segments.map(s => `<option value="${s.id}">${esc(s.road_name)} — ${esc(s.name)}</option>`).join('');
    ['globalSegment','inspSegment','simSegment','historySegment'].forEach(id => {
      const el = $(id); if (!el) return;
      const prev = el.value;
      el.innerHTML = opts;
      if (selectedSegmentId) el.value = String(selectedSegmentId);
      else if (prev) el.value = prev;
    });
  }

  function getSelectedSegmentId() {
    return parseInt($('globalSegment').value || selectedSegmentId || (segments[0] && segments[0].id) || 0, 10);
  }

  function onGlobalSegmentChange() {
    selectedSegmentId = getSelectedSegmentId();
    // sync other selectors
    ['inspSegment','simSegment','historySegment'].forEach(id => { const el=$(id); if(el) el.value = String(selectedSegmentId); });
    const active = qsa('.page.active')[0];
    if (active) {
      const name = active.id.replace('page-','');
      if (name === 'iot') refreshIot();
      if (name === 'simulation') refreshSimDefects();
      if (name === 'history') refreshHistory();
    }
  }

  // ---------- dashboard ----------
  async function refreshDashboard() {
    try {
      const d = await api('/api/dashboard/summary');
      $('kpiRoutes').textContent = d.counts.roads;
      $('kpiSegments').textContent = `${d.counts.segments} segment(s) surveillé(s)`;
      $('kpiDefects').textContent = d.counts.defects_total;
      $('kpiDefectsSub').textContent = `${d.counts.defects_confirmed} confirmés, ${d.counts.defects_pending} en attente`;
      $('kpiInspections').textContent = d.counts.inspections;
      $('kpiSensors').textContent = d.counts.sensors;
      $('kpiIotStatus').textContent = d.iot_running ? 'flux simulé actif' : 'flux en pause';
      $('kpiIotStatus').style.color = d.iot_running ? '#9ee0bf' : '#f2c35c';

      // segment health
      const h = $('segmentHealthList');
      h.innerHTML = d.segments.map(s => {
        const color = s.health_score >= 75 ? '#7dd3a8' : s.health_score >= 50 ? '#f2c35c' : '#f07f72';
        return `<div class="health-row">
          <div class="health-meta">
            <div class="health-name">${esc(s.name)}</div>
            <div class="health-sub">${s.confirmed_defects} confirmé(s), ${s.pending_defects} en attente</div>
          </div>
          <div class="health-bar-wrap"><div class="health-bar" style="width:${s.health_score}%;background:${color}"></div></div>
          <div class="health-score" style="color:${color}">${s.health_score}</div>
          <div class="health-pill">${priorityBadge(s.priority)}</div>
        </div>`;
      }).join('') || '<div class="muted">Aucun segment.</div>';

      // alerts
      $('alertCount').textContent = d.alerts.length;
      $('alertsList').innerHTML = d.alerts.map(a => `
        <div class="alert-item ${esc(a.level)}">
          <span class="al-seg">${esc(a.segment_name)}</span>
          ${esc(a.message)}
        </div>`).join('') || '<div class="muted">Aucune alerte. Les indicateurs sont stables.</div>';

      // recent defects
      const tbody = $('recentDefectsTable').querySelector('tbody');
      tbody.innerHTML = d.recent_defects.map(r => `<tr>
        <td>#${r.id}</td>
        <td>${esc(r.segment_name || '')}</td>
        <td><b>${esc(r.class_name)}</b> <span class="muted">${esc(clsLabel[r.class_name]||'')}</span></td>
        <td>${sevBadge(r.severity)}</td>
        <td>${(r.confidence*100).toFixed(0)}%</td>
        <td>${statusBadge(r.status)}</td>
        <td><span class="badge muted">${esc(r.source)}</span></td>
        <td class="muted">${fmtDate(r.created_at)}</td>
      </tr>`).join('') || '<tr><td class="empty" colspan="8">Aucune détection.</td></tr>';
    } catch (e) {
      console.error(e);
    }
  }

  // ---------- Twin ----------
  // Le jumeau numérique 2D/3D est géré par /static/twin.js (module ES, Three.js).
  // app.js lui transmet la navigation et le flux WebSocket via des CustomEvent.
  const emit = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));

  // ---------- Inspection ----------
  function syncInspSegment() {
    const el = $('inspSegment');
    if (el && selectedSegmentId) el.value = String(selectedSegmentId);
  }

  function bindInspection() {
    $('confThreshold').addEventListener('input', e => $('confVal').textContent = e.target.value);
    $('btnRunInspection').addEventListener('click', runInspection);
    $('btnUseSample').addEventListener('click', useSampleImage);
  }

  async function useSampleImage() {
    // generate a simple synthetic road image with defects for demo
    const c = document.createElement('canvas'); c.width=900; c.height=560;
    const ctx = c.getContext('2d');
    // asphalt background
    ctx.fillStyle = '#6b7076'; ctx.fillRect(0,0,900,560);
    // noise
    for(let i=0;i<8000;i++){ ctx.fillStyle=`rgba(${40+Math.random()*40},${40+Math.random()*40},${40+Math.random()*40},${Math.random()*0.25})`; ctx.fillRect(Math.random()*900,Math.random()*560,2,2); }
    // lane marks
    ctx.strokeStyle='#e8e6d8'; ctx.lineWidth=6; ctx.setLineDash([40,25]);
    ctx.beginPath(); ctx.moveTo(450,0); ctx.lineTo(450,560); ctx.stroke();
    ctx.setLineDash([]); ctx.lineWidth=5;
    ctx.beginPath(); ctx.moveTo(80,0); ctx.lineTo(80,560); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(820,0); ctx.lineTo(820,560); ctx.stroke();
    // pothole (dark blob)
    const grd = ctx.createRadialGradient(300,340,10,300,340,70);
    grd.addColorStop(0,'#1f2328'); grd.addColorStop(0.7,'#3a3f45'); grd.addColorStop(1,'rgba(60,64,70,0)');
    ctx.fillStyle = grd; ctx.beginPath(); ctx.ellipse(300,340,75,55,0.2,0,Math.PI*2); ctx.fill();
    // crack longitudinal
    ctx.strokeStyle='#2a2d31'; ctx.lineWidth=3; ctx.beginPath();
    ctx.moveTo(560,80); ctx.lineTo(575,140); ctx.lineTo(565,210); ctx.lineTo(585,290); ctx.lineTo(570,360); ctx.lineTo(590,430);
    ctx.stroke();
    ctx.lineWidth=2; ctx.beginPath(); ctx.moveTo(568,160); ctx.lineTo(545,190); ctx.stroke();
    // transverse crack
    ctx.strokeStyle='#25282c'; ctx.lineWidth=3; ctx.beginPath(); ctx.moveTo(140,180); ctx.lineTo(260,195); ctx.lineTo(360,175); ctx.stroke();
    // alligator-ish area
    ctx.strokeStyle='#2d3135'; ctx.lineWidth=1.5;
    for(let i=0;i<18;i++){ ctx.beginPath(); const x=620+Math.random()*140, y=350+Math.random()*120; ctx.moveTo(x,y); ctx.lineTo(x+Math.random()*40-20,y+Math.random()*40-20); ctx.lineTo(x+Math.random()*50-25,y+Math.random()*50-25); ctx.stroke(); }

    // put into file input via blob
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
    const file = new File([blob], 'demo_route_inspection.jpg', {type:'image/jpeg'});
    const dt = new DataTransfer(); dt.items.add(file);
    $('inspFile').files = dt.files;
    $('inspStatus').className='status-msg success';
    $('inspStatus').textContent = 'Image de démonstration générée. Cliquez sur "Lancer l\'analyse".';
  }

  async function runInspection() {
    const status = $('inspStatus');
    status.className = 'status-msg'; status.textContent = 'Création de l\'inspection...';
    const segId = parseInt($('inspSegment').value,10);
    const file = $('inspFile').files[0];
    if (!segId) { status.className='status-msg error'; status.textContent='Sélectionnez un segment.'; return; }
    if (!file) { status.className='status-msg error'; status.textContent='Sélectionnez une image.'; return; }

    try {
      // 1. create inspection
      const insp = await api('/api/inspections', {method:'POST', body: JSON.stringify({
        segment_id: segId, operator: $('inspOperator').value || currentUser.name, source: 'upload'
      })});
      status.textContent = 'Upload de l\'image...';
      // 2. upload
      const fd = new FormData(); fd.append('file', file);
      const media = await api(`/api/inspections/${insp.id}/media`, {method:'POST', body: fd, headers:{}});
      status.textContent = 'Analyse IA en cours...';
      // 3. detect
      const conf = parseFloat($('confThreshold').value);
      const result = await api('/api/ai/detect', {method:'POST', body: JSON.stringify({
        inspection_id: insp.id, media_id: media.id, conf_threshold: conf
      })});

      lastDetections = result.detections || [];
      $('detCount').textContent = `${result.count} détection(s)`;
      $('modelInfo').innerHTML = `<b>Modèle :</b> ${esc(result.model.name)} v${esc(result.model.version)} — <span class="muted">${esc(result.model.note)}</span>`;

      // draw image with boxes
      await drawDetections(file, lastDetections);
      renderDetectionsTable(lastDetections);

      status.className='status-msg success';
      status.textContent = `Analyse terminée: ${result.count} détection(s). Validez ou rejetez chaque détection pour mettre à jour le jumeau numérique.`;
      // refresh downstream
      refreshDashboard();
    } catch (e) {
      status.className='status-msg error';
      status.textContent = 'Erreur: ' + e.message;
      console.error(e);
    }
  }

  function drawDetections(fileOrUrl, detections) {
    return new Promise((resolve) => {
      const canvas = $('detectCanvas');
      const ctx = canvas.getContext('2d');
      const img = new Image();
      img.onload = () => {
        canvas.width = img.width; canvas.height = img.height;
        ctx.drawImage(img,0,0);
        detections.forEach((d,i) => {
          const [x,y,w,h] = d.bbox;
          const px = x*img.width, py=y*img.height, pw=w*img.width, ph=h*img.height;
          const color = d.class_name==='D40' ? '#f07f72' : d.class_name==='D20' ? '#f2c35c' : '#7cc4ff';
          ctx.strokeStyle = color; ctx.lineWidth = Math.max(2, img.width*0.003);
          ctx.strokeRect(px,py,pw,ph);
          const label = `${d.class_name} ${(d.confidence*100).toFixed(0)}%`;
          ctx.font = `bold ${Math.max(14, img.width*0.018)}px sans-serif`;
          const tw = ctx.measureText(label).width;
          ctx.fillStyle = color;
          ctx.fillRect(px, Math.max(0, py-24), tw+10, 24);
          ctx.fillStyle = '#111';
          ctx.fillText(label, px+5, Math.max(17, py-6));
        });
        $('detectEmpty').style.display = 'none';
        resolve();
      };
      if (fileOrUrl instanceof File) img.src = URL.createObjectURL(fileOrUrl);
      else img.src = fileOrUrl;
      lastImage = img.src;
    });
  }

  function renderDetectionsTable(dets) {
    const tbody = $('detectionsTable').querySelector('tbody');
    tbody.innerHTML = dets.length ? dets.map(d => `
      <tr>
        <td>#${d.id}</td>
        <td><b>${esc(d.class_name)}</b> <span class="muted">${esc(clsLabel[d.class_name]||d.class_label||'')}</span></td>
        <td>${(d.confidence*100).toFixed(1)}%</td>
        <td>${sevBadge(d.severity)}</td>
        <td id="dstatus-${d.id}">${statusBadge(d.status)}</td>
        <td class="muted">${d.lat? d.lat.toFixed(5)+', '+d.lng.toFixed(5) : 'N/A'}</td>
        <td>
          <div class="row-actions">
            <button class="btn small" data-action="confirm" data-id="${d.id}" style="border-color:#2f6b53">Valider</button>
            <button class="btn small" data-action="reject" data-id="${d.id}" style="border-color:#6b3a38">Rejeter</button>
          </div>
        </td>
      </tr>`).join('') : '<tr><td class="empty" colspan="7">Aucune détection. Lancez une analyse.</td></tr>';
    tbody.querySelectorAll('button[data-action]').forEach(btn => {
      btn.addEventListener('click', () => validateDefect(parseInt(btn.dataset.id,10), btn.dataset.action === 'confirm' ? 'confirmed' : 'rejected'));
    });
  }

  async function validateDefect(id, status) {
    try {
      const updated = await api(`/api/defects/${id}`, {method:'PATCH', body: JSON.stringify({status})});
      const cell = $('dstatus-'+id);
      if (cell) cell.innerHTML = statusBadge(updated.status);
      const d = lastDetections.find(x=>x.id===id); if (d) d.status = updated.status;
      // refresh twin/dashboard
      refreshDashboard();
    } catch (e) {
      alert('Erreur: ' + e.message + (/refus/i.test(e.message) ? ' — connectez-vous avec un compte opérateur.' : ''));
    }
  }

  // ---------- IoT ----------
  function bindIot() {
    $('btnToggleIot').addEventListener('click', async () => {
      try {
        const running = $('iotRunBadge').textContent.includes('PAUSE') ? true : false;
        await api('/api/iot/toggle', {method:'POST', body: JSON.stringify({running})});
        refreshIotStatus();
      } catch(e) { alert(e.message); }
    });
  }

  async function refreshIotStatus() {
    const d = await api('/api/iot/latest');
    $('iotRunBadge').textContent = d.running ? 'EN COURS' : 'EN PAUSE';
    $('iotRunBadge').className = 'badge ' + (d.running ? 'good' : 'warn');
    $('wsLabel').textContent = d.running ? 'IoT: flux simulé actif' : 'IoT: en pause';
    $('wsDot').className = 'dot ' + (d.running ? 'live' : 'off');
  }

  async function refreshIot() {
    await refreshIotStatus();
    const segId = getSelectedSegmentId();
    // sensor cards
    const latest = await api('/api/iot/latest');
    const cards = $('sensorCards');
    const segName = (id) => { const s=segments.find(x=>x.id===id); return s? s.name : ('Segment '+id); };
    cards.innerHTML = latest.items.map(item => {
      const s = item.sensor; const m = item.latest || {};
      const vib = m.vibration ?? null;
      const vibClass = vib===null?'':(vib>0.8?'bad':vib>0.5?'warn':'');
      return `<div class="sensor-card">
        <div class="s-name">${esc(s.sensor_uid)} <span class="badge ${s.status==='online'?'good':'muted'}" style="margin-left:6px">${esc(s.status)}</span></div>
        <div class="s-seg">${esc(segName(s.segment_id))} • ${esc(s.type)}</div>
        <div class="sensor-metrics">
          <div class="metric ${vibClass}"><div class="m-label">Vibration</div><div class="m-val">${vib!==null?vib.toFixed(3):'-'}</div></div>
          <div class="metric"><div class="m-label">Température</div><div class="m-val">${m.temperature!=null?Number(m.temperature).toFixed(1)+' °C':'-'}</div></div>
          <div class="metric"><div class="m-label">Humidité</div><div class="m-val">${m.humidity!=null?Number(m.humidity).toFixed(1)+' %':'-'}</div></div>
          <div class="metric"><div class="m-label">Trafic</div><div class="m-val">${m.traffic_level!=null?(Number(m.traffic_level)*100).toFixed(0)+' %':'-'}</div></div>
        </div>
        <div class="muted" style="margin-top:10px;font-size:11px">Dernière mesure: ${fmtDate(m.timestamp)}</div>
      </div>`;
    }).join('');

    // load history for chart
    if (segId) {
      const rows = await api(`/api/segments/${segId}/measurements?limit=40`);
      buildChartFromRows(rows);
      renderIotTable(rows.slice(-15).reverse());
    }
  }

  function buildChartFromRows(rows) {
    const labels = rows.map(r => shortDate(r.timestamp));
    const vib = rows.map(r => r.vibration);
    const temp = rows.map(r => r.temperature);
    const hum = rows.map(r => r.humidity);
    const traf = rows.map(r => r.traffic_level != null ? +(r.traffic_level*100).toFixed(1) : null);
    initIotChart(labels, vib, temp, hum, traf);
  }

  function initIotChart(labels=[], vib=[], temp=[], hum=[], traf=[]) {
    const ctx = $('iotChart').getContext('2d');
    if (iotChart) iotChart.destroy();
    iotChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label:'Vibration', data:vib, borderColor:'#f2c35c', backgroundColor:'rgba(242,195,92,.08)', tension:.3, yAxisID:'y' },
          { label:'Température (°C)', data:temp, borderColor:'#f07f72', backgroundColor:'rgba(240,127,114,.06)', tension:.3, yAxisID:'y1' },
          { label:'Humidité (%)', data:hum, borderColor:'#7cc4ff', backgroundColor:'rgba(124,196,255,.06)', tension:.3, yAxisID:'y1' },
          { label:'Trafic (%)', data:traf, borderColor:'#7dd3a8', backgroundColor:'rgba(125,211,168,.06)', tension:.3, yAxisID:'y1' },
        ]
      },
      options: {
        responsive:true, maintainAspectRatio:false, animation:false,
        interaction:{mode:'index',intersect:false},
        plugins:{legend:{labels:{color:'#c8d6e2', boxWidth:10}}, tooltip:{backgroundColor:'#16222c'}},
        scales:{
          x:{ticks:{color:'#8ea3b5', maxTicksLimit:8}, grid:{color:'#223242'}},
          y:{type:'linear',position:'left',ticks:{color:'#f2c35c'}, grid:{color:'#223242'}, title:{display:true,text:'Vibration',color:'#f2c35c'}},
          y1:{type:'linear',position:'right',ticks:{color:'#9ab6ca'}, grid:{drawOnChartArea:false}, title:{display:true,text:'°C / %',color:'#9ab6ca'}}
        }
      }
    });
  }

  function renderIotChart() {
    if (!iotChart) initIotChart();
  }

  function renderIotTable(rows) {
    const tbody = $('iotTable').querySelector('tbody');
    const segName = (id) => { const s=segments.find(x=>x.id===id); return s? s.name : ('Segment '+id); };
    tbody.innerHTML = rows.map(r => `
      <tr>
        <td class="muted">${fmtDate(r.timestamp)}</td>
        <td>${esc(r.sensor_uid || r.sensorId || '-')}</td>
        <td>${esc(segName(r.segment_id || r.roadSegmentId))}</td>
        <td>${r.vibration!=null?Number(r.vibration).toFixed(3):'-'}</td>
        <td>${r.temperature!=null?Number(r.temperature).toFixed(1)+' °C':'-'}</td>
        <td>${r.humidity!=null?Number(r.humidity).toFixed(1)+' %':'-'}</td>
        <td>${r.traffic_level!=null?(Number(r.traffic_level)*100).toFixed(0)+' %':'-'}</td>
        <td><span class="badge muted">${esc(r.source || 'simulated')}</span></td>
      </tr>`).join('') || '<tr><td class="empty" colspan="8">Aucune mesure.</td></tr>';
  }

  // ---------- WebSocket IoT live ----------
  function connectWs() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const url = `${proto}://${location.host}/ws/iot`;
    try {
      ws = new WebSocket(url);
      ws.onopen = () => { emit('srt:wsstatus', 'open'); $('wsLabel').textContent = 'IoT: flux simulé actif'; $('wsDot').className='dot live'; };
      ws.onclose = () => { emit('srt:wsstatus', 'closed'); $('wsLabel').textContent = 'IoT: déconnecté (reconnexion...)'; $('wsDot').className='dot off'; setTimeout(connectWs, 3000); };
      ws.onerror = () => { /* close will handle */ };
      ws.onmessage = (ev) => {
        if (ev.data === 'ping') { ws.send('pong'); return; }
        let msg; try { msg = JSON.parse(ev.data); } catch { return; }
        emit('srt:ws', msg);
        if (msg.type === 'iot_measurement') handleIotMessage(msg.data);
        if (msg.type === 'hello') { /* ok */ }
      };
    } catch (e) {
      setTimeout(connectWs, 3000);
    }
  }

  function handleIotMessage(data) {
    // data: {sensorId, sensor_db_id, roadSegmentId, timestamp, measurements, source}
    const flat = {
      timestamp: data.timestamp,
      sensor_uid: data.sensorId,
      segment_id: data.roadSegmentId,
      vibration: data.measurements.vibration,
      temperature: data.measurements.temperature,
      humidity: data.measurements.humidity,
      traffic_level: data.measurements.trafficLevel,
      source: data.source || 'simulated'
    };
    iotMessages.push(flat);
    if (iotMessages.length > 100) iotMessages.shift();

    // Update chart if on IoT page and segment matches
    const active = qsa('.page.active')[0];
    if (!active || active.id !== 'page-iot') return;
    const segId = getSelectedSegmentId();
    if (flat.segment_id !== segId) return;

    if (iotChart) {
      iotChart.data.labels.push(shortDate(flat.timestamp));
      iotChart.data.datasets[0].data.push(flat.vibration);
      iotChart.data.datasets[1].data.push(flat.temperature);
      iotChart.data.datasets[2].data.push(flat.humidity);
      iotChart.data.datasets[3].data.push(+(flat.traffic_level*100).toFixed(1));
      if (iotChart.data.labels.length > 40) {
        iotChart.data.labels.shift();
        iotChart.data.datasets.forEach(ds => ds.data.shift());
      }
      iotChart.update('none');
    }
    // prepend to table
    const tbody = $('iotTable').querySelector('tbody');
    const segName = (id) => { const s=segments.find(x=>x.id===id); return s? s.name : ('Segment '+id); };
    const tr = document.createElement('tr');
    tr.innerHTML = `<td class="muted">${fmtDate(flat.timestamp)}</td><td>${esc(flat.sensor_uid)}</td><td>${esc(segName(flat.segment_id))}</td>
      <td>${Number(flat.vibration).toFixed(3)}</td><td>${Number(flat.temperature).toFixed(1)} °C</td><td>${Number(flat.humidity).toFixed(1)} %</td><td>${(Number(flat.traffic_level)*100).toFixed(0)} %</td><td><span class="badge muted">simulated</span></td>`;
    tbody.insertBefore(tr, tbody.firstChild);
    while (tbody.children.length > 15) tbody.removeChild(tbody.lastChild);

    // update sensor cards values live (lightweight)
    // just refresh cards periodically via handle
  }

  // ---------- Simulation ----------
  function bindSimulation() {
    $('btnRunSim').addEventListener('click', runSimulation);
    $('simSegment').addEventListener('change', refreshSimDefects);
  }

  async function refreshSimDefects() {
    const segId = parseInt(($('simSegment').value || getSelectedSegmentId()), 10);
    if (!segId) return;
    const defects = await api(`/api/segments/${segId}/defects?status=confirmed`);
    const sel = $('simDefect');
    sel.innerHTML = '<option value="">— Tous / selon action —</option>' + defects.map(d => `<option value="${d.id}">#${d.id} ${esc(d.class_name)} (${esc(d.severity)})</option>`).join('');
  }

  async function runSimulation() {
    const segId = parseInt($('simSegment').value, 10);
    const action = $('simAction').value;
    const defectId = $('simDefect').value ? parseInt($('simDefect').value,10) : null;
    const box = $('simResult');
    box.innerHTML = '<div class="muted">Calcul de la simulation...</div>';
    try {
      const sim = await api('/api/simulations', {method:'POST', body: JSON.stringify({
        segment_id: segId, action_type: action, defect_id: defectId
      })});
      renderSimResult(sim);
      refreshSimList();
      refreshDashboard();
    } catch (e) {
      box.innerHTML = `<div class="status-msg error">Erreur: ${esc(e.message)}</div>`;
    }
  }

  function renderSimResult(sim) {
    const r = sim.result;
    const b = r.before, a = r.after;
    const scoreColor = (v) => v>=75?'#7dd3a8':v>=50?'#f2c35c':'#f07f72';
    const arrow = a.health_score > b.health_score ? '↗' : (a.health_score < b.health_score ? '↘' : '→');
    $('simResult').innerHTML = `
      <div class="sim-compare">
        <div class="sim-box">
          <div class="sb-label">Avant (état actuel)</div>
          <div class="sb-score" style="color:${scoreColor(b.health_score)}">${b.health_score}<span style="font-size:18px;color:#8ea3b5">/100</span></div>
          <div class="sb-level">Niveau: <b>${esc(b.level)}</b> · Priorité: ${priorityBadge(b.priority)}</div>
          <div class="muted" style="margin-top:8px;font-size:12px">Défauts confirmés: ${b.confirmed_defects}</div>
        </div>
        <div class="sim-arrow">${arrow}</div>
        <div class="sim-box after">
          <div class="sb-label">Après (état simulé)</div>
          <div class="sb-score" style="color:${scoreColor(a.health_score)}">${a.health_score}<span style="font-size:18px;color:#8ea3b5">/100</span></div>
          <div class="sb-level">Niveau: <b>${esc(a.level)}</b> · Priorité: ${priorityBadge(a.priority)}</div>
          <div class="muted" style="margin-top:8px;font-size:12px">Défauts restants: ${a.confirmed_defects_remaining} · Réparés (simulés): ${a.repaired_count}</div>
        </div>
      </div>
      <div class="sim-meta">
        <div><b>Action :</b> ${esc(r.action_type)}</div>
        <div><b>Coût estimé (hypothèse) :</b> ${Number(r.estimated_cost).toFixed(0)} € — <span class="muted">${esc(r.cost_hypothesis)}</span></div>
        ${r.note?`<div><b>Note :</b> ${esc(r.note)}</div>`:''}
        <div style="margin-top:6px;color:#f2d48a"><b>Avertissement :</b> ${esc(r.disclaimer)}</div>
      </div>`;
  }

  async function refreshSimList() {
    const rows = await api('/api/simulations');
    const segName = (id) => { const s=segments.find(x=>x.id===id); return s? s.name : ('Segment '+id); };
    const tbody = $('simTable').querySelector('tbody');
    tbody.innerHTML = rows.slice(0,15).map(s => {
      const r = s.result || {};
      const b = r.before || {}; const a = r.after || {};
      return `<tr>
        <td class="muted">${fmtDate(s.created_at)}</td>
        <td>${esc(segName(s.segment_id))}</td>
        <td>${esc(s.scenario)}</td>
        <td>${b.health_score ?? '-'}</td>
        <td style="font-weight:700;color:${(a.health_score??0)>=(b.health_score??0)?'#7dd3a8':'#f07f72'}">${a.health_score ?? '-'}</td>
        <td>${r.estimated_cost!=null?Number(r.estimated_cost).toFixed(0)+' €':'-'}</td>
      </tr>`;
    }).join('') || '<tr><td class="empty" colspan="6">Aucune simulation.</td></tr>';
  }

  // ---------- History ----------
  async function refreshHistory() {
    const segId = parseInt($('historySegment').value || getSelectedSegmentId(), 10);
    if (!segId) return;
    const events = await api(`/api/segments/${segId}/history`);
    const box = $('historyTimeline');
    if (!events.length) { box.innerHTML = '<div class="muted">Aucun événement pour ce segment.</div>'; return; }
    box.innerHTML = events.map(e => {
      const type = e.event_type;
      let title='', desc='', dot=type;
      if (type === 'inspection') {
        title = `Inspection #${e.id} — ${esc(e.status)}`;
        desc = `Opérateur: ${esc(e.operator||'-')} · Source: ${esc(e.source||'-')}`;
      } else if (type === 'defect') {
        title = `Défaut #${e.id} — ${esc(e.class_name)} (${esc(clsLabel[e.class_name]||'')})`;
        desc = `Confiance ${(Number(e.confidence)*100).toFixed(0)}% · Sévérité: ${esc(e.severity)} · Statut: ${esc(e.status)} · Source: ${esc(e.source)}${e.notes? ' · '+esc(e.notes):''}`;
      } else if (type === 'maintenance') {
        title = `Maintenance #${e.id} — ${esc(e.action_type)}`;
        desc = `Statut: ${esc(e.status)} · Coût estimé: ${e.cost_estimate!=null?Number(e.cost_estimate).toFixed(0)+' €':'-'} · ${esc(e.notes||'')}`;
      } else if (type === 'simulation') {
        const r = (typeof e.result === 'string' ? JSON.parse(e.result||'{}') : e.result) || {};
        const b=r.before||{}, a=r.after||{};
        title = `Simulation #${e.id} — ${esc(e.scenario)}`;
        desc = `Score ${b.health_score ?? '-'} → ${a.health_score ?? '-'} · Coût estimé: ${r.estimated_cost!=null?Number(r.estimated_cost).toFixed(0)+' €':'-'}`;
      } else {
        title = `Événement ${esc(type)}`; desc = esc(JSON.stringify(e));
      }
      return `<div class="tl-item">
        <div class="tl-time">${fmtDate(e.ts || e.created_at)}</div>
        <div class="tl-dot ${esc(dot)}"></div>
        <div class="tl-body">
          <div class="tl-title">${title}</div>
          <div class="tl-desc">${desc}</div>
        </div>
      </div>`;
    }).join('');
  }

  // ---------- Auth ----------
  function bindAuth() {
    $('btnLoginOpen').addEventListener('click', () => $('loginModal').classList.add('show'));
    $('btnLoginClose').addEventListener('click', () => $('loginModal').classList.remove('show'));
    $('loginModal').addEventListener('click', (e) => { if (e.target === $('loginModal')) $('loginModal').classList.remove('show'); });
    qsa('.demo-account').forEach(b => b.addEventListener('click', () => {
      $('loginEmail').value = b.dataset.email;
      $('loginPass').value = b.dataset.pass;
    }));
    $('btnLogin').addEventListener('click', doLogin);
  }

  async function doLogin() {
    const msg = $('loginMsg'); msg.className='status-msg'; msg.textContent='Connexion...';
    try {
      const res = await api('/api/auth/login', {method:'POST', body: JSON.stringify({
        email: $('loginEmail').value, password: $('loginPass').value
      })});
      token = res.token; localStorage.setItem('srt_token', token);
      currentUser = res.user;
      applyUser();
      msg.className='status-msg success'; msg.textContent = 'Connecté.';
      setTimeout(()=> $('loginModal').classList.remove('show'), 400);
    } catch (e) {
      msg.className='status-msg error'; msg.textContent = e.message;
    }
  }

  function applyUser() {
    $('userName').textContent = currentUser.name || 'Visiteur';
    $('userRole').textContent = currentUser.role || 'viewer';
    $('userAvatar').textContent = (currentUser.name||'V').trim()[0].toUpperCase();
    window.SRT_USER = currentUser; emit('srt:user', currentUser);
  }

  async function restoreSession() {
    if (!token) { applyUser(); return; }
    try {
      const res = await api('/api/auth/me');
      if (res.user && res.user.role !== 'viewer') { currentUser = res.user; }
      applyUser();
    } catch { token=''; localStorage.removeItem('srt_token'); applyUser(); }
  }

  // ---------- clock ----------
  function startClock() {
    const tick = () => { $('clock').textContent = new Date().toLocaleString('fr-FR'); };
    tick(); setInterval(tick, 1000);
  }

  // ---------- boot ----------
  async function boot() {
    bindAuth();
    bindInspection();
    bindIot();
    bindSimulation();
    startClock();
    await restoreSession();

    qsa('.nav-item').forEach(btn => btn.addEventListener('click', () => showPage(btn.dataset.page)));
    $('globalSegment').addEventListener('change', onGlobalSegmentChange);
    $('historySegment').addEventListener('change', refreshHistory);
    $('btnRefreshHistory').addEventListener('click', refreshHistory);

    try {
      await loadGlobal();
    } catch (e) {
      console.error('loadGlobal failed', e);
      $('alertsList').innerHTML = `<div class="alert-item high">Impossible de charger les données. Vérifiez que le serveur est lancé. ${esc(e.message)}</div>`;
    }

    // default
    showPage('dashboard');
    connectWs();

    // periodic dashboard refresh
    setInterval(() => {
      const active = qsa('.page.active')[0];
      if (active && active.id === 'page-dashboard') refreshDashboard();
    }, 15000);
    // periodic sensor card refresh when on iot
    setInterval(() => {
      const active = qsa('.page.active')[0];
      if (active && active.id === 'page-iot') refreshIotStatus();
    }, 10000);
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
