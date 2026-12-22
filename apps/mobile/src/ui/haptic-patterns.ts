// What each touch feels like. Pure data, so vitest can check that the patterns
// stay distinct. `heft` is 0 to 1 (see src/iron/load.ts).

export interface Pattern {
  /** Android's tuned primitives: name @ strength + pause before it in ms. */
  parts: string;
  /** The same thing as raw buzzes: ms : strength out of 255. */
  wave: string;
}

const f = (n: number) => Math.min(1, Math.max(0, n)).toFixed(2);
const a = (n: number) => Math.round(Math.min(255, Math.max(0, n)));
const ms = (n: number) => Math.max(1, Math.round(n));

export const PATTERNS = {
  /** One rep on the bar, one step on the rack. */
  tick: () => ({ parts: "tick@0.55+0", wave: "6:90" }),
  /** A detent: a collar on the rail, a pin in its hole. */
  click: () => ({ parts: "click@0.70+0", wave: "11:170" }),
  /** A plate slides on and hits the one before it: a scrape, then the clank. */
  plateOn: (h) => ({
    parts: `low@${f(0.3 + h * 0.3)}+0,click@${f(0.5 + h * 0.5)}+45,thud@${f(0.15 + h * 0.85)}+12`,
    wave: `8:${a(50 + h * 40)},36:0,12:${a(130 + h * 90)},10:0,${ms(14 + h * 34)}:${a(70 + h * 185)}`,
  }),
  /** The other way round: the clank first, then it's gone. */
  plateOff: (h) => ({
    parts: `click@${f(0.35 + h * 0.4)}+0,fall@${f(0.25 + h * 0.55)}+10`,
    wave: `10:${a(110 + h * 80)},14:0,14:${a(60 + h * 60)},14:${a(30 + h * 30)}`,
  }),
  /** Set done. The bar meets one hook, then the other. */
  rack: (h) => ({
    parts: `thud@${f(0.35 + h * 0.65)}+0,thud@${f(0.45 + h * 0.55)}+${ms(35 + h * 35)},tick@0.40+40`,
    wave: `${ms(16 + h * 26)}:${a(120 + h * 135)},${ms(38 + h * 24)}:0,${ms(20 + h * 40)}:${a(150 + h * 105)},34:0,8:70`,
  }),
  /** A load leaves the floor or the hooks. Heavier takes longer to get going. */
  lift: (h) => ({
    parts: `rise@${f(0.35 + h * 0.65)}+0,click@${f(0.4 + h * 0.4)}+${ms(20 + h * 60)}`,
    wave: `${ms(18 + h * 24)}:${a(40 + h * 40)},${ms(18 + h * 24)}:${a(90 + h * 60)},${ms(14 + h * 20)}:${a(150 + h * 105)}`,
  }),
  /** Something is thrown away: a fall, then the floor. */
  drop: (h) => ({
    parts: `fall@0.50+0,thud@${f(0.6 + h * 0.4)}+130,low@0.40+70`,
    wave: `20:60,20:30,110:0,${ms(34 + h * 40)}:${a(190 + h * 65)},60:0,14:60`,
  }),
  /** The PR bell: one strike that rings away. */
  bell: () => ({
    parts:
      "click@1.00+0,click@0.80+110,tick@0.75+120,tick@0.55+130,tick@0.35+140,tick@0.20+150",
    wave: "26:255,84:0,22:210,98:0,18:150,112:0,14:100,126:0,10:60",
  }),
  /** Rest is up: two knocks. */
  ready: () => ({
    parts: "click@0.90+0,click@0.90+140",
    wave: "18:200,130:0,18:200",
  }),
  /** Rest is well over: three, harder. */
  over: () => ({
    parts: "thud@0.90+0,thud@0.90+170,thud@1.00+170",
    wave: "34:230,150:0,34:230,150:0,44:255",
  }),
  /** The end of a range, or no: a dull double bump that goes nowhere. */
  stop: () => ({ parts: "low@0.90+0,low@0.90+55", wave: "26:70,40:0,26:70" }),
} satisfies Record<string, (heft: number) => Pattern>;

export type PatternName = keyof typeof PATTERNS;
