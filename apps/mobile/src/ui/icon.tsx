import Svg, { Path } from "react-native-svg";

// Drawn on a 24 grid with one round 2.4 stroke, so they hold up at a glance.
// `fill` paths are solid.
const PATHS = {
  back: ["M15 4.5 7.5 12l7.5 7.5"],
  leave: ["M4.5 8.5 12 16l7.5-7.5"],
  next: ["M9 4.5 16.5 12 9 19.5"],
  close: ["M6 6l12 12M18 6 6 18"],
  plus: ["M12 4.5v15M4.5 12h15"],
  minus: ["M4.5 12h15"],
  up: ["M5 15l7-7 7 7"],
  down: ["M5 9l7 7 7-7"],
  check: ["M4.5 12.8 9.8 18 19.5 6.5"],
  more: ["M5 12h.01M12 12h.01M19 12h.01"],
  gear: ["M4 7.5h9M18 7.5h2M4 16.5h2M11 16.5h9", "M15.5 5v5M8.5 14v5"],
  podium: ["M3 20v-6h6v6M9 20V7h6v13M15 20v-9h6v9M2.5 20h19"],
  plans: ["M4 5.5h16M4 12h16M4 18.5h9"],
  flag: ["M6 21V4M6 5h12l-3 4 3 4H6"],
  five: [
    "M7 12.5V6.8a1.5 1.5 0 0 1 3 0V11M10 10.5V4.8a1.5 1.5 0 0 1 3 0v5.7M13 10.7V5.8a1.5 1.5 0 0 1 3 0v6.4M16 12V9a1.5 1.5 0 0 1 3 0v5.5c0 3.8-2.7 6.5-6.4 6.5-2.8 0-4.4-1.1-5.8-3.3L4.3 14c-1-1.700 1-3 2.300-1.500L8 14.200",
  ],
  peak: ["M3 19.5 9.500 8l4 6 2-3L21 19.500Z"],
  two: [
    "M8 7.500h.01M16 7.500h.01",
    "M4 20v-5a4 4 0 0 1 8 0v5M12 20v-5a4 4 0 0 1 8 0v5",
  ],
  same: ["M8 8h11v12H8zM5 15.500V4h11"],
  save: ["M6 4h12v16.500l-6-4.500-6 4.500Z"],
  search: [
    "M10.500 4a6.500 6.500 0 1 1 0 13 6.500 6.500 0 0 1 0-13M15.500 15.500 20.500 20.500",
  ],
  trash: ["M4.500 7h15M9.500 7V4.500h5V7M6.500 7l1 13h9l1-13"],
  edit: ["M4.500 19.500l1-4.500L16 4.500l3.500 3.500L9 18.500Z"],
  share: ["M12 15V3.500M7.500 7.500 12 3.500l4.500 4.500M5 12v8h14v-8"],
  link: [
    "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-5.700-5.700L12 6.500M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 5.700 5.700L12 17.500",
  ],
  note: ["M5 4h14v11l-5 5H5ZM14 20v-5h5M8.500 8.500h7M8.500 12h4"],
  clock: ["M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16M12 8v4.500l3 2"],
  skip: ["M5 5l9 7-9 7ZM18.500 5v14"],
  days: ["M4 6.500h16V20H4ZM4 11h16M8.500 4v4M15.500 4v4"],
  person: [
    "M12 4a3.500 3.500 0 1 1 0 7 3.500 3.500 0 0 1 0-7M5 20.500c0-4 3-6.500 7-6.500s7 2.500 7 6.500",
  ],
  server: ["M4 5h16v6H4ZM4 13h16v6H4ZM7.500 8h.01M7.500 16h.01"],
  phone: ["M7 3.500h10v17H7ZM11 17.500h2"],
  file: [
    "M6 3.500h8l4 4v13H6ZM14 3.500v4h4M12 17v-6M9.500 13.500 12 11l2.500 2.500",
  ],
  sync: [
    "M19.500 9A8 8 0 0 0 5 8M4.500 4.500V8.500h4M4.500 15a8 8 0 0 0 14.500 1M19.500 19.500v-4h-4",
  ],
  offline: [
    "M4 4l16 16M7 17.500h9.500M5 16.500a3.700 3.700 0 0 1 1.500-6.500M9.500 7a5.500 5.500 0 0 1 8 4 3.500 3.500 0 0 1 2 5",
  ],
  lift: ["M3 9.500v5M6 7v10M18 7v10M21 9.500v5M6 12h12"],
  archive: ["M4 5h16v4H4ZM5.500 9v11h13V9M10 13h4"],
  folder: ["M3.500 6h6l2 2.500h9V19h-17Z"],
  out: ["M10 4.500H5v15h5M9.500 12H20M16 8l4 4-4 4"],
  how: [
    "M9 9a3 3 0 1 1 4.500 2.600c-1 .6-1.500 1.200-1.500 2.400M12 18.500h.01",
  ],
  grip: ["M8 8.5 12 4.5l4 4M8 15.5l4 4 4-4"],
  lock: ["M6 11h12v9.500H6ZM8.500 11V8a3.500 3.500 0 0 1 7 0v3"],
  turn: [
    "M4 12c0-2.500 3.600-4.500 8-4.500s8 2 8 4.500-3.600 4.500-8 4.500M12 16.500l3-2.800M12 16.500l3 2.800",
  ],
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({
  name,
  size = 24,
  color,
  weight = 2.4,
}: {
  name: IconName;
  size?: number;
  color: string;
  weight?: number;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {PATHS[name].map((d) => (
        <Path
          key={d}
          d={d}
          stroke={color}
          strokeWidth={name === "more" ? weight * 1.5 : weight}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      ))}
    </Svg>
  );
}
