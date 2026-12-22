// Web preview has no native haptic engine; stay quiet.
export const Haptic = {
  tap() {},
  tick() {},
  toggle(_on: boolean) {},
  click() {},
  confirm() {},
  reject() {},
  success() {},
  phase() {},
  start() {},
};
