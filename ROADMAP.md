# MERIDIAN // GRAND TOUR — status and roadmap

## Architecture actually in the repository

The specification describes a pnpm/Bun monorepo of `packages/shared` + `apps/server` (ws) +
`apps/client` (Svelte). This sandbox is a **Next.js 16 (App Router) + PostgreSQL/Drizzle**
platform, so the same architecture is realised inside one application rather than a workspace:

| Spec concept | Here |
| --- | --- |
| `packages/shared` (types, protocol, math) | `src/lib/*.ts` — pure, framework-free modules shared by client and server |
| `apps/client` (Svelte + Three.js + Rapier) | `src/components/*` (React) + `src/lib/sim/*` (Three.js engine, solver, audio) |
| `apps/server` (authoritative ws) | `src/app/api/*` route handlers + SSE (`/api/stream`) + Postgres |
| Network protocol | `src/lib/protocol.ts` (quantised 20-field deltas), `src/lib/transport.ts` (batching, budgets) |
| World-data workers | `src/lib/sim/chunk.worker.ts` (procedural chunks) and `src/lib/sim/world-data.worker.ts` (bounded OSM, DEM and satellite requests) |
| Rapier3D vehicle controller | `src/lib/sim/physics.ts` (fixed-step raycast suspension + friction circle) |
| CSS3DRenderer phone | React overlay phone shell with a diegetic 3D model in the cabin |

Every 3D asset is procedural; no external asset URLs are required for the app to run.

## Milestones — built

- **1** shared types, ENU projection, floating origin ✓
- **2** world + streaming: procedural road network, terrain, bridges, atmosphere, chunks (2B),
  biome draping (2C/2D), roads furniture (2F), LOD/budget polish (2G) ✓; live DEM/OSM integration
  from the master specification is still in progress (see next milestone)
- **3** vehicles + physics + cockpit + camera ✓; tyres (3G), wet handling (3H), perf guardrails (3I),
  impacts (3L), driving style (3M), **fuel & refuelling (3N)** ✓
- **4** avatars, cabin IK, diegetic phone, 6 OS apps ✓; emotes (4C), trip cards (4D), pickups (4L),
  roadbook (4F), replay ghosts (4J), annotations (4I), accessibility (4G), reactions feed (4K) ✓
- **5** audio engine ✓; soundscape (5B), drivetrain (5C), cabin interiors (5D), world audio (5E),
  ignition sequence (5F), cabin spatialisation (5G) ✓
- **6** server/sync ✓; spatial grid (6B), delta ticks + interpolation (6D), IK sync (6E),
  trip log (6F), profiles (6G), session hardening (6H), transport efficiency (6I),
  **authoritative tick socket (6J)** ✓

## Deliberate deviations

- The tick socket is a duplex streaming POST (`/api/socket`) rather than a `ws` listener: Next
  route handlers cannot accept a WebSocket upgrade and no socket library is installed. It is a
  genuine long-lived bidirectional channel — the client pushes frames while the server writes —
  with per-connection sequencing, interest filtering, single-player scope guards and heartbeats.
  SSE remains as the automatic fallback (`NetworkClient` degrades rather than failing).
- Postgres instead of an in-memory world server; same authoritative semantics, durable state.
- Procedural road/terrain remains the deterministic offline fallback; bounded live OSM, DEM and
  satellite imagery are now integrated when providers return usable data.
- React instead of Svelte for the UI layer.

## Next milestone — real-world DEM, OSM and imagery streaming (in progress)

- The provider layer adds bounded same-origin routes for OpenStreetMap road/building vectors,
  Terrarium DEM PNG tiles, and Esri satellite imagery. The OSM route retains dataset timestamp and
  attribution, validates response geometry, limits response size, deduplicates concurrent requests,
  and applies a short server cache. Raster routes validate XYZ coordinates, image type/signature,
  and response size while returning source attribution.
- A dedicated client worker now requests DEM tiles and OSM vectors for the selected region,
  validates responses, and persists successful payloads in a separate IndexedDB cache with
  provider-specific expiry. Location changes cancel stale loads; failures leave the procedural
  world available and are exposed in the streaming HUD. This is the ingestion foundation; scene
  generation and engine integration are described below.
- The engine now updates the chunk streamer each frame, applies each loaded geographic region to a
  replaceable scene layer, and refreshes the data origin as the vehicle travels. DEM samples drive
  terrain and physics heights; available satellite imagery textures the terrain; OSM roads and
  extruded buildings are rendered, roads feed spawn placement/road sampling, and building footprints
  participate in collision checks. The HUD reports provider counts, errors and attribution. Missing
  or undecodable imagery does not prevent DEM/OSM integration, while missing core geometry restores
  the procedural world. Shared OSM road nodes now receive junction fill geometry, bridge decks ramp
  into terrain and receive supports where clearance permits, and underground-tagged roads no longer
  place the drivable surface below the uncut terrain. Layer resources are disposed on replacement
  and engine teardown. The terrain is now generated on the same 520 m world-aligned chunk grid as
  the foliage streamer, stitched into one draw mesh to avoid seams, and extended beyond the provider
  bounds; DEM heights blend to procedural terrain over the outer 320 m. Procedural foliage is
  re-grounded to DEM heights and cleared from OSM road corridors, while procedural settlement meshes
  are hidden while the geographic scene is active; OSM building meshes are rendered when present.
- Still in progress: junction fill is visual only, not a navigable road graph. Tunnel excavation
  and portals, full bridge support/clearance validation, better static collision, and adapting
  traffic/passenger infrastructure to OSM roads remain outstanding. The provider smoke test, the
  surface-layering smoke test (`npx tsx scripts/surface-layer-smoke.mjs`), `tsc --noEmit` and the
  production build all pass, and the local page serves HTTP 200 from the in-memory fallback while
  PostgreSQL at `127.0.0.1:5432` is unavailable.
- The existing procedural world remains the offline fallback while integration proceeds. Two
  unrelated platform constraints are documented in `scripts/socket-smoke.mjs`:
  a streaming POST handler is invoked only after the first body chunk arrives (the client primes
  the channel with its handshake), and the response reader must be attached before the fetch
  promise is awaited.
- Driving UX slice: place search now queries Nominatim with bounded, cached requests; NavMap uses
  attributed OpenStreetMap raster tiles; selecting a result rebases the local spawn so its GPS
  coordinates match the selected point. Indicator buttons toggle off, steering visuals are
  bounded to plausible road-wheel angles, and cockpit camera placement stays below the roof with
  the driver's head out of the first-person view.
- Place search is explicitly submitted by the user (not autocomplete), and the upstream endpoint
  can be switched with `MERIDIAN_NOMINATIM_ENDPOINT`; this keeps the public Nominatim usage bounded
  and replaceable.
- Still not complete: map/search and the new regional 3D layer do not yet provide end-to-end
  geographic fidelity. Intersection-aware navigation, road-topology following, complete
  bridge/tunnel treatment, navigable junction fill, and accurate static collision remain required.

## Surface layering, street level and long-range atmosphere (built)

- **Surface layering engine** (`src/cartridges/world/SurfaceLayerEngine.ts`) grades the ground
  around every road like a real roadbed: cuttings are excavated at a bounded slope with a drainage
  ditch at the toe, embankments are raised until they meet the natural ground, graded shoulders tie
  the verge to the carriageway, and bridge/tunnel decks leave the ground underneath untouched.
  Neighbouring chunks build the same road-sample set inside a matching margin and pin the
  carriageway/shoulder vertices during smoothing, so the graded ground agrees exactly on chunk
  seams; edge skirts then hide any residual height difference against a coarser neighbour.
- **Surface layers** come back with every grade (gravel shoulder, cut soil, rock face that grows
  with excavation depth, re-grassed fill) and paint the terrain mesh, replacing the old flat blend
  that left cliffs at the road edge. The engine also supplies superelevation on curves, crown
  camber, and `surface`-tag-driven pothole relief on the drivable mesh — which is part of the
  collider, so the suspension feels exactly what the eye sees.
- **Street-level OSM processing**: `surface`, `sidewalk`, `sidewalk:width`, `shoulder` and
  `maxspeed` tags now drive the carriageway vertex tint (gravel/dirt/concrete/cobble instead of
  uniform tarmac), pavement strips with kerb risers, per-lane surface classes on
  `TrafficLaneSpline.surfaceType`, and building walls are grounded per vertex on the graded
  surface (clamped to ±3 m) so the settlement sits on the earthworks instead of floating.
- **LOD and optimisation**: every chunk bakes at a terrain LOD ring — 64/40/24 heightfield,
  4/8/16 m road sampling, scaled scatter budgets — chosen from the player's distance with 140 m
  hysteresis (`lodForDistance` in `src/lib/streaming.ts`); crossing a ring re-bakes the chunk in
  the background while the previous mesh stays resident, and each LOD has its own IndexedDB cache
  entry. Instance LOD (`instanceLodScale`) thins grass, trees, rocks and roadside furniture by
  distance on a 350 ms cadence instead of every frame.
- **Long-distance atmosphere**: scene fog is now linear aerial perspective whose far plane is
  derived from the preset density (clear air stays transparent past 10 km instead of the FogExp2
  wall that was already ~70 % opaque at the tier-1 edge), the macro horizon shell opts out of
  scene fog so its own aerial shader is the only haze it receives, the Tier-1 horizon-dissolve
  band tracks the streaming radius (and is gentler), and the shell's inner rim is anchored to the
  streaming radius and welded to the same resident DEM elevations the terrain was built from —
  removing both the gap ring and the poke-through where the two tiers meet.
