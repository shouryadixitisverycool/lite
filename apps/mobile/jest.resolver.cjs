// Neither Worklets nor Reanimated has its native side under Jest, so both run
// their JS builds: the files without `.native`. The resolver Worklets ships
// only means to cover itself, and Reanimated's native files then ask it for
// things its JS build doesn't have.
const JS_ONLY = "react-native-(?:worklets|reanimated)";
const INSIDE = new RegExp(`[\\\\/]node_modules[\\\\/]${JS_ONLY}(?:[\\\\/]|$)`);
const NAMED = new RegExp(`^${JS_ONLY}(?:/|$)`);

/** @type {import("jest-resolve").SyncResolver} */
module.exports = (request, options) =>
  options.defaultResolver(
    request,
    INSIDE.test(options.basedir) || NAMED.test(request)
      ? {
          ...options,
          extensions: options.extensions?.filter((e) => !e.includes("native")),
        }
      : options,
  );
