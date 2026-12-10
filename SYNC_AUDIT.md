# REPOSITORY AUDIT & GAP ANALYSIS (`SYNC_AUDIT.md`)

**Date:** 2026-12-03  
**Target Architecture:** Contract-Driven "Host + Pluggable Cartridges" (React + TypeScript + Three.js + Rapier3D + CSS3DRenderer)

---

## 1. Current Stack & Entry Points

- **Framework & Runtime:** Next.js `16.4.6` (App Router), React `19.2.6`, TypeScript `5.9.3` (`strict: true`).
- **Entry Point:**
  - Server Entry: `src/app/page.tsx` (`HomePage`) fetches initial lobby state via `src/lib/lobby.ts` and renders `src/components/SimApp.tsx`.
  - Client Entry: `src/components/SimApp.tsx` mounts the Three.js container (`canvasRef`), instantiates `SimulationEngine` (`src/lib/sim/engine.ts`), and renders 2D HUD (`Hud.tsx`), 2D Phone overlay (`Phone.tsx`), Studio (`Studio.tsx`), and TouchControls (`TouchControls.tsx`).
- **3D Rendering & Physics:**
  - `src/lib/sim/engine.ts` (`SimulationEngine`): Monolithic 2,020-line loop managing `THREE.WebGLRenderer` (`ACESFilmicToneMapping` exposure `1.06`, `PCFShadowMap`, `SRGBColorSpace`), lighting, weather, terrain chunks, vehicle model, roadside travellers, fuel stations, and audio.
  - `src/lib/sim/physics.ts` (`VehiclePhysics`): Custom 4-raycast suspension & bicycle-model solver (no Rapier3D rigidbody/trimesh physics yet).
  - `src/lib/sim/vehicleFactory.ts` (`createVehicle`): 1,205-line procedural PBR vehicle & cockpit generator supporting `hatch`, `gt`, and `suv` silhouettes, gauge cluster canvas texture, and basic `AvatarRig`.
  - `src/lib/sim/ChunkStreamer.ts` & `src/lib/sim/WorldDataLayer.ts`: Terrain chunk streaming with WebWorker (`chunk.worker.ts`, `world-data.worker.ts`) and IndexedDB caching.
- **Networking & Persistence:**
  - `src/lib/net/NetworkClient.ts` & `src/lib/net/EntityInterp.ts`: Duplex POST stream / SSE fallback for multiplayer ticks.
  - `src/app/api/*` & `src/db/*`: Next.js API routes backed by Drizzle ORM + PostgreSQL (`pg`).

---

## 2. Keep vs. Migrate Matrix

| Existing Path | Classification | Target / Action | Notes |
| :--- | :--- | :--- | :--- |
| `src/app/page.tsx`, `src/app/layout.tsx`, `src/app/globals.css` | `[KEEP]` | Keep as Next.js App Router entry | Preserves SSR lobby bootstrap and styling. |
| `src/app/api/*`, `src/db/*`, `src/lib/lobby.ts`, `src/lib/client.ts` | `[KEEP]` | Keep as backend & API layer | Existing Postgres/API routes remain functional. |
| `src/lib/types.ts`, `src/lib/sim/geo.ts`, `src/lib/sim/noise.ts` | `[KEEP]` | Keep as shared domain utilities | Reused by adapters and cartridges. |
| `src/lib/sim/vehicleFactory.ts` | `[REFACTOR TO ADAPTER]` | `src/cartridges/vehicle/VehicleAssetFactory.ts` | Wrap `createVehicle()` to implement `BuiltVehicleAsset` (`sedan`\|`suv`\|`sports`\|`offroad`) + `GLTFExporter` helper without losing existing PBR geometry. |
| `src/lib/sim/audio.ts` | `[REFACTOR TO ADAPTER]` | `src/cartridges/audio/VehicleAudioEngine.ts` | Adapt `VehicleAudioEngine` to subscribe to `EventBus` (`telemetry:update`, `vehicle:horn`, `settings:changed`) and implement `IVehicleAudioEngine`. |
| `src/lib/sim/ChunkStreamer.ts`, `WorldDataLayer.ts`, `world.ts`, `scenery.ts` | `[REFACTOR TO ADAPTER]` | `src/cartridges/world/WorldMapEngine.ts` | Expose `IWorldMapEngine` contract (`teleportTo`, `setStreamingRadius`, `world:chunkReady` with `colliderVertices`/`colliderIndices` & `trafficLanes`). |
| `src/lib/net/NetworkClient.ts`, `EntityInterp.ts` | `[REFACTOR TO ADAPTER]` | `src/cartridges/network/MultiplayerClient.ts` | Wrap into contract-driven Room/CarSync client emitting `carsync:update` & `room:update`. |
| `src/components/Phone.tsx` | `[REFACTOR TO ADAPTER]` | `src/cartridges/phone/PhoneOS.tsx` & `DiegeticPhone3D.ts` | Preserve 6-app Phone OS UI while enabling CSS3DRenderer mounting on 3D phone mesh & infotainment anchor. |
| `src/lib/sim/engine.ts` | `[REFACTOR TO ADAPTER]` | `src/core/SimulationHost.ts` | Decouple into `SimulationHost` (WebGLRenderer + CSS3DRenderer + Rapier3D world + EventBus). Legacy `engine.ts` remains intact for backward compatibility until `SimApp.tsx` switches over or runs host mode. |
| `src/lib/sim/physics.ts` | `[REFACTOR TO ADAPTER]` | `src/core/SimulationHost.ts` | Integrate `@dimforge/rapier3d-compat` `ColliderDesc.trimesh` for world chunks alongside vehicle dynamics. |
| `src/components/SimApp.tsx` | `[REFACTOR TO ADAPTER]` | `src/App.tsx` + `src/components/SimApp.tsx` | Create clean `src/App.tsx` host mounting `SimulationHost` & cartridges; keep `SimApp.tsx` wired cleanly. |
| `src/lib/sim/RoadsideTravellers3D.ts` | `[DEPRECATE/ARCHIVE]` | Superseded by `src/cartridges/avatar/AvatarAndIKCartridge.ts` & `NpcVehicleFactory.ts` | Keep untouched or archive when fully replaced; no breaking deletion. |

---

## 3. Dependency Check

- `three` (`^0.187.0`): Installed & configured.
- `@types/three` (`^0.187.0`): Installed & configured.
- `@dimforge/rapier3d-compat`: **Installed during Phase 1** (`npm install @dimforge/rapier3d-compat`).
- `lucide-react`: **Installed during Phase 1** (`npm install lucide-react`).
- `next` (`16.4.6`), `react` (`19.2.6`), `typescript` (`5.9.3`): Installed & passing `npx tsc --noEmit`.

---

## 4. Coordinate & Render Standard Alignment

All new `src/core/*` and `src/cartridges/*` modules enforce:
- **Coordinate System:** Right-handed, Y-Up, `1 unit = 1 meter`, forward = `-Z`.
- **WebGLRenderer:** `THREE.ACESFilmicToneMapping` (`toneMappingExposure = 1.0`), `THREE.SRGBColorSpace`, `THREE.PCFSoftShadowMap`.
- **Floating Origin:** `1,000m` ENU origin re-centering via `src/core/FloatingOrigin.ts` and `src/cartridges/world/WorldMapEngine.ts` emitting `world:originShifted`.

---

## 5. Database & Offline Fallback (`PostgreSQL` + `Drizzle ORM`)

- **Connection:** Configured via `DATABASE_URL` in `.env.local` (defaulting to `postgresql://postgres:postgres@127.0.0.1:5432/app_db` in `drizzle.config.ts`).
- **Automatic In-Memory Fallback:** `src/db/index.ts` exposes `isDatabaseAvailable()` (cached 5s health check with `1500ms` connection timeout) and `src/lib/lobby.ts` delegates to `src/lib/lobby-memory.ts` whenever PostgreSQL is unreachable (`ECONNREFUSED`), ensuring `/` and `/v2` boot cleanly with seeded rooms and NPCs without crashing.
- **Enabling PostgreSQL Anytime:**
  1. Start PostgreSQL locally on port `5432` (or set `DATABASE_URL` in `.env.local`).
  2. Push the Drizzle schema:
     ```bash
     npx drizzle-kit push
     ```
  3. (Optional) Generate/apply SQL migrations:
     ```bash
     npx drizzle-kit generate
     npx drizzle-kit migrate
     ```
  Once PostgreSQL is running and migrated, `src/lib/lobby.ts` automatically resumes using Drizzle/PostgreSQL on the next health-check window.
