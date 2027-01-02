/** The bundled font's file name and PostScript name, so it works on Android and iOS. */
export const ICON_FONT = "LiteSymbols";

/**
 * Every icon in the bundled font, by its Material Symbols name
 * (https://fonts.google.com/icons) and code point. After adding one, run
 * scripts/build-icon-font.py, which reads this list.
 */
export const glyphs = {
  add: 0xe145,
  arrow_back: 0xe5c4,
  arrow_downward: 0xe5db,
  arrow_forward: 0xe5c8,
  arrow_upward: 0xe5d8,
  backspace: 0xe14a,
  block: 0xf08c,
  check: 0xe668,
  chevron_left: 0xe5cb,
  chevron_right: 0xe5cc,
  close: 0xe5cd,
  cloud_alert: 0xf3cc,
  cloud_done: 0xe2bf,
  cloud_off: 0xe2c1,
  cloud_upload: 0xe2c3,
  dark_mode: 0xe51c,
  delete: 0xe92e,
  dns: 0xe875,
  fitness_center: 0xeb43,
  format_list_bulleted: 0xe241,
  group: 0xea21,
  info: 0xe88e,
  keyboard_arrow_down: 0xe313,
  keyboard_arrow_up: 0xe316,
  keyboard_return: 0xe31b,
  light_mode: 0xe518,
  link: 0xe250,
  link_off: 0xe16f,
  lock: 0xe899,
  mood: 0xea22,
  more_horiz: 0xe5d3,
  notifications: 0xe7f5,
  play_arrow: 0xe037,
  priority_high: 0xe645,
  remove: 0xe15b,
  schedule: 0xefd6,
  sd_card_alert: 0xf057,
  skip_next: 0xe044,
  smartphone: 0xe7ba,
  sync: 0xe627,
  sync_disabled: 0xe628,
  sync_problem: 0xe629,
  system_update: 0xf2cd,
  tune: 0xe429,
  undo: 0xe166,
  wifi_off: 0xe648,
} as const;

export type IconName = keyof typeof glyphs;
