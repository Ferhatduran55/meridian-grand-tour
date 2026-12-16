<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# AGENTS.md — MERIDIAN // GRAND TOUR

## Project Overview
**MERIDIAN // GRAND TOUR** is a browser-playable global 3D driving and social companion simulation built on **Next.js 16 (App Router) + React 19 + TypeScript + Three.js + Rapier3D (`@dimforge/rapier3d-compat`) + CSS3DRenderer**.

The codebase follows a **strictly decoupled, contract-driven "Host + Pluggable Cartridges" architecture**:
- **Master Contracts:** `src/contracts.ts` defines the frozen interfaces for all 6 cartridges.
- **Event Bridge:** `src/core/EventBus.ts` is the strongly-typed pub/sub bus (`telemetry:update`, `world:chunkReady`, `world:chunkUnloaded`, `world:originShifted`, `vehicle:horn`, `phone:toggle`, `carsync:update`, `settings:changed`, `room:update`, `avatar:ikUpdate`). Cartridges must never tightly import each other's internals.

---

## Coordinate, Physics & Render Standards
- **Coordinate System:** Right-handed, Y-Up, `1 unit = 1 meter`, forward = `-Z`.
- **Wheel Euler Order:** Always use `rotation.order = "YXZ"` on steered/rolling wheels so `rotation.y` (steering) and `rotation.x` (roll) never cross-talk.
- **Renderer:** `THREE.ACESFilmicToneMapping` (`toneMappingExposure = 1.0`), `THREE.SRGBColorSpace`, `THREE.PCFSoftShadowMap`, localized sun shadow frustum (`±55m` snapped to player XZ).
- **Physics:** Fixed-timestep (`FIXED_DT = 1 / 60`) 4-wheel Rapier3D raycast suspension + bicycle/lateral-grip solver in `src/core/SimulationHost.ts`.
- **Floating Origin:** `1,000m` ENU origin re-centering (`src/core/FloatingOrigin.ts` & `src/cartridges/world/WorldMapEngine.ts`).

---

## Directory Structure
```text
src/
├── app/
│   ├── page.tsx & v2/page.tsx       # Unified Next.js routes mounting src/App.tsx
│   └── api/                         # Next.js API routes (Drizzle/PostgreSQL + fallback)
├── contracts.ts                     # Immutable master cartridge interfaces
├── core/
│   ├── EventBus.ts                  # Typed pub/sub bridge
│   ├── SimulationHost.ts            # Unified WebGL + CSS3DRenderer + Rapier3D host
│   ├── FloatingOrigin.ts            # 1,000m ENU origin re-centering manager
│   ├── ModelAssetLoader.ts          # Cached GLTFLoader & material-cloning utility
│   └── SettingsStore.ts             # Reactive Graphics & Audio Mixer store
├── cartridges/
│   ├── vehicle/VehicleAssetFactory.ts   # Player GLB loader (/models/vehicles/*.glb) + procedural fallback
│   ├── traffic/NpcVehicleFactory.ts     # NPC GLB loader + 3D slope-aligned TrafficSpawner
│   ├── world/                           # Two-tier WorldMapEngine (streamed Tier-1 + 24km MacroHorizonShell)
│   │                                    #   └ SurfaceLayerEngine.ts: cut/fill road grading, ditches, banking, potholes
│   │                                    #   └ chunk LOD rings (64/40/24) + edge skirts + distance instance LOD
│   ├── avatar/AvatarAndIKCartridge.ts   # Modular 3D driver avatar + cabin IK
│   ├── phone/                           # DiegeticPhone3D (CSS3D) & PhoneOS (6 apps + MinimapCanvas)
│   ├── audio/VehicleAudioEngine.ts      # Self-contained Web Audio API engine
│   └── network/MultiplayerClient.ts     # RideLink & CarSync WebSocket/solo client
├── components/
│   ├── Studio.tsx                   # 01 Driver, 02 Vehicle, 03 World (OSM Nominatim + presets)
│   ├── Hud.tsx                      # Telemetry cluster, compass/minimap card & Settings (O) drawer
│   └── MinimapCanvas.tsx            # Live road-vector HTML5 canvas minimap
├── db/ & lib/                       # Drizzle schema, DB health check & lobby-memory.ts fallback
└── _archive_v1/                     # Superseded v1 monolithic files (excluded in tsconfig.json)
```

---

## Database & Offline Mode
- **PostgreSQL + Drizzle ORM:** Configured via `DATABASE_URL` in `.env.local` (see `drizzle.config.ts`).
- **Automatic In-Memory Fallback:** `src/db/index.ts` (`isDatabaseAvailable()`) and `src/lib/lobby-memory.ts` automatically serve seeded rooms/players when PostgreSQL is offline (`ECONNREFUSED`).
- Push schema when PostgreSQL is running: `npx drizzle-kit push`.

---

## Verification Commands
- **Type Check:** `npx tsc --noEmit` (must exit `0` with zero `// TODO` placeholders).
- **Development Server:** `npm run dev` (test at `http://localhost:3000/`).
- **Production Build:** `npm run build`.
