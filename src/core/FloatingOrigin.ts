import * as THREE from "three";
import type { FloatingOriginDelta, GeoCoordinate } from "@/contracts";
import { EventBus } from "@/core/EventBus";

const EARTH_RADIUS_M = 6378137;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * 1,000m ENU Floating Origin re-centering manager.
 *
 * Coordinate Standard: Right-handed, Y-Up, 1 unit = 1 meter, forward = -Z.
 * In local ENU: +X = East, +Y = Up, -Z = North (+Z = South).
 */
export class FloatingOriginManager {
  private originCoord: GeoCoordinate;
  private totalOffset = new THREE.Vector3(0, 0, 0);
  readonly thresholdMeters: number;

  constructor(initialCoord: GeoCoordinate, thresholdMeters = 1000) {
    this.originCoord = { ...initialCoord };
    this.thresholdMeters = thresholdMeters;
  }

  getOrigin(): GeoCoordinate {
    return { ...this.originCoord };
  }

  getTotalOffset(): THREE.Vector3 {
    return this.totalOffset.clone();
  }

  reset(newCoord: GeoCoordinate): void {
    this.originCoord = { ...newCoord };
    this.totalOffset.set(0, 0, 0);
  }

  /**
   * Convert a local ENU position (meters) to WGS84 GeoCoordinate.
   * +X = East, -Z = North, +Y = Up.
   */
  localToGeo(localPos: THREE.Vector3): GeoCoordinate {
    const lat0Rad = this.originCoord.lat * DEG_TO_RAD;
    const dNorth = -localPos.z;
    const dEast = localPos.x;

    const dLat = (dNorth / EARTH_RADIUS_M) * RAD_TO_DEG;
    const cosLat = Math.max(0.01, Math.cos(lat0Rad));
    const dLon = (dEast / (EARTH_RADIUS_M * cosLat)) * RAD_TO_DEG;

    return {
      lat: this.originCoord.lat + dLat,
      lon: this.originCoord.lon + dLon,
      altitudeM: (this.originCoord.altitudeM ?? 0) + localPos.y,
    };
  }

  /**
   * Convert a WGS84 GeoCoordinate to local ENU position relative to current origin.
   */
  geoToLocal(coord: GeoCoordinate): THREE.Vector3 {
    const lat0Rad = this.originCoord.lat * DEG_TO_RAD;
    const dLat = (coord.lat - this.originCoord.lat) * DEG_TO_RAD;
    const dLon = (coord.lon - this.originCoord.lon) * DEG_TO_RAD;

    const east = dLon * EARTH_RADIUS_M * Math.cos(lat0Rad);
    const north = dLat * EARTH_RADIUS_M;
    const up = (coord.altitudeM ?? 0) - (this.originCoord.altitudeM ?? 0);

    return new THREE.Vector3(east, up, -north);
  }

  /**
   * Checks whether `playerLocalPos` exceeds `thresholdMeters` from (0,0,0).
   * If so, shifts the origin, emits `world:originShifted`, and returns the delta.
   */
  checkAndShift(playerLocalPos: THREE.Vector3): FloatingOriginDelta | null {
    const distSq = playerLocalPos.x * playerLocalPos.x + playerLocalPos.z * playerLocalPos.z;
    if (distSq <= this.thresholdMeters * this.thresholdMeters) {
      return null;
    }

    const deltaX = playerLocalPos.x;
    const deltaY = 0; // Keep vertical datum consistent with DEM/sea level
    const deltaZ = playerLocalPos.z;

    this.originCoord = this.localToGeo(new THREE.Vector3(deltaX, 0, deltaZ));
    this.totalOffset.x += deltaX;
    this.totalOffset.y += deltaY;
    this.totalOffset.z += deltaZ;

    const delta: FloatingOriginDelta = {
      deltaX,
      deltaY,
      deltaZ,
      totalOffsetX: this.totalOffset.x,
      totalOffsetY: this.totalOffset.y,
      totalOffsetZ: this.totalOffset.z,
      originCoord: { ...this.originCoord },
    };

    EventBus.emit("world:originShifted", delta);
    return delta;
  }
}
