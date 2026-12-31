// The app with an experiment in one of its screens. Only the lab server asks Metro for this file
// (scripts/lab/server.mjs). Nothing in src may import from here, and metro.config.js stops a build that does.
import "@expo/metro-runtime"; // First, or Fast Refresh doesn't work.
import "./clock";
import "./boot";
import { renderRootComponent } from "expo-router/build/renderRootComponent";
import { LabRoot } from "./root";

renderRootComponent(LabRoot);
