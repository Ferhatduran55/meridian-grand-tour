/**
 * Cabin audio — where each occupant's voice sits in the car with you.
 * Positions, distance falloff and stereo placement, pure and testable,
 * so the same cabin sounds the same on every machine.
 */

export type CabinOccupant = {
  seatIndex: number;
  speaking: boolean;
  phone: boolean;
  /** 0–1 how loudly they are speaking */
  volume: number;
};

export type CabinAudioInput = {
  occupants: CabinOccupant[];
  /** which seat the listener is in */
  listenerSeat: number;
  cabinWidthM: number;
  inCabin: boolean;
};

export type CabinLayer = {
  voicePan: number;
  voiceGain: number;
  phonePan: number;
  phoneGain: number;
  /** gain of the nearest speaker, for the readout */
  nearest: number;
  speakers: number;
};

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number) => clamp(v, 0, 1);

/** Seat centres in the cabin, in metres (x across, z along). */
export function cabinPosition(seatIndex: number): { x: number; z: number } {
  switch (seatIndex) {
    case 0:
      return { x: -0.36, z: 0 };
    case 1:
      return { x: 0.36, z: 0 };
    case 2:
      return { x: -0.36, z: -0.95 };
    default:
      return { x: 0.36, z: -0.95 };
  }
}

/** Inverse-distance falloff — loud up close, gentle at the back seats. */
export function distanceGain(distanceM: number, referenceM = 0.6, rolloff = 1.1): number {
  const d = Math.max(0, distanceM);
  return clamp01(referenceM / (referenceM + rolloff * d));
}

/** Stereo placement across the cabin relative to the listener. */
export function panFor(seatIndex: number, listenerSeat: number, cabinWidthM = 1.8): number {
  const source = cabinPosition(seatIndex);
  const listener = cabinPosition(listenerSeat);
  return clamp((source.x - listener.x) / Math.max(0.4, cabinWidthM * 0.62), -1, 1);
}

export function voiceLevel(distanceM: number, speaking: boolean, volume: number, inCabin: boolean): number {
  if (!speaking) return 0;
  return clamp01(clamp01(volume) * distanceGain(distanceM) * (inCabin ? 1 : 0.26));
}

/** A phone speaker is small — quieter and thinner than a voice. */
export function phoneLevel(distanceM: number, phone: boolean, inCabin: boolean): number {
  if (!phone) return 0;
  return clamp01(0.4 * distanceGain(distanceM) * (inCabin ? 1 : 0.12));
}

export function cabinAudio(input: CabinAudioInput): CabinLayer {
  const listener = cabinPosition(input.listenerSeat);
  let voiceGain = 0;
  let phoneGain = 0;
  let voiceWeighted = 0;
  let phoneWeighted = 0;
  let nearest = 0;
  let speakers = 0;

  for (const occupant of input.occupants) {
    const seat = cabinPosition(occupant.seatIndex);
    const distance = Math.hypot(seat.x - listener.x, seat.z - listener.z);
    const pan = panFor(occupant.seatIndex, input.listenerSeat, input.cabinWidthM);

    const voice = voiceLevel(distance, occupant.speaking, occupant.volume, input.inCabin);
    const phone = phoneLevel(distance, occupant.phone, input.inCabin);

    voiceGain = Math.max(voiceGain, voice);
    phoneGain = Math.max(phoneGain, phone);
    voiceWeighted += voice * pan;
    phoneWeighted += phone * pan;
    if (voice > 0 || phone > 0) {
      speakers++;
      nearest = Math.max(nearest, distanceGain(distance));
    }
  }

  return {
    voicePan: clamp(voiceWeighted / Math.max(0.001, voiceGain * Math.max(1, speakers) * 0.5), -1, 1),
    voiceGain,
    phonePan: clamp(phoneWeighted / Math.max(0.001, phoneGain * Math.max(1, speakers) * 0.5), -1, 1),
    phoneGain,
    nearest: Number(nearest.toFixed(3)),
    speakers,
  };
}

export function spatialSummary(input: CabinAudioInput) {
  const layer = cabinAudio(input);
  return {
    layer,
    occupants: input.occupants.length,
    listenerSeat: input.listenerSeat,
    inCabin: input.inCabin,
    seatGains: input.occupants.map((occupant) => {
      const seat = cabinPosition(occupant.seatIndex);
      const listener = cabinPosition(input.listenerSeat);
      const distance = Math.hypot(seat.x - listener.x, seat.z - listener.z);
      return {
        seatIndex: occupant.seatIndex,
        distanceM: Number(distance.toFixed(2)),
        pan: Number(panFor(occupant.seatIndex, input.listenerSeat, input.cabinWidthM).toFixed(2)),
        voice: Number(voiceLevel(distance, occupant.speaking, occupant.volume, input.inCabin).toFixed(3)),
        phone: Number(phoneLevel(distance, occupant.phone, input.inCabin).toFixed(3)),
      };
    }),
  };
}
