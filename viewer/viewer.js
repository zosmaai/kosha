import * as THREE from "three";
import ForceGraph3D from "3d-force-graph";
import { buildGraphData, CATEGORY_COLORS, KIND_COLORS } from "./graph.js";

const state = {
  data: { entities: [], memories: [] },
  filters: { entity: "", categories: ["fact", "lesson", "howto"], activeOnly: true },
};

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// soft radial dot, reused for glow halos and starfield
function dotTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, "rgba(255,255,255,1)");
  r.addColorStop(0.25, "rgba(255,255,255,0.55)");
  r.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
const softDot = dotTexture();

// fuzzy cloud for the nebula haze: overlapping blobs, edge-masked so sprites show no square border
function cloudTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d");
  for (let i = 0; i < 14; i++) {
    const x = 96 + Math.random() * 64;
    const y = 96 + Math.random() * 64;
    const r = 30 + Math.random() * 60;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, "rgba(255,255,255,0.22)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 256);
  }
  g.globalCompositeOperation = "destination-in";
  const mask = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  mask.addColorStop(0.4, "rgba(0,0,0,1)");
  mask.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = mask;
  g.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}

const graph = new ForceGraph3D(document.getElementById("graph"), {
  rendererConfig: { antialias: true },
})
  .backgroundColor("#05030f")
  .nodeId("id")
  .nodeColor((n) => n.color)
  .nodeVal((n) => n.val)
  .nodeLabel((n) => (n.kind === "memory" ? n.memory.content : `entity: ${n.label}`))
  .nodeThreeObject((n) => {
    const r = Math.cbrt(n.val);
    const group = new THREE.Group();
    const core = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: softDot,
        color: new THREE.Color(n.color).lerp(new THREE.Color(0xffffff), 0.55),
        transparent: true,
        opacity: 1,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    core.scale.setScalar(2.6 * r);
    const halo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: softDot,
        color: n.color,
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    halo.scale.setScalar(7 * r);
    group.add(core, halo);
    return group;
  })
  .linkColor((l) => (l.kind === "supersede" ? "#ffb347" : "#9fb4ff"))
  .linkWidth((l) => (l.kind === "supersede" ? 1.6 : 0.6))
  .linkOpacity(0.35)
  .linkCurvature(0.15)
  .linkDirectionalParticles((l) => (l.kind === "supersede" ? 3 : 0), 3)
  .linkDirectionalParticleColor(() => "#ffb347")
  .onNodeClick((n) => {
    showDetails(n);
    const near = new Set([n.id]);
    for (const l of graph.graphData().links) {
      const s = typeof l.source === "object" ? l.source.id : l.source;
      const t = typeof l.target === "object" ? l.target.id : l.target;
      if (s === n.id) near.add(t);
      if (t === n.id) near.add(s);
    }
    graph.cameraPosition({ x: 0, y: 0, z: 140 }, { x: 0, y: 0, z: 0 }, 600);
  })
  .onBackgroundClick(hideDetails);

// deep space: fog for depth, starfield shell, nebula haze — all inside the library's scene
const scene = graph.scene();
scene.fog = new THREE.FogExp2(0x05030f, 0.0004);

const STAR_COUNT = 1400;
const starPos = new Float32Array(STAR_COUNT * 3);
const starCol = new Float32Array(STAR_COUNT * 3);
const palette = [0xffffff, 0xcfe4ff, 0x9cc8ff, 0xb18cff, 0x7ff6ff].map((h) => new THREE.Color(h));
for (let i = 0; i < STAR_COUNT; i++) {
  const r = 900 + Math.random() * 700;
  const t = Math.random() * Math.PI * 2;
  const p = Math.acos(2 * Math.random() - 1);
  starPos.set([r * Math.sin(p) * Math.cos(t), r * Math.cos(p), r * Math.sin(p) * Math.sin(t)], i * 3);
  const c = palette[i % palette.length];
  starCol.set([c.r, c.g, c.b], i * 3);
}
const starGeo = new THREE.BufferGeometry();
starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
starGeo.setAttribute("color", new THREE.BufferAttribute(starCol, 3));
const stars = new THREE.Points(
  starGeo,
  new THREE.PointsMaterial({
    size: 3,
    sizeAttenuation: true,
    map: softDot,
    vertexColors: true,
    transparent: true,
    opacity: 0.8,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  }),
);
stars.frustumCulled = false;
scene.add(stars);

const cloudTex = cloudTexture();
for (let i = 0; i < 10; i++) {
  const cloud = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: cloudTex,
      color: [0x7b2cff, 0xff3fa4, 0x2ad1d6, 0x3a5bff][i % 4],
      transparent: true,
      opacity: 0.05,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    }),
  );
  cloud.position.set((Math.random() * 2 - 1) * 900, (Math.random() * 2 - 1) * 500, (Math.random() * 2 - 1) * 900);
  cloud.scale.setScalar(350 + Math.random() * 450);
  scene.add(cloud);
}

// idle orbit: slow rotation until the user touches the canvas, resumes after 12s
const controls = graph.controls();
controls.autoRotate = true;
controls.autoRotateSpeed = 0.5;
let idleTimer;

const canvas = graph.renderer().domElement;
canvas.addEventListener("pointerdown", () => {
  controls.autoRotate = false;
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => (controls.autoRotate = true), 12000);
});

let framed = false;
const panel = document.getElementById("details");
const stats = document.getElementById("stats");
const entitySelect = document.getElementById("entity");

function showDetails(node) {
  if (node.kind === "entity") {
    const own = state.data.memories.filter((m) => m.entity_id === node.entity.id);
    const active = own.filter((m) => m.status === "active").length;
    panel.innerHTML = `
      <span class="chip" style="--c:${KIND_COLORS[node.entity.kind] ?? "#8b949e"}">${esc(node.entity.kind)}</span>
      <h2>${esc(node.entity.name)}</h2>
      <dl><dt>memories</dt><dd>${active} active / ${own.length} total</dd></dl>`;
  } else {
    const m = node.memory;
    const successor = m.superseded_by
      ? state.data.memories.find((x) => x.id === m.superseded_by)
      : null;
    panel.innerHTML = `
      <span class="chip" style="--c:${CATEGORY_COLORS[m.category] ?? "#8b949e"}">${esc(m.category)}</span>
      <span class="chip dim">${esc(m.status)}</span>
      <h2>${esc(m.content)}</h2>
      <dl>
        <dt>entity</dt><dd>${esc(node.entityName)}</dd>
        <dt>created</dt><dd>${esc(m.created_at)}</dd>
        ${m.session_id ? `<dt>session</dt><dd>${esc(m.session_id)}</dd>` : ""}
        ${m.machine ? `<dt>machine</dt><dd>${esc(m.machine)}</dd>` : ""}
        ${m.cwd ? `<dt>cwd</dt><dd>${esc(m.cwd)}</dd>` : ""}
        ${m.model ? `<dt>model</dt><dd>${esc(m.model)}</dd>` : ""}
        ${successor ? `<dt>superseded by</dt><dd>${esc(successor.content.slice(0, 100))}</dd>` : ""}
      </dl>`;
  }
  panel.classList.add("open");
}

function hideDetails() {
  panel.classList.remove("open");
}

function render() {
  const { nodes, links } = buildGraphData(state.data, state.filters);
  graph.graphData({ nodes, links });

  const selected = entitySelect.value;
  entitySelect.innerHTML =
    '<option value="">all entities</option>' +
    state.data.entities
      .map((e) => `<option value="${esc(e.id)}">${esc(e.name)}</option>`)
      .join("");
  entitySelect.value = state.data.entities.some((e) => e.id === selected) ? selected : "";
  state.filters.entity = entitySelect.value;

  const active = state.data.memories.filter((m) => m.status === "active").length;
  stats.textContent = `${active} active / ${state.data.memories.length} memories · ${state.data.entities.length} entities`;
  const hud = document.getElementById("hud");
  hud.innerHTML =
    `<span>memories <b>${state.data.memories.length}</b></span>` +
    `<span>entities <b>${state.data.entities.length}</b></span>` +
    `<span>active <b>${active}</b></span>`;
}

async function refresh() {
  const res = await fetch("/api/graph");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  state.data = await res.json();
  render();
  if (!framed) {
    framed = true;
    // fixed distance frames the settled dandelion (~±170); zoomToFit misframes with sprite nodes
    graph.cameraPosition({ x: 0, y: 0, z: 520 }, { x: 0, y: 0, z: 0 }, 0);
  }
}

for (const cb of document.querySelectorAll("#categories input")) {
  cb.addEventListener("change", () => {
    state.filters.categories = [...document.querySelectorAll("#categories input:checked")].map((c) => c.value);
    render();
  });
}
entitySelect.addEventListener("change", () => {
  state.filters.entity = entitySelect.value;
  render();
});
document.getElementById("activeOnly").addEventListener("change", (ev) => {
  state.filters.activeOnly = ev.target.checked;
  render();
});
document.getElementById("refresh").addEventListener("click", () => {
  refresh().catch((err) => (stats.textContent = `failed to load: ${err.message}`));
});

refresh().catch((err) => (stats.textContent = `failed to load: ${err.message}`));
setInterval(() => refresh().catch(() => {}), 60_000);
