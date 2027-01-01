// No push on iOS: Apple only allows it with a paid developer account (docs/push-notifications.md).
export const PushNative = {
  supported: false,
  isAllowed: () => false,
  ask: async () => false,
  register: () => Promise.reject(new Error("no push on iOS")),
  unregister: async () => {},
  forgetSaved: async () => {},
  setFriends() {},
  clearListed() {},
  setListVisible() {},
  setVisibleWorkout() {},
};
