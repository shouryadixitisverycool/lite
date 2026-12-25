const { basePath } = require("./demo.config.json");

// app.json holds the settings. Only the browser demo changes two: where it's
// hosted, and no public list of the app's files at /_sitemap.
module.exports = ({ config }) =>
  process.env.EXPO_PUBLIC_DEMO === "1"
    ? {
        ...config,
        experiments: { ...config.experiments, baseUrl: basePath },
        plugins: config.plugins.map((p) =>
          p === "expo-router" ? [p, { sitemap: false }] : p,
        ),
      }
    : config;
