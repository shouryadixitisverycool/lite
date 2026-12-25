const { basePath } = require("./demo.config.json");

// app.json holds the settings. Only the browser demo changes one: where it's hosted.
module.exports = ({ config }) =>
  process.env.EXPO_PUBLIC_DEMO === "1"
    ? { ...config, experiments: { ...config.experiments, baseUrl: basePath } }
    : config;
