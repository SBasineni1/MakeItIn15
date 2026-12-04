// Route checker: add classes, see whether each walk between back-to-back classes fits the time between them.
// Uses graph.json (the campus walking graph), footprints.geojson, and classes.json (network/export_classes.py).
"use strict";

const $ = (id) => document.getElementById(id);
const STORE = "makeitin15.classes";
const DAYS = { M: "Monday", T: "Tuesday", W: "Wednesday", R: "Thursday", F: "Friday" };
const MAX_GRADE = 0.0833;          // ADA ramp limit; steeper path segments count as not step-free
const ALT = { penalty: 1.4, slack: 1.35, overlap: 0.6, find: 5, show: 3 };   // alternative routes, as in the analysis

let graph, classes, buildingIndex;  // buildingIndex: name -> graph building row
let mine = load();
let day = null, selected = null, routeChoice = 0;
const cache = new Map();

// ---------------------------------------------------------------- walking graph

function tobler(len, climb, descent) {   // seconds at Tobler's hiking speed (about 5 km/h on flat ground)
  if (!len) return 0;
  const slope = (climb - descent) / len;
  return len / (6 * Math.exp(-3.5 * Math.abs(slope + 0.05)) / 3.6);
}

function buildGraph(g) {
  const n = g.nodes.length, m = g.edges.length;
  const deg = new Int32Array(n + 1);
  for (const [u, v] of g.edges) { deg[u + 1]++; deg[v + 1]++; }
  for (let i = 0; i < n; i++) deg[i + 1] += deg[i];
  const start = deg.slice(), fill = deg.slice(0, n);
  const to = new Int32Array(2 * m), edge = new Int32Array(2 * m), fwd = new Uint8Array(2 * m);
  const time = new Float64Array(2 * m);
  const stepfree = new Uint8Array(m);
  g.edges.forEach(([u, v, len, climb, descent, a], i) => {
    const [highway, , , source] = g.attrs[a];
    const steep = (source === "osm" || source === "manual") && len >= 10 && Math.abs(climb - descent) / len > MAX_GRADE;
    stepfree[i] = highway !== "steps" && !steep;
    let k = fill[u]++;
    to[k] = v; edge[k] = i; fwd[k] = 1; time[k] = tobler(len, climb, descent);
    k = fill[v]++;
    to[k] = u; edge[k] = i; fwd[k] = 0; time[k] = tobler(len, descent, climb);
  });
  return { n, start, to, edge, fwd, time, stepfree, len: g.edges.map((e) => e[2]), coords: g.edges.map((e) => e[6]) };
}

// Dijkstra with a binary heap; returns the list of half-edge indices from src to dst, or null.
function shortest(G, src, dst, weight) {
  const dist = new Float64Array(G.n).fill(Infinity), via = new Int32Array(G.n).fill(-1);
  const heap = [[0, src]];
  dist[src] = 0;
  while (heap.length) {
    const [d, u] = pop(heap);
    if (d > dist[u]) continue;
    if (u === dst) break;
    for (let k = G.start[u]; k < G.start[u + 1]; k++) {
      const w = weight(k);
      if (w === Infinity) continue;
      const v = G.to[k], nd = d + w;
      if (nd < dist[v]) { dist[v] = nd; via[v] = k; push(heap, [nd, v]); }
    }
  }
  if (dist[dst] === Infinity) return null;
  const path = [];
  for (let v = dst; v !== src; ) { const k = via[v]; path.push(k); v = from(G, k); }
  return path.reverse();
}
function from(G, k) {   // the node a half-edge leaves: the other end of its edge
  const e = graph.edges[G.edge[k]];
  return G.fwd[k] ? e[0] : e[1];
}
function push(h, x) {
  h.push(x);
  for (let i = h.length - 1; i > 0; ) {
    const p = (i - 1) >> 1;
    if (h[p][0] <= h[i][0]) break;
    [h[p], h[i]] = [h[i], h[p]]; i = p;
  }
}
function pop(h) {
  const top = h[0], last = h.pop();
  if (h.length) {
    h[0] = last;
    for (let i = 0; ; ) {
      const l = 2 * i + 1, r = l + 1;
      let s = i;
      if (l < h.length && h[l][0] < h[s][0]) s = l;
      if (r < h.length && h[r][0] < h[s][0]) s = r;
      if (s === i) break;
      [h[s], h[i]] = [h[i], h[s]]; i = s;
    }
  }
  return top;
}

// Reasonable routes, as in the poster's analysis: find the fastest, make each direction of every edge it uses
// ALT.penalty times slower, search again, and keep a route if it is no slower than ALT.slack x the fastest
// and shares less than ALT.overlap of its length with each route kept. Up to ALT.find routes; show the fastest few.
function routes(a, b, stepfree) {
  const key = `${a}|${b}|${stepfree}`;
  if (cache.has(key)) return cache.get(key);
  const G = graph.G, A = buildingIndex.get(a), B = buildingIndex.get(b);
  const snap = tobler(A[4] + B[4], 0, 0);
  const pen = new Float64Array(G.to.length).fill(1);
  const allowed = (k) => !stepfree || G.stepfree[G.edge[k]];
  const kept = [];
  for (let i = 0; i < 40 && kept.length < ALT.find; i++) {
    const path = shortest(G, A[3], B[3], (k) => (allowed(k) ? G.time[k] * pen[k] : Infinity));
    if (!path) break;
    const secs = path.reduce((s, k) => s + G.time[k], 0) + snap;
    const edges = new Set(path.map((k) => G.edge[k]));
    const path_m = [...edges].reduce((s, e) => s + G.len[e], 0);
    const fresh = kept.every((r) => {
      let shared = 0;
      for (const e of edges) if (r.edges.has(e)) shared += G.len[e];
      return shared < ALT.overlap * path_m;
    });
    if (!kept.length || (secs <= ALT.slack * kept[0].secs && fresh)) kept.push({ path, edges, secs, length: path_m + A[4] + B[4] });
    for (const k of path) pen[k] *= ALT.penalty;
  }
  const best = kept.sort((x, y) => x.secs - y.secs).slice(0, ALT.show);
  cache.set(key, best);
  return best;
}

function line(r) {   // [[lat, lng], ...] along a route
  const pts = [];
  for (const k of r.path) {
    const c = graph.G.coords[graph.G.edge[k]];
    const seg = [];
    for (let i = 0; i < c.length; i += 2) seg.push([c[i], c[i + 1]]);
    if (!graph.G.fwd[k]) seg.reverse();
    pts.push(...(pts.length ? seg.slice(1) : seg));
  }
  return pts;
}

function nodesOf(r) {   // graph node ids along a route
  const G = graph.G, out = [from(G, r.path[0])];
  for (const k of r.path) out.push(G.to[k]);
  return out;
}

// ---------------------------------------------------------------- schedule

function load() {
  try { return JSON.parse(localStorage.getItem(STORE)) || []; } catch { return []; }
}
function save() { localStorage.setItem(STORE, JSON.stringify(mine)); }

const clock = (min) => `${((Math.floor(min / 60) + 11) % 12) + 1}:${String(min % 60).padStart(2, "0")}`;
const span = (c) => `${c.days} ${clock(c.start)}–${clock(c.end)}`;
const speed = () => Number($("speed").value);
const minutes = (secs) => (secs / 60) * (5 / speed());   // the slider rescales Tobler's pace: 5 km/h = as computed
const stepfree = () => $("stepfree").checked;
const keyOf = (a, b) => `${day}:${a.id}>${b.id}`;

function today() { return mine.filter((c) => c.days.includes(day)).sort((x, y) => x.start - y.start); }
function pairs(list = today()) {
  const out = [];
  for (let i = 0; i + 1 < list.length; i++) out.push([list[i], list[i + 1]]);
  return out;
}

// What a walk comes to: null when there's nothing to route (overlap, same building, no route).
function assess(a, b) {
  const gap = b.start - a.end;
  if (gap < 0) return { gap, kind: "overlap" };
  if (a.building === b.building) return { gap, kind: "same" };
  const rs = routes(a.building, b.building, stepfree());
  if (!rs.length) return { gap, kind: "none" };
  const choice = selected === keyOf(a, b) ? Math.min(routeChoice, rs.length - 1) : 0;
  const walk = minutes(rs[choice].secs);
  return { gap, kind: "walk", rs, choice, walk, ok: walk <= gap, spare: gap - walk };
}
const spareText = (x) => (x.spare >= 0
  ? (x.spare < 1 ? `${Math.round(x.spare * 60)} s to spare` : `${x.spare.toFixed(1)} min to spare`)
  : `${(-x.spare).toFixed(1)} min short`);

// ---------------------------------------------------------------- panel

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) e.append(k);
  return e;
}

function classRow(c) {
  const code = c.name.replace(/ (LEC|DIS|LAB|SEM|REC|STU|IND|PRA|CLN|FLD|TA|RSC|WRK|COL)$/, "");
  const comp = c.name.slice(code.length).trim();
  return el("li", { class: "cls" },
    el("div", {}, el("p", { class: "cls-name" }, code),
      el("p", { class: "cls-title" }, [comp, c.title].filter(Boolean).join(" · "))),
    el("p", { class: "cls-time" }, `${clock(c.start)} — ${clock(c.end)}`),
    el("p", { class: "cls-where" }, `${c.building}${c.room ? `, ${c.room}` : ""}`,
      el("button", { type: "button", class: "link", "aria-label": `Remove ${c.name}`, onclick: () => {
        mine = mine.filter((x) => x.id !== c.id); save(); renderAll();
      } }, "Remove")));
}

function walkRow(a, b) {
  const x = assess(a, b), key = keyOf(a, b), on = selected === key;
  let top, middle = null, bottom;
  if (x.kind === "overlap") {
    top = [el("span", {}, "Classes overlap"), el("span", { class: "v-late" }, "Can't make it")];
    bottom = [el("span", {}, `${clock(b.start)} starts before ${clock(a.end)}`)];
  } else if (x.kind === "same") {
    top = [el("span", {}, "Same building"), el("span", {}, "Makes it")];
    bottom = [el("span", {}, `${x.gap} min between classes`)];
  } else if (x.kind === "none") {
    top = [el("span", {}, stepfree() ? "No step-free route on our map" : "No route found"), el("span", {}, "")];
    bottom = [el("span", {}, `${a.building} → ${b.building}`)];
  } else {
    const scale = Math.max(x.walk, x.gap, 1), pct = (v) => `${(100 * v) / scale}%`;
    top = [el("span", {}, `Walk ${x.walk.toFixed(1)} min`),
      el("span", { class: x.ok ? "" : "v-late" }, x.ok ? "Makes it" : "Too far")];
    middle = el("div", { class: "meter", role: "img", "aria-label": `${x.walk.toFixed(1)} minute walk, ${x.gap} minutes between classes` },
      el("div", { class: "fill", style: `width:${pct(Math.min(x.walk, x.gap))}` }),
      x.walk > x.gap ? el("div", { class: "over", style: `left:${pct(x.gap)};width:${pct(x.walk - x.gap)}` }) : null,
      el("div", { class: "limit", style: `left:calc(${pct(x.gap)} - 1px)` }));
    bottom = [el("span", {}, `${x.gap} min between classes`), el("span", {}, spareText(x))];
  }
  const main = el("button", { type: "button", class: "walk-main", "aria-pressed": on, onclick: () => select(key) },
    el("div", { class: "walk-top" }, top), middle, el("div", { class: "walk-bottom" }, bottom));
  const opts = on && x.kind === "walk" && x.rs.length > 1 ? el("div", { class: "routes", role: "group", "aria-label": "Route options" },
    x.rs.map((r, j) => el("button", { type: "button", "aria-pressed": j === x.choice, onclick: () => { routeChoice = j; renderAll(); } },
      `${j === 0 ? "Fastest" : `Route ${j + 1}`} · ${minutes(r.secs).toFixed(1)} min`))) : null;
  return el("li", { class: `walk${on ? " is-on" : ""}` }, main, opts);
}

function renderSchedule() {
  const list = today(), rows = [];
  list.forEach((c, i) => { if (i) rows.push(walkRow(list[i - 1], c)); rows.push(classRow(c)); });
  $("schedule").replaceChildren(...rows);
  const empty = $("schedule-empty");
  empty.hidden = list.length > 0;
  empty.textContent = mine.length ? `No classes on ${DAYS[day]}.` : "No classes yet. Search for a course above.";
}

function renderDays() {
  const has = (d) => mine.some((c) => c.days.includes(d));
  if (!day || !has(day)) {
    const now = "UMTWRFS"[new Date().getDay()];
    day = has(now) ? now : Object.keys(DAYS).find(has) || day || "M";
  }
  for (const b of document.querySelectorAll(".days button")) {
    const on = b.dataset.day === day;
    b.setAttribute("aria-selected", on);
    b.tabIndex = on ? 0 : -1;
  }
}

function renderAll() {
  renderDays();
  const ps = pairs();
  if (!ps.some(([a, b]) => keyOf(a, b) === selected)) {
    const first = ps.find(([a, b]) => a.building !== b.building && b.start >= a.end) || ps[0];
    selected = first ? keyOf(...first) : null; routeChoice = 0;
  }
  renderSchedule();
  drawSelected();
}

function select(key) {
  if (selected === key) return;
  selected = key; routeChoice = 0; renderAll();
}

// ---------------------------------------------------------------- map

const map = L.map("map", { preferCanvas: true, zoomSnap: 0.25, attributionControl: true });
map.attributionControl.setPrefix(false).addAttribution("Paths © OpenStreetMap contributors · Footprints: Cornell Facilities");
map.setView([42.4473, -76.481], 15.5);
const base = L.layerGroup().addTo(map);
const layer = L.layerGroup().addTo(map);
const ink = getComputedStyle(document.documentElement);
const color = (v) => ink.getPropertyValue(v).trim();

function drawBase(footprints) {
  L.geoJSON(footprints, { interactive: false, style: { stroke: false, fillColor: color("--map-building"), fillOpacity: 1 } }).addTo(base);
  const lines = graph.edges.map((e) => { const c = e[6], p = []; for (let i = 0; i < c.length; i += 2) p.push([c[i], c[i + 1]]); return p; });
  L.polyline(lines, { interactive: false, color: color("--map-path"), weight: 1, opacity: 0.75 }).addTo(base);
}

function square(latlng) {
  return L.marker(latlng, { interactive: false, keyboard: false,
    icon: L.divIcon({ className: "mark", iconSize: [18, 18], iconAnchor: [9, 9] }) });
}

function drawSelected() {
  layer.clearLayers();
  for (const id of ["est", "caption", "profile"]) $(id).hidden = true;
  const pair = pairs().find(([a, b]) => keyOf(a, b) === selected);
  if (!pair) return;
  const [a, b] = pair, x = assess(a, b);
  const A = buildingIndex.get(a.building), B = buildingIndex.get(b.building);
  let bounds = L.latLngBounds([[A[1], A[2]], [B[1], B[2]]]);

  if (x.kind === "walk") {
    x.rs.forEach((r, j) => {
      if (j !== x.choice) L.polyline(line(r), { color: "#000", weight: 2.5, opacity: 0.45, dashArray: "6 6" }).addTo(layer);
    });
    const r = x.rs[x.choice];
    const pl = L.polyline(line(r), { color: x.ok ? "#000" : color("--red"), weight: 6, lineJoin: "miter", lineCap: "square" }).addTo(layer);
    bounds = bounds.extend(pl.getBounds());
    $("est-time").textContent = `Est. time: ${x.walk.toFixed(1)} min`;
    $("est-dist").textContent = `${Math.round(r.length).toLocaleString()} meters walk`;
    $("est-verdict").textContent = `${x.ok ? "Makes it" : "Too far"} · ${spareText(x)}`;
    $("est-verdict").className = `est-verdict${x.ok ? "" : " late"}`;
    $("est").hidden = false;
    drawProfile(r);
  }
  const ends = a.building === b.building ? [["Start & end", A]] : [["Start", A], ["End", B]];
  ends.forEach(([label, P], i) => {
    square([P[1], P[2]]).addTo(layer)
      .bindTooltip(`${label}: ${P[0]}`, { permanent: true, direction: i ? "bottom" : "top", offset: [0, i ? 14 : -14], className: "place" });
  });
  $("cap-big").textContent = `${clock(a.end)} → ${clock(b.start)}`;
  $("cap-sub").textContent = `${DAYS[day]} · ${a.name} to ${b.name}`;
  $("caption").hidden = false;
  map.fitBounds(bounds, { paddingTopLeft: [150, 170], paddingBottomRight: [150, 250], maxZoom: 18 });
}

// Elevation along the route in 40 equal stretches, filled under the line: red where it climbs, mustard where it drops.
function drawProfile(r) {
  const G = graph.G, z = nodesOf(r).map((n) => graph.nodes[n][2]);
  const d = [0];
  r.path.forEach((k, i) => d.push(d[i] + G.len[G.edge[k]]));
  const total = d[d.length - 1] || 1;
  const at = (x) => {   // elevation at distance x, interpolated between nodes
    let i = 1;
    while (i < d.length - 1 && d[i] < x) i++;
    const t = d[i] === d[i - 1] ? 0 : (x - d[i - 1]) / (d[i] - d[i - 1]);
    return z[i - 1] + t * (z[i] - z[i - 1]);
  };
  const N = 40, zs = Array.from({ length: N + 1 }, (_, i) => at((total * i) / N));
  const lo = Math.min(...zs), hi = Math.max(...zs), range = Math.max(hi - lo, 30);
  const X = (i) => (400 * i) / N, Y = (v) => 150 - (120 * (v - lo)) / range;
  let up = 0, down = 0, parts = "";
  for (let i = 0; i < N; i++) {
    const dz = zs[i + 1] - zs[i];
    if (dz > 0) up += dz; else down -= dz;
    const fill = dz > 0.4 ? color("--red") : dz < -0.4 ? color("--mustard") : color("--charcoal");
    parts += `<polygon fill="${fill}" points="${X(i)},160 ${X(i)},${Y(zs[i])} ${X(i + 1) + 0.8},${Y(zs[i + 1])} ${X(i + 1) + 0.8},160"/>`;
  }
  $("profile-svg").innerHTML = parts;
  $("profile-cap").textContent = `Elevation · ${Math.round(up)} m up · ${Math.round(down)} m down`;
  $("profile").hidden = false;
}

// ---------------------------------------------------------------- search and adding classes

function norm(s) { return s.toUpperCase().replace(/[^A-Z0-9]/g, ""); }

function search(q) {
  const box = $("results"), n = norm(q);
  if (n.length < 2) { box.hidden = true; return; }
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const byCourse = new Map();
  for (const m of classes.meetings) {
    const [codes, title] = m;
    const code = codes.find((c) => norm(c).startsWith(n));
    if (!code && !(q.length >= 3 && words.every((w) => title.toLowerCase().includes(w)))) continue;
    const k = code || codes[0];
    if (!byCourse.has(k)) { if (byCourse.size === 12) break; byCourse.set(k, { title, meetings: [] }); }
    byCourse.get(k).meetings.push(m);
  }
  box.replaceChildren(...(byCourse.size ? [...byCourse].map(([code, { title, meetings }]) => el("div", { class: "course" },
    el("h3", {}, code, " ", el("span", {}, title)),
    meetings.map((m) => {
      const c = fromMeeting(m, code), added = mine.some((y) => y.id === c.id);
      return el("button", { class: "meeting", type: "button", disabled: added, onclick: () => add(c) },
        el("span", {}, `${m[2]} ${m[3]} · ${c.building}`), el("span", { class: "when" }, added ? "Added" : span(c)));
    })))
    : [el("p", { class: "empty", style: "padding:12px 14px" }, "No matching course. Graduate and off-campus classes aren't listed: add them by hand.")]));
  box.hidden = false;
}

function fromMeeting(m, code) {
  const [codes, title, comp, sec, days, start, end, bi, room] = m;
  return { id: `${codes[0]}|${comp}|${sec}|${days}|${start}`, name: `${code} ${comp}`, title, days, start, end,
    building: classes.buildings[bi], room };
}

function add(c) {
  mine.push(c); save();
  if (!c.days.includes(day)) day = [...c.days].find((d) => d in DAYS) || day;
  $("q").value = ""; $("results").hidden = true;
  renderAll();
  $("q").focus();
}

$("q").addEventListener("input", (e) => search(e.target.value));
$("q").addEventListener("keydown", (e) => {
  if (e.key === "Escape") { e.target.value = ""; $("results").hidden = true; }
  if (e.key === "Enter") { const first = $("results").querySelector(".meeting:not(:disabled)"); if (first) first.click(); }
});
$("custom-toggle").addEventListener("click", () => { $("custom").hidden = false; $("custom-toggle").hidden = true; $("c-name").focus(); });
$("custom-cancel").addEventListener("click", () => { $("custom").hidden = true; $("custom-toggle").hidden = false; });
$("custom").addEventListener("submit", (e) => {
  e.preventDefault();
  const days = [...$("custom").querySelectorAll("fieldset input:checked")].map((i) => i.value).join("");
  const toMin = (v) => { const [h, m] = v.split(":").map(Number); return h * 60 + m; };
  const start = toMin($("c-start").value), end = toMin($("c-end").value);
  const err = !days ? "Pick at least one day." : end <= start ? "The class has to end after it starts." : "";
  $("c-error").textContent = err; $("c-error").hidden = !err;
  if (err) return;
  const building = $("c-building").value, name = $("c-name").value.trim() || building;
  add({ id: `custom|${name}|${building}|${days}|${start}|${Date.now()}`, name, title: "", days, start, end, building, room: "" });
  $("custom").reset(); $("custom").hidden = true; $("custom-toggle").hidden = false;
});

// ---------------------------------------------------------------- options and day tabs

$("speed").addEventListener("input", () => { $("speed-out").value = `${speed().toFixed(1)} km/h`; renderAll(); });
$("stepfree").addEventListener("change", () => { routeChoice = 0; renderAll(); });
document.querySelector(".days").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  day = b.dataset.day; selected = null; renderAll();
});
document.querySelector(".days").addEventListener("keydown", (e) => {
  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
  const tabs = [...document.querySelectorAll(".days button")];
  const i = tabs.findIndex((t) => t.dataset.day === day);
  const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
  next.focus(); next.click();
});

// ---------------------------------------------------------------- start

const json = (url) => fetch(url).then((r) => { if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); });
Promise.all([json("graph.json"), json("classes.json"), json("footprints.geojson")])
  .then(([g, c, f]) => {
    graph = g; classes = c;
    graph.G = buildGraph(g);
    buildingIndex = new Map(g.buildings.map((b) => [b[0], b]));
    mine = mine.filter((x) => buildingIndex.has(x.building));
    const [season, yy] = [c.term.slice(0, 2), c.term.slice(2)];
    $("meta").innerHTML = `${{ FA: "Fall", SP: "Spring", SU: "Summer", WI: "Winter" }[season] || season} 20${yy}<br>Cornell<br>Ithaca, NY`;
    $("c-building").replaceChildren(...[...buildingIndex.keys()].sort().map((n) => el("option", { value: n }, n)));
    drawBase(f);
    $("q").disabled = false;
    $("status").textContent = "";
    renderAll();
  })
  .catch((err) => { $("status").textContent = `Couldn't load the walking map (${err.message}). Reload the page to try again.`; });
