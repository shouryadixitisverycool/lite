// Nothing to register in a browser. "Supported" and "allowed", so the web preview shows the settings.
export const PushNative = {
  supported: true,
  isAllowed: () => true,
  ask: async () => true,
  register: () => Promise.reject(new Error("no push on web")),
  unregister: async () => {},
  forgetSaved: async () => {},
  setFriends() {},
  clearListed() {},
  setListVisible() {},
  setVisibleWorkout() {},
};
