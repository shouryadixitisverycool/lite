import { Image } from "react-native";

const asset: number = require("../../assets/stage/iron.bin");
export const ironUri = () => Image.resolveAssetSource(asset)?.uri;
