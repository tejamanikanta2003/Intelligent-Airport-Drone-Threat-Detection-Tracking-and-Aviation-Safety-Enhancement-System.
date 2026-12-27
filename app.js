/* =========================================================================
   Airport Drone Threat Detection — frontend logic
   Talks to the Flask backend over REST (initial loads) and Socket.IO
   (live updates). No build step: open via the backend's static server,
   or any static server, as long as API_BASE points at the Flask process.
   ========================================================================= */

const API_BASE = window.location.origin.includes("5000") || window.location.port === "5000"
  ? ""                         // served by Flask itself -> same-origin
  : "http://localhost:5000";   // served separately (e.g. VS Code Live Server)

const ZONES = ["A1","A2","A3","B1","B2","C1","C2"];
const ZONE_RECTS = {
  A1:{x:35,y:30,w:135,h:85}, A2:{x:182,y:30,w:135,h:85}, A3:{x:330,y:30,w:135,h:85},
  B1:{x:35,y:160,w:135,h:85}, B2:{x:182,y:160,w:135,h:85}, C1:{x:330,y:160,w:135,h:85},
  C2:{x:182,y:250,w:135,h:35}
};
let GEOFENCES = [];

let detections = [];
let speedHistory = Array(20).fill(0);
let hourlyHistory = [];
let chartInstances = {};
let radarAngle = 0;
let filters = { type:"all", threat:"all", zone:"all", minConf:0 };
let alertShown = false;

/* ---------------- fetch helpers ---------------- */
async function api(path, opts) {
  const res = await fetch(API_BASE + path, opts);
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json();
}

/* ---------------- clock ---------------- */
function tickClock(){ document.getElementById("clock").textContent = new Date().toUTCString().replace("GMT","UTC"); }
setInterval(tickClock, 1000); tickClock();

/* ---------------- socket.io live feed ---------------- */
const socket = io(API_BASE || undefined, { transports: ["websocket","polling"] });
const connChip = document.getElementById("connChip");

socket.on("connect", () => { connChip.classList.add("ok"); connChip.innerHTML = '<span class="pulse"></span>Live'; });
socket.on("disconnect", () => { connChip.classList.remove("ok"); connChip.innerHTML = '<span class="pulse"></span>Disconnected'; });

socket.on("detections_update", (payload) => {
  detections = payload.detections;
  renderAll();
});
socket.on("health_update", (h) => { window.__health = h; if (activeTab()==="sensors") renderGauges(); });
socket.on("weather_update", (w) => { window.__weather = w; if (activeTab()==="sensors") renderWeather(); });
socket.on("event_log", (entry) => { prependEvent(entry); if (entry.severity==="critical") showAlert(entry.message); });

/* ---------------- geometry helpers ---------------- */
function geoViolation(x,y){
  return GEOFENCES.find(g => Math.hypot(x-g.x,y-g.y) < g.r);
}
function filtered(){
  return detections.filter(d =>
    (filters.type==="all"||d.type===filters.type) &&
    (filters.threat==="all"||d.threat===filters.threat) &&
    (filters.zone==="all"||d.zone===filters.zone) &&
    (d.confidence >= filters.minConf)
  );
}
function threatColor(d){
  return d.type==="bird" ? "#3aa0ff" : d.threat==="high" ? "#ff4d4f" : d.threat==="medium" ? "#ffb020" : "#28d98c";
}

/* ---------------- metrics ---------------- */
function renderMetrics(){
  const total = detections.length || 1;
  const drones = detections.filter(d=>d.type==="drone").length;
  const birds = detections.length - drones;
  const anomalies = detections.filter(d=>d.anomaly).length;
  const highThreats = detections.filter(d=>d.threat==="high").length;
  const geoV = detections.filter(d=>geoViolation(d.map_x,d.map_y)).length;
  const avgSpeed = (detections.reduce((a,b)=>a+b.speed,0)/total).toFixed(1);
  const cards = [
    {l:"Total objects", v:detections.length, s:"In airspace", cls:""},
    {l:"Drones", v:drones, s:`${birds} birds`, cls:"warning"},
    {l:"Anomalies", v:anomalies, s:"Flagged", cls:anomalies>0?"danger":"ok"},
    {l:"High threats", v:highThreats, s:"Immediate action", cls:highThreats>0?"danger":"ok"},
    {l:"Geofence hits", v:geoV, s:"Restricted zones", cls:geoV>0?"danger":"ok"},
    {l:"Avg speed", v:avgSpeed+" m/s", s:"All objects", cls:""},
    {l:"Zones active", v:new Set(detections.map(d=>d.zone)).size, s:`of ${ZONES.length}`, cls:""}
  ];
  document.getElementById("metricCards").innerHTML = cards.map(c=>`
    <div class="metric"><div class="lbl">${c.l}</div><div class="val ${c.cls}">${c.v}</div><div class="sub">${c.s}</div></div>`).join("");
}

/* ---------------- threats + table ---------------- */
function renderThreats(){
  const threats = filtered().filter(d=>d.type==="drone").slice(0,6);
  const el = document.getElementById("threatList");
  el.innerHTML = threats.length ? threats.map(d=>`
    <div class="threat-item ${d.acknowledged?"ack":""}">
      <div class="threat-dot" style="background:${threatColor(d)}"></div>
      <div class="threat-label">${d.model!=="—"?d.model:"Unknown drone"} · Zone ${d.zone}${geoViolation(d.map_x,d.map_y)?' <span class="tag geo">geofence</span>':""}</div>
      <span class="tag ${d.threat}">${d.threat}</span>
      <button class="btn small" data-ack="${d.id}">${d.acknowledged?"Undo":"Ack"}</button>
    </div>`).join("") : `<div class="empty">No matching threats</div>`;
  el.querySelectorAll("[data-ack]").forEach(btn=>{
    btn.onclick = (e)=>{ e.stopPropagation(); toggleAck(btn.dataset.ack); };
  });
}

function renderTable(){
  const rows = filtered();
  const body = document.getElementById("detBody");
  body.innerHTML = rows.length ? rows.map((d,i)=>{
    const pct = Math.min(100,(d.speed/40)*100);
    const col = d.speed>25?"#ff4d4f":d.speed>15?"#ffb020":"#28d98c";
    return `<tr data-id="${d.id}">
      <td>${i+1}</td>
      <td><span class="tag ${d.type}">${d.type==="drone"?"Drone":"Bird"}</span></td>
      <td>${d.model}</td>
      <td>${Math.round(d.confidence*100)}%</td>
      <td><span class="speed-bar"><span class="speed-fill" style="width:${pct}%;background:${col}"></span></span>${d.speed}</td>
      <td>${d.altitude}m</td>
      <td><span class="tag ${d.anomaly?"anomaly":"normal"}">${d.anomaly?"Anomaly":"Normal"}</span></td>
      <td><span class="tag ${d.threat}">${d.threat}</span></td>
      <td>${d.zone}</td>
    </tr>`;
  }).join("") : `<tr><td colspan="9" class="empty">No detections match filters</td></tr>`;
  body.querySelectorAll("tr[data-id]").forEach(tr=>{
    tr.onclick = ()=> openDrawer(tr.dataset.id);
  });
}

async function toggleAck(id){
  try { await api(`/api/detections/${id}/acknowledge`, { method:"POST" }); }
  catch(e){ console.error(e); }
}

/* ---------------- drawer ---------------- */
function openDrawer(id){
  const d = detections.find(x=>x.id===id);
  if (!d) return;
  const gv = geoViolation(d.map_x, d.map_y);
  document.getElementById("drawerTitle").textContent = d.type==="drone" ? (d.model!=="—"?d.model:"Unknown UAV") : "Bird";
  const rows = [
    ["First seen", d.first_seen], ["Zone", d.zone + (gv?` (${gv})`:"")],
    ["Speed", d.speed+" m/s"], ["Altitude", d.altitude+" m"],
    ["Threat level", d.threat], ["Anomaly", d.anomaly?"Yes":"No"],
  ];
  let html = rows.map(r=>`<div class="drawer-row"><span>${r[0]}</span><span>${r[1]}</span></div>`).join("");
  const conf = [
    ["YOLOv8 / ResNet-50", d.confidence], ["RF signature match", d.rf_signal],
    ["Thermal confidence", d.thermal_confidence], ["Isolation Forest score", d.anomaly_score],
  ];
  html += `<div style="margin:12px 0 6px;font-size:11px;font-weight:600;color:var(--text-dim);text-transform:uppercase;letter-spacing:.03em">Sensor fusion confidence</div>`;
  html += conf.map(r=>{
    const col = r[1]>0.7?"#ff4d4f":r[1]>0.4?"#ffb020":"#28d98c";
    return `<div class="drawer-row"><span>${r[0]}</span><div class="conf-track"><div class="conf-fill" style="width:${Math.round(r[1]*100)}%;background:${col}"></div></div><span>${Math.round(r[1]*100)}%</span></div>`;
  }).join("");
  html += `<div class="drawer-row"><span>ADS-B transponder</span><span>${d.type==="drone"?(d.adsb?"Correlated":"Not detected"):"—"}</span></div>`;
  html += `<div class="drawer-row"><span>Acknowledged</span><span>${d.acknowledged?"Yes":"No"}</span></div>`;
  html += `<button class="btn block" style="margin-top:14px" id="drawerAckBtn">${d.acknowledged?"Unacknowledge":"Acknowledge threat"}</button>`;
  document.getElementById("drawerBody").innerHTML = html;
  document.getElementById("drawerAckBtn").onclick = ()=> toggleAck(d.id);
  document.getElementById("drawer").style.display = "flex";
  document.getElementById("backdrop").style.display = "block";
}
document.getElementById("drawerClose").onclick = closeDrawer;
document.getElementById("backdrop").onclick = closeDrawer;
function closeDrawer(){
  document.getElementById("drawer").style.display = "none";
  document.getElementById("backdrop").style.display = "none";
}

/* ---------------- radar (SVG) ---------------- */
function droneIcon(color){
  return `<g stroke="${color}" stroke-width="1.3" fill="none" stroke-linecap="round">
    <line x1="-7" y1="-7" x2="7" y2="7"/><line x1="-7" y1="7" x2="7" y2="-7"/>
    <circle cx="-7" cy="-7" r="2.6" fill="${color}" stroke="none"/><circle cx="7" cy="-7" r="2.6" fill="${color}" stroke="none"/>
    <circle cx="-7" cy="7" r="2.6" fill="${color}" stroke="none"/><circle cx="7" cy="7" r="2.6" fill="${color}" stroke="none"/>
    <rect x="-2.5" y="-2.5" width="5" height="5" fill="${color}" stroke="none" rx="1"/></g>`;
}
function birdIcon(color){ return `<path d="M -8 2 Q -3 -6 0 0 Q 3 -6 8 2 Q 3 0 0 3 Q -3 0 -8 2 Z" fill="${color}" stroke="none"/>`; }

function renderRadar(){
  const svg = document.getElementById("radarSvg");
  const cx=250, cy=150, maxR=138;
  let html = `<rect width="500" height="300" fill="#0a1120"/>`;
  [0.33,0.66,1].forEach(f=>{
    html += `<circle cx="${cx}" cy="${cy}" r="${maxR*f}" fill="none" stroke="#1c2740" stroke-width="0.8"/>
      <text x="${cx+4}" y="${cy-maxR*f+10}" fill="#44557a" font-size="7.5" font-family="monospace">${(f*2).toFixed(1)}km</text>`;
  });
  html += `<line x1="${cx}" y1="${cy-maxR}" x2="${cx}" y2="${cy+maxR}" stroke="#1c2740" stroke-width="0.8"/>
    <line x1="${cx-maxR}" y1="${cy}" x2="${cx+maxR}" y2="${cy}" stroke="#1c2740" stroke-width="0.8"/>
    <text x="${cx}" y="${cy-maxR-6}" fill="#5878ad" font-size="9" text-anchor="middle" font-family="monospace">N</text>
    <text x="${cx}" y="${cy+maxR+14}" fill="#5878ad" font-size="9" text-anchor="middle" font-family="monospace">S</text>
    <text x="${cx+maxR+10}" y="${cy+3}" fill="#5878ad" font-size="9" font-family="monospace">E</text>
    <text x="${cx-maxR-14}" y="${cy+3}" fill="#5878ad" font-size="9" font-family="monospace">W</text>`;

  const sweep = radarAngle % (Math.PI*2);
  const x1 = cx+Math.cos(sweep)*maxR, y1 = cy+Math.sin(sweep)*maxR;
  const x0 = cx+Math.cos(sweep-0.6)*maxR, y0 = cy+Math.sin(sweep-0.6)*maxR;
  html += `<path d="M${cx},${cy} L${x0},${y0} A${maxR},${maxR} 0 0,1 ${x1},${y1} Z" fill="rgba(40,217,140,0.08)"/>
    <line x1="${cx}" y1="${cy}" x2="${x1}" y2="${y1}" stroke="#28d98c" stroke-width="1.5" opacity="0.8"/>`;

  detections.forEach(d=>{
    const col = threatColor(d);
    const rad = d.heading*Math.PI/180;
    const px = d.x+Math.cos(rad)*26, py = d.y+Math.sin(rad)*26;
    html += `<line x1="${d.x}" y1="${d.y}" x2="${px}" y2="${py}" stroke="${col}" stroke-width="1" stroke-dasharray="2,2" opacity="0.5"/>`;
    if (d.threat==="high" && d.type==="drone"){
      html += `<circle cx="${d.x}" cy="${d.y}" r="16" fill="none" stroke="${col}" stroke-width="1" opacity="0.5">
        <animate attributeName="r" values="10;20;10" dur="1.5s" repeatCount="indefinite"/>
        <animate attributeName="opacity" values="0.6;0.1;0.6" dur="1.5s" repeatCount="indefinite"/></circle>`;
    }
    html += `<g transform="translate(${d.x},${d.y}) rotate(${d.heading})">${d.type==="drone"?droneIcon(col):birdIcon(col)}</g>`;
    const label = d.type==="drone" ? (d.model!=="—"?d.model.split(" ").slice(-1)[0]:"UAV") : "Bird";
    html += `<text x="${d.x+11}" y="${d.y-9}" fill="${col}" font-size="8.5" font-family="monospace">${label}</text>
      <text x="${d.x+11}" y="${d.y+1}" fill="${col}" font-size="7.5" font-family="monospace" opacity="0.75">${d.speed}m/s · ${d.zone}</text>`;
  });
  html += `<circle cx="${cx}" cy="${cy}" r="4" fill="#28d98c"/>`;
  svg.innerHTML = html;
  radarAngle += 0.045;
}
setInterval(renderRadar, 80);

/* ---------------- airport map ---------------- */
function renderMap(){
  const svg = document.getElementById("mapSvg");
  if (!svg) return;
  let html = `<rect width="500" height="290" fill="#0a1510"/>`;
  Object.entries(ZONE_RECTS).forEach(([z,r])=>{
    const cnt = detections.filter(d=>d.zone===z).length;
    const hi = detections.filter(d=>d.zone===z && d.threat==="high").length;
    const fill = hi>0 ? "rgba(255,77,79,0.18)" : cnt>0 ? "rgba(40,217,140,0.1)" : "rgba(255,255,255,0.03)";
    const stroke = hi>0 ? "#ff4d4f" : "#1c3326";
    html += `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="${fill}" stroke="${stroke}" stroke-width="1" rx="4"/>
      <text x="${r.x+8}" y="${r.y+16}" fill="#5a9a7a" font-size="10" font-family="monospace">${z}</text>`;
  });
  html += `<rect x="35" y="118" width="430" height="14" fill="#2c2c2c"/>`;
  for (let x=45; x<460; x+=30) html += `<rect x="${x}" y="123" width="14" height="4" fill="#e8e8e8"/>`;
  html += `<text x="250" y="150" fill="#8a8a8a" font-size="8" text-anchor="middle" font-family="monospace">RWY 09/27</text>
    <rect x="220" y="4" width="60" height="20" fill="#2e4a66" rx="2"/>
    <text x="250" y="17" fill="#cfe3f5" font-size="7" text-anchor="middle" font-family="monospace">TERMINAL</text>`;
  GEOFENCES.forEach(g=>{
    html += `<circle cx="${g.x}" cy="${g.y}" r="${g.r}" fill="rgba(255,77,79,0.06)" stroke="#ff4d4f" stroke-width="1.2" stroke-dasharray="4,3"/>
      <text x="${g.x}" y="${g.y-g.r-4}" fill="#ff4d4f" font-size="7.5" text-anchor="middle" font-family="monospace">${g.name}</text>`;
  });
  detections.forEach(d=>{
    const col = threatColor(d);
    html += `<g transform="translate(${d.map_x},${d.map_y}) rotate(${d.heading})">${d.type==="drone"?droneIcon(col):birdIcon(col)}</g>
      <text x="${d.map_x+10}" y="${d.map_y+3}" fill="${col}" font-size="7.5" font-family="monospace">${d.speed}m/s</text>`;
  });
  svg.innerHTML = html;
}

/* ---------------- camera simulation ---------------- */
function renderCamera(){
  const wrap = document.getElementById("camInner");
  if (!wrap) return;
  let html = `<div style="position:absolute;inset:0;background:#5f92bd"></div>
    <div style="position:absolute;left:78%;top:8%;width:34px;height:34px;border-radius:50%;background:#ffe58a"></div>`;
  [[15,15],[40,10],[60,22],[20,30]].forEach(c=>{
    html += `<div style="position:absolute;left:${c[0]}%;top:${c[1]}%;width:46px;height:16px;border-radius:10px;background:rgba(255,255,255,0.7)"></div>`;
  });
  html += `<div style="position:absolute;left:0;right:0;bottom:0;height:18%;background:#3e4f38"></div>`;
  detections.forEach(d=>{
    const col = threatColor(d);
    const leftPct = ((d.x-60)/(440-60))*92+2, topPct = ((d.y-40)/(260-40))*78+2;
    const label = d.type==="drone" ? (d.model!=="—"?d.model:"UAV") : "Bird";
    html += `<div class="det-box" style="left:${leftPct}%;top:${topPct}%;width:60px;height:44px;border-color:${col}">
      <div class="lbl" style="background:${col}">${label} ${Math.round(d.confidence*100)}%</div></div>`;
  });
  wrap.innerHTML = html;
}

/* ---------------- thermal + spectrum ---------------- */
function renderThermal(){
  const grid = document.getElementById("thermalGrid");
  if (!grid) return;
  const hasDrone = detections.some(d=>d.type==="drone");
  const cells = Array.from({length:100},(_,i)=>{
    const heat = hasDrone ? Math.max(0,1-Math.abs(i-(20+Math.random()*60))/40) : Math.random()*0.3;
    const t = Math.min(1, heat+Math.random()*0.15);
    const r=Math.round(t*255), g=Math.round((1-t)*180), b=Math.round((1-t)*50);
    return `<div class="thermal-cell" style="background:rgb(${r},${g},${b})"></div>`;
  });
  grid.innerHTML = cells.join("");
}
let spectrum = Array(28).fill(0).map(()=>4+Math.random()*16);
function renderSpectrum(){
  const wrap = document.getElementById("spectrumWrap");
  if (!wrap) return;
  const hasDrone = detections.some(d=>d.type==="drone");
  spectrum = spectrum.map((v,i)=>{
    const base = hasDrone && i>10 && i<16 ? 50+Math.random()*45 : 4+Math.random()*18;
    return v*0.5+base*0.5;
  });
  wrap.innerHTML = spectrum.map(v=>{
    const col = v>45?"#ff4d4f":v>25?"#ffb020":"#3aa0ff";
    return `<div class="bar" style="height:${Math.round(v)}%;background:${col}"></div>`;
  }).join("");
}
setInterval(()=>{ if (activeTab()==="sensors"){ renderThermal(); renderSpectrum(); } }, 400);

/* ---------------- gauges + weather ---------------- */
function gaugeSvg(pct, color){
  const r=26, circ=2*Math.PI*r, off=circ*(1-Math.max(0,Math.min(1,pct)));
  return `<svg width="60" height="60" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="${r}" fill="none" stroke="#1c2740" stroke-width="6"/>
    <circle cx="32" cy="32" r="${r}" fill="none" stroke="${color}" stroke-width="6" stroke-linecap="round"
      stroke-dasharray="${circ}" stroke-dashoffset="${off}" transform="rotate(-90 32 32)"/></svg>`;
}
function renderGauges(){
  const g = document.getElementById("gaugeGrid");
  if (!g) return;
  const h = window.__health || {fps:27,gpu:58,latency:14};
  const avgConf = detections.length ? detections.reduce((a,b)=>a+b.confidence,0)/detections.length : 0.9;
  const items = [
    {l:"Inference FPS", v:Math.round(h.fps)+" fps", pct:h.fps/30, c:"#1d9e75"},
    {l:"GPU load", v:Math.round(h.gpu)+"%", pct:h.gpu/100, c:h.gpu>80?"#ff4d4f":"#3aa0ff"},
    {l:"Latency", v:Math.round(h.latency)+"ms", pct:1-(h.latency/28), c:"#9b8cf2"},
    {l:"Avg confidence", v:Math.round(avgConf*100)+"%", pct:avgConf, c:"#28d98c"},
  ];
  g.innerHTML = items.map(it=>`<div class="gauge">${gaugeSvg(it.pct,it.c)}<div class="v">${it.v}</div><div class="l">${it.l}</div></div>`).join("");
}
function windDirLabel(deg){ const dirs=["N","NE","E","SE","S","SW","W","NW"]; return dirs[Math.round(deg/45)%8]; }
function renderWeather(){
  const wrap = document.getElementById("weatherGrid");
  if (!wrap) return;
  const w = window.__weather || {wind:12,dir:210,visibility:8,precip:false};
  const items = [
    {v:Math.round(w.wind)+" kt", l:"Wind speed"}, {v:windDirLabel(w.dir), l:"Wind dir"},
    {v:w.visibility.toFixed(1)+" km", l:"Visibility"}, {v:w.precip?"Light rain":"None", l:"Precipitation"},
  ];
  wrap.innerHTML = items.map(it=>`<div class="weather-item"><div class="v">${it.v}</div><div class="l">${it.l}</div></div>`).join("");
  const highThreats = detections.filter(d=>d.threat==="high").length;
  let risk = (w.wind/35)*30 + (1-w.visibility/10)*25 + (w.precip?15:0) + Math.min(30,highThreats*15);
  risk = Math.max(5, Math.min(100, risk));
  const label = risk>65?"High":risk>35?"Moderate":"Low";
  const color = risk>65?"#ff4d4f":risk>35?"#ffb020":"#28d98c";
  document.getElementById("riskBar").style.width = risk+"%";
  document.getElementById("riskBar").style.background = color;
  document.getElementById("riskLabel").textContent = label;
  document.getElementById("riskLabel").style.color = color;
}

/* ---------------- event log + alerts ---------------- */
function prependEvent(entry){
  const log = document.getElementById("eventLog");
  if (!log) return;
  const el = document.createElement("div");
  el.style.cssText = "font-size:11px;padding:6px 8px;border-radius:6px;margin-bottom:5px;background:var(--panel-alt);display:flex;gap:8px";
  const color = entry.severity==="critical" ? "var(--red)" : entry.severity==="warning" ? "var(--amber)" : "var(--text-dim)";
  el.innerHTML = `<span style="font-family:var(--mono);color:var(--text-faint);white-space:nowrap">${entry.time}</span><span style="color:${color}">${entry.message}</span>`;
  log.insertBefore(el, log.firstChild);
  while (log.children.length > 14) log.removeChild(log.lastChild);
}
function showAlert(msg){
  if (alertShown) return;
  alertShown = true;
  document.getElementById("alertMsg").textContent = msg;
  document.getElementById("alertBanner").style.display = "flex";
  setTimeout(()=>{ alertShown=false; document.getElementById("alertBanner").style.display="none"; }, 8000);
}

/* ---------------- charts ---------------- */
function destroyIf(key){ if (chartInstances[key]) chartInstances[key].destroy(); }
function makeSpeedChart(){
  const ctx = document.getElementById("speedChart"); if (!ctx) return;
  destroyIf("speed");
  chartInstances.speed = new Chart(ctx, { type:"line",
    data:{ labels:Array(20).fill(""), datasets:[{ data:[...speedHistory], borderColor:"#3aa0ff",
      backgroundColor:"rgba(58,160,255,0.1)", borderWidth:1.5, pointRadius:0, fill:true, tension:0.4 }] },
    options:{ responsive:true, maintainAspectRatio:false, plugins:{legend:{display:false}},
      scales:{ x:{display:false}, y:{min:0,max:45,ticks:{color:"#8a97ad",font:{size:10}},grid:{color:"#151f34"}} } } });
}
function makeClassChart(){
  const ctx = document.getElementById("classChart"); if (!ctx) return;
  const drones = detections.filter(d=>d.type==="drone").length, birds = detections.length-drones;
  destroyIf("cls");
  chartInstances.cls = new Chart(ctx, { type:"doughnut",
    data:{ labels:["Drone","Bird"], datasets:[{ data:[drones,birds], backgroundColor:["#9b8cf2","#3aa0ff"], borderWidth:0 }] },
    options:{ responsive:true, maintainAspectRatio:false, plugins:{legend:{labels:{color:"#8a97ad"}}}, cutout:"65%" } });
}
function makeTypeChart(){
  const ctx = document.getElementById("typeChart"); if (!ctx) return;
  const counts = {};
  detections.filter(d=>d.type==="drone").forEach(d=>counts[d.model]=(counts[d.model]||0)+1);
  destroyIf("type");
  chartInstances.type = new Chart(ctx, { type:"bar",
    data:{ labels:Object.keys(counts), datasets:[{ data:Object.values(counts), backgroundColor:"#3aa0ff", borderWidth:0, borderRadius:4 }] },
    options:{ indexAxis:"y", responsive:true, maintainAspectRatio:false, plugins:{legend:{display:false}},
      scales:{ x:{ticks:{color:"#8a97ad",font:{size:9}},grid:{color:"#151f34"}}, y:{ticks:{color:"#8a97ad",font:{size:9}},grid:{display:false}} } } });
}
function makeHistoryChart(){
  const ctx = document.getElementById("historyChart"); if (!ctx) return;
  destroyIf("hist");
  chartInstances.hist = new Chart(ctx, { type:"line",
    data:{ labels:Array.from({length:24},(_,i)=>i+":00"), datasets:[{ data:hourlyHistory, borderColor:"#28d98c",
      backgroundColor:"rgba(40,217,140,0.1)", borderWidth:1.5, pointRadius:2, fill:true, tension:0.4 }] },
    options:{ responsive:true, maintainAspectRatio:false, plugins:{legend:{display:false}},
      scales:{ x:{ticks:{color:"#8a97ad",font:{size:9},maxRotation:45}}, y:{min:0,ticks:{color:"#8a97ad",font:{size:9}},grid:{color:"#151f34"}} } } });
}
function makeAnomalyChart(){
  const ctx = document.getElementById("anomalyChart"); if (!ctx) return;
  const anom = detections.filter(d=>d.anomaly).length, norm = detections.length-anom;
  destroyIf("anom");
  chartInstances.anom = new Chart(ctx, { type:"doughnut",
    data:{ labels:["Anomaly","Normal"], datasets:[{ data:[anom,norm], backgroundColor:["#ff4d4f","#28d98c"], borderWidth:0 }] },
    options:{ responsive:true, maintainAspectRatio:false, plugins:{legend:{labels:{color:"#8a97ad"}}}, cutout:"65%" } });
}
function makeZoneChart(){
  const ctx = document.getElementById("zoneChart"); if (!ctx) return;
  const counts = {}; ZONES.forEach(z=>counts[z]=0);
  detections.forEach(d=>counts[d.zone]++);
  destroyIf("zone");
  chartInstances.zone = new Chart(ctx, { type:"bar",
    data:{ labels:Object.keys(counts), datasets:[{ data:Object.values(counts), backgroundColor:"#28d98c", borderWidth:0, borderRadius:4 }] },
    options:{ responsive:true, maintainAspectRatio:false, plugins:{legend:{display:false}},
      scales:{ x:{ticks:{color:"#8a97ad",font:{size:9}}}, y:{min:0,ticks:{color:"#8a97ad",font:{size:9}},grid:{color:"#151f34"}} } } });
}
function updateSpeedHistory(){
  const dr = detections.filter(d=>d.type==="drone");
  const avg = dr.length ? dr.reduce((a,b)=>a+b.speed,0)/dr.length : 0;
  speedHistory.shift(); speedHistory.push(parseFloat((avg + (Math.random()*4-2)).toFixed(1)));
  if (chartInstances.speed){ chartInstances.speed.data.datasets[0].data=[...speedHistory]; chartInstances.speed.update("none"); }
}

/* ---------------- datasets / videos / performance (static, loaded once) ---------------- */
async function loadStatic(){
  const [datasets, videos, perf, hist, geofences] = await Promise.all([
    api("/api/datasets"), api("/api/videos"), api("/api/performance"), api("/api/history"), api("/api/geofences"),
  ]);
  GEOFENCES = geofences;
  hourlyHistory = hist;

  document.getElementById("datasetGrid").innerHTML = datasets.map(d=>`
    <div class="dataset-card">
      <div class="name">${d.name}</div><div class="meta">${d.meta} · ${d.type}</div>
      <a class="btn small" href="${d.url}" target="_blank" rel="noopener">Download ↗</a>
    </div>`).join("");

  document.getElementById("videoGrid").innerHTML = videos.map(v=>`
    <div class="video-card">
      <a class="video-thumb" href="${v.url}" target="_blank" rel="noopener"><span class="play-dot">▶</span></a>
      <div class="name">${v.title}</div><div class="meta">${v.desc}</div>
      <a class="btn small" href="${v.url}" target="_blank" rel="noopener">Watch ↗</a>
    </div>`).join("");

  const cm = perf.confusion_matrix;
  document.getElementById("matrixTable").innerHTML = `
    <tr><th></th><th>Predicted: Drone</th><th>Predicted: Bird</th></tr>
    <tr><th>Actual: Drone</th><td style="background:rgba(40,217,140,.12)">${cm.drone_as_drone}</td><td>${cm.drone_as_bird}</td></tr>
    <tr><th>Actual: Bird</th><td>${cm.bird_as_drone}</td><td style="background:rgba(40,217,140,.12)">${cm.bird_as_bird}</td></tr>`;
  document.getElementById("perfStats").innerHTML = [
    ["Accuracy",perf.accuracy],["Precision (drone)",perf.precision_drone],["Recall (drone)",perf.recall_drone],
    ["F1 score",perf.f1],["Anomaly detection rate",perf.anomaly_detection_rate],["False positive rate",perf.false_positive_rate],
  ].map(([l,v])=>`<div class="perf-stat"><div class="v">${(v*100).toFixed(1)}%</div><div class="l">${l}</div></div>`).join("");
}

/* ---------------- filters ---------------- */
document.getElementById("fType").onchange = e=>{ filters.type=e.target.value; renderTable(); renderThreats(); };
document.getElementById("fThreat").onchange = e=>{ filters.threat=e.target.value; renderTable(); renderThreats(); };
document.getElementById("fZone").onchange = e=>{ filters.zone=e.target.value; renderTable(); renderThreats(); };
document.getElementById("fConf").oninput = e=>{
  filters.minConf = parseInt(e.target.value)/100;
  document.getElementById("confVal").textContent = e.target.value+"%";
  renderTable(); renderThreats();
};
function populateZoneFilter(){
  const sel = document.getElementById("fZone");
  ZONES.forEach(z=>{ const o=document.createElement("option"); o.value=z; o.textContent=z; sel.appendChild(o); });
}

/* ---------------- response actions ---------------- */
document.querySelectorAll("[data-action]").forEach(btn=>{
  btn.onclick = async ()=>{
    try { await api(`/api/actions/${btn.dataset.action}`, { method:"POST",
      headers:{"Content-Type":"application/json"}, body: JSON.stringify({}) }); }
    catch(e){ console.error(e); }
  };
});

/* ---------------- export report ---------------- */
document.getElementById("exportBtn").onclick = ()=>{
  const report = {
    generated_at: new Date().toISOString(),
    stats: {
      total: detections.length,
      drones: detections.filter(d=>d.type==="drone").length,
      birds: detections.filter(d=>d.type==="bird").length,
      anomalies: detections.filter(d=>d.anomaly).length,
      high_threats: detections.filter(d=>d.threat==="high").length,
    },
    detections,
  };
  const blob = new Blob([JSON.stringify(report,null,2)], {type:"application/json"});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `incident-report-${Date.now()}.json`;
  a.click();
};

/* ---------------- tabs ---------------- */
function activeTab(){ return document.querySelector(".tab.active")?.dataset.tab; }
document.querySelectorAll(".tab").forEach(tab=>{
  tab.onclick = ()=>{
    document.querySelectorAll(".tab").forEach(t=>t.classList.remove("active"));
    document.querySelectorAll(".tabpanel").forEach(p=>p.classList.remove("active"));
    tab.classList.add("active");
    document.getElementById("tab-"+tab.dataset.tab).classList.add("active");
    if (tab.dataset.tab==="analytics"){ makeClassChart(); makeTypeChart(); makeHistoryChart(); makeAnomalyChart(); makeZoneChart(); makeSpeedChart(); }
    if (tab.dataset.tab==="map") renderMap();
    if (tab.dataset.tab==="camera") renderCamera();
    if (tab.dataset.tab==="sensors"){ renderGauges(); renderWeather(); renderThermal(); renderSpectrum(); }
  };
});

/* ---------------- master render ---------------- */
function renderAll(){
  renderMetrics(); renderThreats(); renderTable();
  updateSpeedHistory();
  const t = activeTab();
  if (t==="camera") renderCamera();
  if (t==="map") renderMap();
  if (t==="sensors"){ renderGauges(); renderWeather(); }
}

/* ---------------- boot ---------------- */
async function boot(){
  populateZoneFilter();
  try {
    detections = await api("/api/detections");
  } catch (e) {
    console.error("Could not reach backend at", API_BASE, e);
    document.getElementById("connChip").innerHTML = '<span class="pulse"></span>Backend unreachable';
  }
  await loadStatic().catch(console.error);
  makeSpeedChart();
  renderAll();
  renderThermal();
}
boot();
