"use client";

import { useEffect, useRef } from "react";
import type { ForceGraph3DInstance } from "3d-force-graph";
import type * as ThreeNS from "three";

/* eslint-disable @typescript-eslint/no-explicit-any -- 3d-force-graph node/link objects are untyped bags */
export type CanvasPick = { kind: "memory" | "entity"; id: string } | null;
export interface GraphData { nodes: any[]; links: any[] }

const esc = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function GraphCanvas({
  data,
  pickedId,
  onPick,
}: {
  data: GraphData;
  pickedId: string | null;
  onPick: (pick: CanvasPick) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const graphRef = useRef<ForceGraph3DInstance | null>(null);
  // The graph is built once; props reach it through refs so a filter change never rebuilds the scene.
  const dataRef = useRef(data);
  const pickedRef = useRef(pickedId);
  const onPickRef = useRef(onPick);
  const fitted = useRef(false);
  const setDataRef = useRef<((d: GraphData) => void) | null>(null);
  useEffect(() => {
    dataRef.current = data;
    pickedRef.current = pickedId;
    onPickRef.current = onPick;
  });

  useEffect(() => {
    let cancelled = false;
    let dispose = () => {};
    (async () => {
      const [{ default: ForceGraph3D }, THREE, { UnrealBloomPass }, { CSS2DObject, CSS2DRenderer }] = await Promise.all([
        import("3d-force-graph"),
        import("three"),
        import("three/examples/jsm/postprocessing/UnrealBloomPass.js"),
        import("three/examples/jsm/renderers/CSS2DRenderer.js"),
      ]);
      // Unmounting mid-chunk would otherwise leave a live canvas and rAF loop.
      if (cancelled || !host.current) return;
      const el = host.current;

      const sphere = new THREE.SphereGeometry(1, 10, 10);
      const materials = new Map<string, ThreeNS.MeshBasicMaterial>();
      const material = (color: string) => {
        let m = materials.get(color);
        if (!m) materials.set(color, (m = new THREE.MeshBasicMaterial({ color })));
        return m;
      };
      const textures = new Map<string, ThreeNS.CanvasTexture>();
      const cached = (key: string, draw: () => HTMLCanvasElement) => {
        let t = textures.get(key);
        if (!t) textures.set(key, (t = new THREE.CanvasTexture(draw())));
        return t;
      };
      const haloTexture = (color: string) =>
        cached(`halo:${color}`, () => {
          const c = document.createElement("canvas");
          c.width = c.height = 128;
          const g = c.getContext("2d")!;
          const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
          grad.addColorStop(0, `${color}ff`);
          grad.addColorStop(0.25, `${color}66`);
          grad.addColorStop(1, `${color}00`);
          g.fillStyle = grad;
          g.fillRect(0, 0, 128, 128);
          return c;
        });
      const sprite = (map: ThreeNS.Texture, additive: boolean) =>
        new THREE.Sprite(
          new THREE.SpriteMaterial({
            map,
            transparent: true,
            depthWrite: false,
            blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
          }),
        );

      const nodeObject = (node: any) => {
        const picked = node.id === `mem:${pickedRef.current}` || node.id === `ent:${pickedRef.current}`;
        const group = new THREE.Group();
        if (node.kind === "entity") {
          const core = new THREE.Mesh(sphere, material(node.color));
          core.scale.setScalar(picked ? 6 : 4);
          group.add(core);
          const halo = sprite(haloTexture(node.color), true);
          halo.scale.setScalar(picked ? 60 : 38);
          group.add(halo);
          // HTML label: stays crisp and constant-size, and sits outside the bloom pass.
          const tag = document.createElement("div");
          tag.className = "kosha-hub";
          tag.textContent = node.label;
          tag.style.setProperty("--hub", node.color);
          const label = new CSS2DObject(tag);
          label.position.set(0, 12, 0);
          group.add(label);
          // CSS2DRenderer only cleans up the object that is removed, not its children, so drop the tag with the group.
          group.addEventListener("removed", () => tag.remove());
        } else {
          const core = new THREE.Mesh(sphere, material(picked ? "#ffffff" : node.color));
          core.scale.setScalar(picked ? 5.2 : node.memory?.status === "superseded" ? 1.4 : 2.4);
          group.add(core);
          if (picked) {
            const halo = sprite(haloTexture("#ffffff"), true);
            halo.scale.setScalar(16);
            group.add(halo);
          }
        }
        return group;
      };

      // Every link owns a material that a rAF loop pulses: mostly dark, with sparse bright flashes as if memories fire and rest.
      const lit = new Set<ThreeNS.MeshBasicMaterial>();
      const nodeColor = new Map<string, string>();
      const twinkleMaterial = (link: any) => {
        const end = (e: any) => (typeof e === "object" ? e.color : nodeColor.get(e));
        const supersede = link.kind === "supersede";
        const base = new THREE.Color(supersede ? "#ffc46b" : end(link.target) ?? "#7f9cff");
        const mat = new THREE.MeshBasicMaterial({ color: base, transparent: true, opacity: 0, depthWrite: false });
        mat.userData = {
          dim: base.clone().multiplyScalar(0.55),
          hot: base.clone().lerp(new THREE.Color("#ffffff"), 0.3),
          phase: Math.random() * Math.PI * 2,
          speed: supersede ? 0.9 : 0.35 + Math.random() * 0.8,
          sharp: supersede ? 2 : 10,
          floor: supersede ? 0.35 : 0.035,
          peak: supersede ? 0.95 : 0.9,
        };
        lit.add(mat);
        return mat;
      };
      const setData = (next: GraphData) => {
        lit.forEach((m) => m.dispose());
        lit.clear();
        nodeColor.clear();
        next.nodes.forEach((n) => nodeColor.set(n.id, n.color));
        graphRef.current?.graphData(next as any);
      };
      setDataRef.current = setData;

      // zoomToFit sizes the camera to the bbox's largest axis, which leaves wide empty margins; fit the projected extents instead.
      const fitView = (ms: number) => {
        const g = graphRef.current;
        const nodes: any[] = g?.graphData().nodes ?? [];
        if (!g || !nodes.length) return;
        const cam = g.camera() as ThreeNS.PerspectiveCamera;
        const bb = g.getGraphBbox() as any;
        const center = new THREE.Vector3(...(["x", "y", "z"] as const).map((a) => (bb[a][0] + bb[a][1]) / 2) as [number, number, number]);
        const dir = cam.position.clone().sub((g.controls() as any).target).normalize();
        const right = new THREE.Vector3().crossVectors(cam.up, dir).normalize();
        const up = new THREE.Vector3().crossVectors(dir, right);
        const tanV = Math.tan((cam.fov * Math.PI) / 360);
        const tanH = tanV * cam.aspect;
        let dist = 0;
        const v = new THREE.Vector3();
        for (const n of nodes) {
          v.set(n.x, n.y, n.z).sub(center);
          const z = v.dot(dir);
          dist = Math.max(dist, (Math.abs(v.dot(up)) + 6) / tanV + z, (Math.abs(v.dot(right)) + 6) / tanH + z);
        }
        g.cameraPosition(center.clone().addScaledVector(dir, dist * 1.08), center as any, ms);
      };

      const graph = new ForceGraph3D(el, { controlType: "orbit", extraRenderers: [new CSS2DRenderer() as any] })
        .backgroundColor("#000000")
        .width(el.clientWidth)
        .height(el.clientHeight)
        .showNavInfo(false)
        .nodeThreeObject(nodeObject)
        .nodeLabel((node: any) =>
          node.kind === "entity"
            ? `<div class="kosha-tip"><b>${esc(node.label)}</b><br/>${esc(node.entity.kind)}</div>`
            : `<div class="kosha-tip"><b style="color:${node.color}">${esc(node.memory.category)}</b>${node.memory.status === "superseded" ? " · superseded" : ""}<br/>${esc(node.label)}${node.memory.content.length > 80 ? "…" : ""}</div>`,
        )
        .linkMaterial((link: any) => twinkleMaterial(link))
        .linkWidth((link: any) => (link.kind === "supersede" ? 0.8 : 0.35))
        .linkDirectionalParticles((link: any) => (link.kind === "supersede" ? 3 : 0))
        .linkDirectionalParticleWidth(1.6)
        .linkDirectionalParticleColor(() => "#ffc46b")
        .d3VelocityDecay(0.3)
        .warmupTicks(30)
        .cooldownTicks(220)
        .onNodeClick((node: any) => {
          const reach = Math.hypot(node.x, node.y, node.z) || 1;
          const ratio = 1 + (node.kind === "entity" ? 260 : 190) / reach;
          graph.cameraPosition({ x: node.x * ratio, y: node.y * ratio, z: node.z * ratio }, node, 900);
          onPickRef.current({ kind: node.kind, id: node.kind === "entity" ? node.entity.id : node.memory.id });
        })
        .onBackgroundClick(() => onPickRef.current(null))
        .onEngineStop(() => {
          if (fitted.current) return;
          fitted.current = true;
          fitView(900);
        });
      // Default link strength is 1/degree, far too weak for hubs with hundreds of spokes; set it so each entity holds a visible shell.
      (graph.d3Force("link") as any)?.strength((link: any) => (link.kind === "supersede" ? 0.3 : 0.35)).distance((link: any) => (link.kind === "supersede" ? 20 : 60));
      (graph.d3Force("charge") as any)?.strength((node: any) => (node.kind === "entity" ? -160 : -6));

      const bloom = new UnrealBloomPass(new THREE.Vector2(el.clientWidth, el.clientHeight), 1.1, 0.35, 0.35);
      graph.postProcessingComposer().addPass(bloom);

      // Slow drift until the user touches it; resumes after a pause, and never while something is selected.
      const controls = graph.controls() as any;
      let resume: ReturnType<typeof setTimeout> | undefined;
      controls.autoRotate = true;
      controls.autoRotateSpeed = 0.45;
      controls.addEventListener("start", () => {
        controls.autoRotate = false;
        clearTimeout(resume);
      });
      controls.addEventListener("end", () => {
        clearTimeout(resume);
        resume = setTimeout(() => (controls.autoRotate = pickedRef.current === null), 5000);
      });

      const fit = new ResizeObserver(() => graph.width(el.clientWidth).height(el.clientHeight));
      fit.observe(el);
      graphRef.current = graph;
      (window as any).__g = graph; (window as any).__fit = fitView; // TMP-HOOK
      setData(dataRef.current);
      let frame = 0;
      const pulse = (now: number) => {
        const t = now / 1000;
        lit.forEach((m) => {
          const u = m.userData;
          const s = Math.sin(t * u.speed + u.phase);
          const k = s > 0 ? s ** u.sharp : 0;
          m.opacity = u.floor + (u.peak - u.floor) * k;
          m.color.lerpColors(u.dim, u.hot, k);
        });
        frame = requestAnimationFrame(pulse);
      };
      frame = requestAnimationFrame(pulse);
      dispose = () => {
        clearTimeout(resume);
        cancelAnimationFrame(frame);
        fit.disconnect();
        graphRef.current = null;
        textures.forEach((t) => t.dispose());
        graph._destructor();
      };
      if (cancelled) dispose();
    })();
    return () => {
      cancelled = true;
      dispose();
    };
  }, []);

  useEffect(() => {
    fitted.current = false;
    setDataRef.current?.(data);
  }, [data]);

  // Re-setting the same accessor is 3d-force-graph's documented way to rebuild node objects (selection highlight).
  useEffect(() => {
    const graph = graphRef.current;
    if (!graph) return;
    graph.nodeThreeObject(graph.nodeThreeObject());
    (graph.controls() as any).autoRotate = pickedId === null;
  }, [pickedId]);

  return <div ref={host} className="absolute inset-0" />;
}
