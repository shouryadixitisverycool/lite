const UNIT = /(\d[k.]?) (?=(?:kg|lb|reps?|sets?|min|s|hours?|h|m|km|mi)\b)/g;
/** Keeps a number and its unit on one line. */
export const tie = (text: string) => text.replace(UNIT, "$1\u00a0");
