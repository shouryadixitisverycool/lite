// Worklets and Reanimated have a plain JS build for tests, which their
// ".native" files would hide. Same idea as react-native-worklets/jest/resolver,
// extended to Reanimated.
const JS_ONLY = /react-native-(worklets|reanimated)(\/|$)/;

/** @type {import("jest-resolve").SyncResolver} */
module.exports = (request, options) => {
  const own = options.basedir.split("node_modules/").pop() ?? "";
  if (!JS_ONLY.test(own) && !JS_ONLY.test(request))
    return options.defaultResolver(request, options);
  return options.defaultResolver(request, {
    ...options,
    extensions: options.extensions?.filter((e) => !e.includes("native")),
  });
};
