import {
  cabinAudio,
  cabinPosition,
  distanceGain,
  panFor,
  phoneLevel,
  spatialSummary,
  voiceLevel,
  type CabinOccupant,
} from "@/lib/spatialaudio";
import { queryNumber, queryString } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Cabin audio inspector — positions, falloff and placement:
 *
 *   /api/spatialaudio?listener=0&incabin=1&speakers=0,1
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const num = (key: string, fallback: number) => queryNumber(url, key, fallback);
  const listenerSeat = num("listener", 0);
  const inCabin = url.searchParams.get("incabin") !== "0";
  const speakingSeats = queryString(url, "speakers", "1")
    .split(",")
    .filter(Boolean)
    .map(Number)
    .filter((value) => Number.isFinite(value) && value >= 0 && value <= 3);

  const occupants: CabinOccupant[] = [
    { seatIndex: 0, speaking: speakingSeats.includes(0), phone: false, volume: 0.8 },
    { seatIndex: 1, speaking: speakingSeats.includes(1), phone: false, volume: 0.8 },
    { seatIndex: 2, speaking: speakingSeats.includes(2), phone: false, volume: 0.8 },
    { seatIndex: 3, speaking: speakingSeats.includes(3), phone: true, volume: 0.6 },
  ];

  return Response.json(
    {
      ok: true,
      ...spatialSummary({ occupants, listenerSeat, cabinWidthM: 1.8, inCabin }),
      samples: {
        positions: [0, 1, 2, 3].map((seat) => ({ seat, ...cabinPosition(seat) })),
        gainClose: distanceGain(0),
        gainFar: distanceGain(2),
        gainVeryFar: distanceGain(20),
        panDriver: panFor(0, 0),
        panPassenger: panFor(1, 0),
        panRearFromRear: panFor(3, 2),
        voiceNear: voiceLevel(0.4, true, 0.8, true),
        voiceFar: voiceLevel(2, true, 0.8, true),
        voiceOutside: voiceLevel(0.4, true, 0.8, false),
        voiceQuiet: voiceLevel(0.4, true, 0, true),
        phoneNear: phoneLevel(0.4, true, true),
        phoneOutside: phoneLevel(0.4, true, false),
        phoneOff: phoneLevel(0.4, false, true),
        silentCabin: cabinAudio({ occupants: [], listenerSeat: 0, cabinWidthM: 1.8, inCabin: true }),
      },
      rules: {
        gainFallsWithDistance: distanceGain(0.4) > distanceGain(2),
        gainSaturatesAtReference: distanceGain(0) === 1,
        farIsQuietNotSilent: distanceGain(20) > 0,
        panMirrorsSides: panFor(1, 0) > 0 && panFor(0, 1) < 0,
        listenerSeatIsCentre: panFor(2, 2) === 0,
        phoneIsQuieterThanVoice: phoneLevel(0.4, true, true) < voiceLevel(0.4, true, 0.8, true),
        outsideIsQuieter: voiceLevel(0.4, true, 0.8, false) < voiceLevel(0.4, true, 0.8, true),
        quietMeansSilent: voiceLevel(0.4, true, 0, true) === 0,
        noPhoneNoSound: phoneLevel(0.4, false, true) === 0,
        emptyCabinIsSilent:
          cabinAudio({ occupants: [], listenerSeat: 0, cabinWidthM: 1.8, inCabin: true }).speakers === 0,
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
