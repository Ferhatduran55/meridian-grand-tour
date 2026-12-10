"use client";

import React, { useEffect, useRef } from "react";
import type { TrafficLaneSpline, VehicleTelemetry } from "@/contracts";

export interface MinimapCanvasProps {
  telemetry: VehicleTelemetry | null;
  getRoadLanes: () => TrafficLaneSpline[];
  width?: number;
  height?: number;
  rangeMeters?: number;
  className?: string;
}

/**
 * High-contrast live vector minimap.
 * Renders ONLY a clean dark landmass background (#141918) and live road vectors
 * (#e6dfd3 highways, #8b9590 local streets) sourced from WorldMapEngine's
 * loaded TrafficLaneSpline geometries, centered & rotated with the player vehicle.
 */
export function MinimapCanvas({
  telemetry,
  getRoadLanes,
  width = 240,
  height = 170,
  rangeMeters = 320,
  className = "",
}: MinimapCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
      canvas.width = width * dpr;
      canvas.height = height * dpr;
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    // 1. Clean dark landmass background
    ctx.fillStyle = "#141918";
    ctx.fillRect(0, 0, width, height);

    const cx = width * 0.5;
    const cy = height * 0.56;
    const scale = Math.min(width, height) / (rangeMeters * 1.6);

    const px = telemetry?.position?.x ?? 0;
    const pz = telemetry?.position?.z ?? 0;
    const yaw = telemetry?.headingRad ?? 0;
    // Rotate world into vehicle-heading space (-Z forward -> up on canvas)
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);

    // 2. Live OpenFreeMap / Overpass road vectors
    const lanes = getRoadLanes();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    for (const lane of lanes) {
      if (lane.points.length < 2) continue;
      const isHighway = lane.speedLimitKmh >= 60;
      ctx.strokeStyle = isHighway ? "#e6dfd3" : "#8b9590";
      ctx.lineWidth = isHighway ? 2.8 : 1.5;

      ctx.beginPath();
      let started = false;
      for (let i = 0; i < lane.points.length; i++) {
        const pt = lane.points[i];
        const dx = pt.x - px;
        const dz = pt.z - pz;
        // Vehicle local right = dx * cos - dz * sin; forward (-Z) = -(dx * sin + dz * cos)
        const lx = dx * cos - dz * sin;
        const lz = dx * sin + dz * cos;
        const sx = cx + lx * scale;
        const sy = cy + lz * scale;
        if (!started) {
          ctx.moveTo(sx, sy);
          started = true;
        } else {
          ctx.lineTo(sx, sy);
        }
      }
      ctx.stroke();
    }

    // 3. Subtle range ring
    ctx.strokeStyle = "rgba(230, 223, 211, 0.12)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, Math.min(width, height) * 0.42, 0, Math.PI * 2);
    ctx.stroke();

    // 4. Center player vehicle arrow
    ctx.fillStyle = "#FFB25C";
    ctx.beginPath();
    ctx.moveTo(cx, cy - 8);
    ctx.lineTo(cx + 5.5, cy + 6);
    ctx.lineTo(cx, cy + 3);
    ctx.lineTo(cx - 5.5, cy + 6);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }, [telemetry, getRoadLanes, width, height, rangeMeters]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width: `${width}px`, height: `${height}px` }}
      className={`block rounded-xl border border-zinc-800 ${className}`}
    />
  );
}
