/**
 * The app's touch vocabulary. Each word has its own rhythm, so with the phone
 * on the floor or in a pocket you can still tell what happened. Screens ask
 * for the meaning and each platform file maps it to its own effect. Calls are
 * fire-and-forget.
 */
export const Haptic: {
  /** One detent: a kilo, a rep, a day. The lightest thing there is. */
  tick(): void;
  /** A heavier detent: a plate pair, the end of a list. */
  click(): void;
  /** Something saved or chosen. */
  confirm(): void;
  /** A set logged: a soft beat, then a firm one, like a bar going up and landing. */
  log(): void;
  /** A set taken back: the same two beats, the other way round. */
  undo(): void;
  /** A personal record: a rising run that ends hard. */
  success(): void;
  /** Two hands meeting: one sharp slap and its echo. */
  slap(): void;
  /** You touched a muscle. Soft and round, unlike a button. */
  touch(): void;
  /** You arrived at a person. */
  arrive(): void;
  /** A body turned round to its other side. */
  turn(): void;
  /** The rest timer changes phase: two long pulls. */
  phase(): void;
  /** Can't do that: a short double knock. */
  refuse(): void;
};
