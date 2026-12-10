/**
 * Hand-drawn SVG: the MERIDIAN monogram/compass mark, vehicle silhouettes
 * and the interface icon set. No icon fonts, no emoji.
 */

export function MeridianMark({ size = 34, className = "" }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} className={className} role="img" aria-label="Meridian mark">
      <circle cx="32" cy="32" r="29" fill="none" stroke="currentColor" strokeWidth="1.4" opacity="0.55" />
      <circle cx="32" cy="32" r="21" fill="none" stroke="currentColor" strokeWidth="0.9" opacity="0.32" />
      <path d="M32 4 L38 32 L32 60 L26 32 Z" fill="currentColor" opacity="0.92" />
      <path d="M4 32 L32 26 L60 32 L32 38 Z" fill="currentColor" opacity="0.34" />
      <circle cx="32" cy="32" r="3.1" fill="var(--vinyl, #0E1211)" stroke="currentColor" strokeWidth="1.3" />
      <path d="M32 12 L34 32 L32 52 L30 32 Z" fill="var(--vinyl, #0E1211)" opacity="0.85" />
    </svg>
  );
}

type IconProps = { size?: number; className?: string; strokeWidth?: number };

const base = (size: number, className: string) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none" as const,
  className,
  stroke: "currentColor",
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
});

export const IconRadio = ({ size = 20, className = "", strokeWidth = 1.5 }: IconProps) => (
  <svg {...base(size, className)} strokeWidth={strokeWidth}>
    <rect x="2.5" y="7.5" width="19" height="12" rx="1.6" />
    <path d="M6 7.5 18 3" />
    <circle cx="8" cy="13.5" r="2.4" />
    <path d="M13 11.5h5M13 15.5h5" />
  </svg>
);

export const IconMap = ({ size = 20, className = "", strokeWidth = 1.5 }: IconProps) => (
  <svg {...base(size, className)} strokeWidth={strokeWidth}>
    <path d="M2.8 6.2 9 3.6l6 2.6 6.2-2.6v14.2L15 20.4l-6-2.6-6.2 2.6z" />
    <path d="M9 3.6v14.2M15 6.2v14.2" />
  </svg>
);

export const IconCamera = ({ size = 20, className = "", strokeWidth = 1.5 }: IconProps) => (
  <svg {...base(size, className)} strokeWidth={strokeWidth}>
    <path d="M3 8.4h3.6l1.5-2.4h7.8l1.5 2.4H21v10.2H3z" />
    <circle cx="12" cy="13.4" r="3.4" />
  </svg>
);

export const IconUsers = ({ size = 20, className = "", strokeWidth = 1.5 }: IconProps) => (
  <svg {...base(size, className)} strokeWidth={strokeWidth}>
    <circle cx="9" cy="8.4" r="3.2" />
    <path d="M3.4 19.2c.7-3.1 2.9-4.8 5.6-4.8s4.9 1.7 5.6 4.8" />
    <path d="M15.6 6.2a3 3 0 0 1 0 5.9M17 14.9c2 .6 3.3 2.2 3.8 4.3" />
  </svg>
);

export const IconSliders = ({ size = 20, className = "", strokeWidth = 1.5 }: IconProps) => (
  <svg {...base(size, className)} strokeWidth={strokeWidth}>
    <path d="M5 3.6v6.2M5 14v6.4M12 3.6v9.6M12 17.4v3M19 3.6v3.2M19 11v9.4" />
    <circle cx="5" cy="12" r="1.9" />
    <circle cx="12" cy="15.2" r="1.9" />
    <circle cx="19" cy="8.8" r="1.9" />
  </svg>
);

export const IconCar = ({ size = 20, className = "", strokeWidth = 1.5 }: IconProps) => (
  <svg {...base(size, className)} strokeWidth={strokeWidth}>
    <path d="M3.2 14.4 5 9.6h14l1.8 4.8" />
    <rect x="2.6" y="14.4" width="18.8" height="4.4" rx="1.3" />
    <circle cx="7" cy="18.6" r="1.6" />
    <circle cx="17" cy="18.6" r="1.6" />
    <path d="M6.6 12h1.8M15.6 12h1.8" />
  </svg>
);

export const IconSettings = ({ size = 20, className = "", strokeWidth = 1.5 }: IconProps) => (
  <svg {...base(size, className)} strokeWidth={strokeWidth}>
    <circle cx="12" cy="12" r="3.1" />
    <path d="M12 2.6v2.6M12 18.8v2.6M4.4 4.4l1.9 1.9M17.7 17.7l1.9 1.9M2.6 12h2.6M18.8 12h2.6M4.4 19.6l1.9-1.9M17.7 6.3l1.9-1.9" />
  </svg>
);

export const IconCompass = ({ size = 20, className = "", strokeWidth = 1.5 }: IconProps) => (
  <svg {...base(size, className)} strokeWidth={strokeWidth}>
    <circle cx="12" cy="12" r="9" />
    <path d="M15.6 8.4 13 13l-4.6 2.6L11 11z" />
  </svg>
);

export const IconSignal = ({ size = 20, className = "", strokeWidth = 1.5 }: IconProps) => (
  <svg {...base(size, className)} strokeWidth={strokeWidth}>
    <path d="M4 20v-3.6M9.3 20v-7.4M14.6 20V9.4M19.9 20V4.6" />
  </svg>
);

/* ------------------------------------------------------------------ */
/* Vehicle silhouettes — three hand-drawn side profiles                */
/* ------------------------------------------------------------------ */

export function VehicleSilhouette({
  kind,
  className = "",
  active = false,
}: {
  kind: "hatch" | "gt" | "suv";
  className?: string;
  active?: boolean;
}) {
  const stroke = active ? "var(--amber)" : "currentColor";
  const common = {
    fill: "none",
    stroke,
    strokeWidth: 2,
    strokeLinejoin: "round" as const,
    strokeLinecap: "round" as const,
  };
  return (
    <svg viewBox="0 0 160 64" className={className} role="img" aria-label={`${kind} silhouette`}>
      {kind === "hatch" && (
        <g {...common}>
          <path d="M12 44h136" opacity="0.35" />
          <path d="M14 42c-2-8 2-12 8-13l16-2 12-12c2-2 5-3 8-3h30c4 0 7 1 9 4l7 11 22 3c6 1 9 4 9 9l-1 5h-13" />
          <path d="M122 46H36" />
          <circle cx="44" cy="46" r="10" />
          <circle cx="44" cy="46" r="4.2" />
          <circle cx="118" cy="46" r="10" />
          <circle cx="118" cy="46" r="4.2" />
          <path d="M56 25h20v-11H60zM82 14h20l7 11H82z" opacity="0.7" />
          <path d="M14 38h10M132 34h12" opacity="0.6" />
        </g>
      )}
      {kind === "gt" && (
        <g {...common}>
          <path d="M10 44h142" opacity="0.35" />
          <path d="M10 42c-1-6 3-10 9-11l24-3 16-11c2-2 5-2 8-2h28c4 0 7 1 9 4l6 9 26 4c6 1 9 4 8 9l-1 4h-12" />
          <path d="M128 46H34" />
          <circle cx="42" cy="46" r="10.5" />
          <circle cx="42" cy="46" r="4.4" />
          <circle cx="122" cy="46" r="10.5" />
          <circle cx="122" cy="46" r="4.4" />
          <path d="M58 27l14-9h22l6 9z" opacity="0.7" />
          <path d="M132 30h16l-2 4h-15" opacity="0.8" />
        </g>
      )}
      {kind === "suv" && (
        <g {...common}>
          <path d="M10 46h142" opacity="0.35" />
          <path d="M12 44c-2-10 1-15 8-17l14-2 8-13c2-3 5-4 9-4h34c4 0 8 1 10 5l7 12 22 3c6 1 10 5 9 11l-1 5h-14" />
          <path d="M124 48H36" />
          <circle cx="44" cy="48" r="11.5" />
          <circle cx="44" cy="48" r="5" />
          <circle cx="120" cy="48" r="11.5" />
          <circle cx="120" cy="48" r="5" />
          <path d="M56 22h22V11H62zM84 11h22l7 11H84z" opacity="0.7" />
          <path d="M22 20v10M22 20h10" opacity="0.7" />
          <path d="M40 6h56" opacity="0.5" />
        </g>
      )}
    </svg>
  );
}
