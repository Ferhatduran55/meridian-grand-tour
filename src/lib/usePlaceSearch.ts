"use client";

import { useEffect, useMemo, useState } from "react";
import { PLACES, type Place } from "@/lib/types";

type SearchResult = {
  query: string;
  places: Place[];
  error: string | null;
};

function isPlace(value: unknown): value is Place {
  if (!value || typeof value !== "object") return false;
  const place = value as Record<string, unknown>;
  return (
    typeof place.name === "string" &&
    typeof place.region === "string" &&
    typeof place.road === "string" &&
    typeof place.latitude === "number" &&
    Number.isFinite(place.latitude) &&
    typeof place.longitude === "number" &&
    Number.isFinite(place.longitude) &&
    (place.elevation === undefined || (typeof place.elevation === "number" && Number.isFinite(place.elevation)))
  );
}

export function usePlaceSearch(query: string) {
  const normalized = query.trim();
  const [result, setResult] = useState<SearchResult | null>(null);
  const localPlaces = useMemo(() => {
    const term = normalized.toLowerCase();
    if (term.length < 2) return PLACES.slice(0, 6);
    return PLACES.filter((place) =>
      `${place.name} ${place.region} ${place.road}`.toLowerCase().includes(term),
    ).slice(0, 6);
  }, [normalized]);

  useEffect(() => {
    if (normalized.length < 2) return;

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/world-data/search?q=${encodeURIComponent(normalized)}`, {
          signal: controller.signal,
        });
        const payload: unknown = await response.json();
        if (!payload || typeof payload !== "object") throw new Error("Place search returned an invalid response");
        const body = payload as { places?: unknown; error?: unknown };
        if (!response.ok) {
          throw new Error(typeof body.error === "string" ? body.error : "Place search is unavailable");
        }
        if (!Array.isArray(body.places)) throw new Error("Place search returned an invalid response");
        setResult({
          query: normalized,
          places: body.places.filter(isPlace),
          error: null,
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        setResult({
          query: normalized,
          places: [],
          error: error instanceof Error ? error.message : "Place search failed",
        });
      }
    }, 450);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [normalized]);

  const currentResult = result?.query === normalized ? result : null;
  return {
    places: normalized.length < 2 ? localPlaces : currentResult?.places.length ? currentResult.places : localPlaces,
    isLoading: normalized.length >= 2 && currentResult === null,
    error: currentResult?.error ?? null,
  };
}
