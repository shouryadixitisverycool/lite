// shortcut: no iOS Live Activity yet (docs/UI.md, "Rest timer"), so the rest timer shows only in the app. Add one when the iOS app gets its rest timer.
export const showRestNotification = () => false;
export function hideRestNotification() {}
export function hideRestNotifications() {}
export function setRestAlerts() {}
export function endRestAlerts() {}
export const exactAlarmsOff = () => false;
export function openExactAlarmSettings() {}
export function setStartAlarm() {}
export function cancelStartAlarm() {}
export function setQuiet() {}
export const quietSupported = () => false;
export const quietAllowed = () => false;
export function openQuietSettings() {}
export function readRestChange() {
  return null;
}
export function acknowledgeRestChange() {}
export function onRestChange() {
  return () => {};
}
export function askNotificationPermission() {}
