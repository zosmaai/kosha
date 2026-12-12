"use client";

import { useEffect, useRef, useState } from "react";
import { buildGraphData, type GraphFilters } from "@/lib/graph";

export function GraphCanvas() {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters] = useState<GraphFilters>({ entity: "", categories: ["fact", "lesson", "howto"], activeOnly: true });

  useEffect(() => {
    let dispose = () => {};
    (async () => {
      try {
        const response = await fetch("/api/graph");
        if (!response.ok) throw new Error(`graph request failed: ${response.status}`);
        const data = await response.json();
        const { default: ForceGraph3D } = await import("3d-force-graph");
        const graph = new ForceGraph3D(host.current!)
          .graphData(buildGraphData(data, filters))
          .nodeLabel((node) => String((node as { label?: string }).label ?? ""))
          .nodeVal((node) => Number((node as { val?: number }).val ?? 1));
        dispose = () => graph._destructor();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
    return () => dispose();
  }, [filters]);

  if (error) return <p className="text-sm text-red-500">{error}</p>;
  return <div ref={host} className="h-[70dvh] w-full" />;
}