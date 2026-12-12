import ForceGraph3D from "3d-force-graph";
import { buildGraphData, CATEGORY_COLORS, KIND_COLORS } from "./graph.js";

const state = {
  data: { entities: [], memories: [] },
  filters: { entity: "", categories: ["fact", "lesson", "howto"], activeOnly: true },
};

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const graph = new ForceGraph3D(document.getElementById("graph"))
  .nodeId("id")
  .nodeColor((n) => n.color)
  .nodeVal((n) => n.val)
  .nodeLabel((n) => (n.kind === "memory" ? n.memory.content : `entity: ${n.label}`))
  .linkColor((l) => (l.kind === "supersede" ? "#f7a54a" : "#39404d"))
  .linkWidth((l) => (l.kind === "supersede" ? 1.6 : 0.4))
  .linkOpacity(0.7)
  .backgroundColor("#0d1117")
  .onNodeClick(showDetails)
  .onBackgroundClick(hideDetails);

const panel = document.getElementById("details");
const stats = document.getElementById("stats");
const entitySelect = document.getElementById("entity");

function showDetails(node) {
  if (node.kind === "entity") {
    const own = state.data.memories.filter((m) => m.entity_id === node.entity.id);
    const active = own.filter((m) => m.status === "active").length;
    panel.innerHTML = `
      <span class="chip" style="background:${KIND_COLORS[node.entity.kind] ?? "#8b949e"}">${esc(node.entity.kind)}</span>
      <h2>${esc(node.entity.name)}</h2>
      <dl><dt>memories</dt><dd>${active} active / ${own.length} total</dd></dl>`;
  } else {
    const m = node.memory;
    const successor = m.superseded_by
      ? state.data.memories.find((x) => x.id === m.superseded_by)
      : null;
    panel.innerHTML = `
      <span class="chip" style="background:${CATEGORY_COLORS[m.category] ?? "#8b949e"}">${esc(m.category)}</span>
      <span class="chip" style="background:#30363d;color:#e6edf3">${esc(m.status)}</span>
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
}

async function refresh() {
  const res = await fetch("/api/graph");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  state.data = await res.json();
  render();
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
