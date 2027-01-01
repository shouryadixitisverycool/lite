const { withMainActivity } = require("expo/config-plugins");

const ANCHOR = "class MainActivity : ReactActivity() {\n";

// When Android closed lite in the background, a tapped alert brings its old
// activity back with the link that first started it. The alert's own link comes
// right after, in onNewIntent, before any JavaScript listens. React Native then
// reads the activity's intent to pick the first screen, so it has to be the new one.
// Expo's activity listeners can't do this: they miss an intent that comes while
// the app loads.
const ON_NEW_INTENT = `  override fun onNewIntent(intent: android.content.Intent) {
    setIntent(intent)
    super.onNewIntent(intent)
  }

`;

/** Makes the newest link the one the app starts on. Running it twice changes nothing. */
function keepLatestIntent(source) {
  if (source.includes(ON_NEW_INTENT)) return source;
  if (!source.includes(ANCHOR) || source.includes("fun onNewIntent("))
    throw new Error("withLatestIntent: MainActivity isn't what it expects");
  return source.replace(ANCHOR, ANCHOR + ON_NEW_INTENT);
}

function withLatestIntent(config) {
  return withMainActivity(config, (modConfig) => {
    modConfig.modResults.contents = keepLatestIntent(
      modConfig.modResults.contents,
    );
    return modConfig;
  });
}

withLatestIntent.keepLatestIntent = keepLatestIntent;

module.exports = withLatestIntent;
