"use client";

import { useCallback, useRef } from "react";

/**
 * On-screen driving controls for touch devices.
 * Values feed straight into the fixed-step solver alongside keyboard and
 * gamepad input, so the car drives identically however it is commanded.
 */

export type TouchInput = {
  steering?: number;
  throttle?: number;
  brake?: number;
  handbrake?: number;
};

export type TouchControlsProps = {
  onInput: (partial: TouchInput) => void;
  onCamera: () => void;
  onPhone: () => void;
  onPickup?: () => void;
  pickupLabel?: string | null;
  phoneOpen: boolean;
};

function Pad({
  label,
  hint,
  className = "",
  onPress,
  onRelease,
  accent = "amber",
}: {
  label: string;
  hint?: string;
  className?: string;
  onPress: () => void;
  onRelease: () => void;
  accent?: "amber" | "route" | "tail" | "plain";
}) {
  const activeRef = useRef(false);
  const color =
    accent === "tail"
      ? "var(--tail)"
      : accent === "route"
        ? "var(--route)"
        : accent === "amber"
          ? "var(--amber)"
          : "var(--paper)";

  return (
    <button
      type="button"
      className={`pointer-events-auto flex select-none flex-col items-center justify-center border border-[var(--rule)] bg-[rgba(20,26,24,0.82)] backdrop-blur-md transition-[transform,border-color,background] active:scale-[0.97] ${className}`}
      style={{ touchAction: "none" }}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        activeRef.current = true;
        onPress();
      }}
      onPointerUp={() => {
        activeRef.current = false;
        onRelease();
      }}
      onPointerCancel={() => {
        activeRef.current = false;
        onRelease();
      }}
      onPointerLeave={() => {
        if (activeRef.current) {
          activeRef.current = false;
          onRelease();
        }
      }}
    >
      <span className="font-mono text-[0.82rem] leading-none" style={{ color }}>
        {label}
      </span>
      {hint && <span className="label mt-1.5">{hint}</span>}
    </button>
  );
}

export default function TouchControls({
  onInput,
  onCamera,
  onPhone,
  onPickup,
  pickupLabel,
  phoneOpen,
}: TouchControlsProps) {
  const zeroSteering = useCallback(() => onInput({ steering: 0 }), [onInput]);

  return (
    <div className="pointer-events-none absolute inset-0 z-30 lg:hidden">
      {/* steering */}
      <div className="absolute bottom-6 left-5 flex gap-3">
        <Pad
          label="‹"
          hint="left"
          className="h-[92px] w-[92px] rounded-2xl"
          onPress={() => onInput({ steering: 1 })}
          onRelease={zeroSteering}
        />
        <Pad
          label="›"
          hint="right"
          className="h-[92px] w-[92px] rounded-2xl"
          onPress={() => onInput({ steering: -1 })}
          onRelease={zeroSteering}
        />
      </div>

      {/* pedals */}
      <div className="absolute right-5 bottom-6 flex items-end gap-3">
        <Pad
          label="BRAKE"
          className="h-[86px] w-[78px] rounded-2xl"
          accent="tail"
          onPress={() => onInput({ brake: 1 })}
          onRelease={() => onInput({ brake: 0 })}
        />
        <Pad
          label="THROTTLE"
          className="h-[112px] w-[86px] rounded-2xl"
          accent="route"
          onPress={() => onInput({ throttle: 1 })}
          onRelease={() => onInput({ throttle: 0 })}
        />
      </div>

      {/* secondary controls */}
      <div className="absolute bottom-[124px] left-5 flex flex-col gap-2">
        <Pad
          label="HANDBRAKE"
          className="h-[52px] w-[128px] rounded-xl"
          accent="plain"
          onPress={() => onInput({ handbrake: 1 })}
          onRelease={() => onInput({ handbrake: 0 })}
        />
        <div className="flex gap-2">
          <Pad label="CAMERA" className="h-[46px] flex-1 rounded-xl" accent="plain" onPress={onCamera} onRelease={() => undefined} />
          <Pad
            label={phoneOpen ? "LOWER" : "PHONE"}
            className="h-[46px] flex-1 rounded-xl"
            onPress={onPhone}
            onRelease={() => undefined}
          />
        </div>
        {onPickup && pickupLabel && (
          <Pad
            label={pickupLabel}
            className="h-[46px] w-[128px] rounded-xl"
            accent="route"
            onPress={onPickup}
            onRelease={() => undefined}
          />
        )}
      </div>
    </div>
  );
}
