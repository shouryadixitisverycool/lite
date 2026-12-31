// Web preview shows the in-app rest bar only.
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
