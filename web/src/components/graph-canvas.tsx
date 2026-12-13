"use client";

import { useEffect, useRef, useState } from "react";
import { buildGraphData, type GraphFilters } from "@/lib/graph";

export function GraphCanvas() {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters] = useState<GraphFilters>({ entity: "", categories: ["fact", "lesson", "howto"], activeOnly: true });

  useEffect(() => {
    let cancelled = false;
    let dispose = () => {};
    (async () => {
      try {
        const response = await fetch("/api/graph");
        if (!response.ok) throw new Error(`graph request failed: ${response.status}`);
        const data = await response.json();
        // Nine thousand memories read as a hairball; the newest slice still shows the shape.
        if (Array.isArray(data.memories)) {
          data.memories = [...data.memories]
            .sort((a: { created_at?: string }, b: { created_at?: string }) => String(b.created_at).localeCompare(String(a.created_at)))
            .slice(0, 900);
        }
        const { default: ForceGraph3D } = await import("3d-force-graph");
        // Unmounting mid-fetch or mid-chunk would otherwise leave a live canvas and rAF loop.
        if (cancelled || !host.current) return;
        const el = host.current;
        const graph = new ForceGraph3D(el)
          .backgroundColor("rgba(0,0,0,0)")
          .width(el.clientWidth)
          .height(el.clientHeight)
          .graphData(buildGraphData(data, filters))
          .nodeLabel((node) => String((node as { label?: string }).label ?? ""))
          .nodeVal((node) => Number((node as { val?: number }).val ?? 1))
          .nodeRelSize(3.4)
          .nodeResolution(6)
          .d3VelocityDecay(0.28)
          .cooldownTicks(180)
          .nodeOpacity(0.92)
          .linkColor(() => "rgba(255,255,255,0.16)")
          .linkWidth(0.35);
        // 3d-force-graph defaults to window size, not its container.
        // A ball in the middle reads as a smudge; frame it once the layout settles.
        graph.onEngineStop(() => graph.zoomToFit(700, 30));
        const fit = new ResizeObserver(() => graph.width(el.clientWidth).height(el.clientHeight));
        fit.observe(el);
        dispose = () => {
          fit.disconnect();
          graph._destructor();
        };
        if (cancelled) dispose();
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
    return () => {
      cancelled = true;
      dispose();
    };
  }, [filters]);

  if (error) return <p className="p-4 text-sm text-destructive">{error}</p>;
  return <div ref={host} className="h-full w-full" />;
}
