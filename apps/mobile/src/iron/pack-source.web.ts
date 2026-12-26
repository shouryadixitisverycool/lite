import asset from "../../assets/stage/iron.bin";

export const ironUri = () =>
  typeof asset === "string"
    ? asset
    : typeof asset === "object"
      ? asset.uri
      : null;
