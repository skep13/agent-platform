import { api } from "./api";
import { base64UrlBytes } from "./phone-lib";

const WORKER_PATH = "/sw.js";
const UNSUPPORTED = "Notifications need a browser with Web Push, over HTTPS. On an iPhone or iPad, add this app to the home screen first and open it from there.";

const canUseWorker = () => "serviceWorker" in navigator && window.isSecureContext;
export const canPush = () => canUseWorker() && "PushManager" in window && "Notification" in window;

export async function registerPwa(): Promise<void> {
  if (canUseWorker()) await navigator.serviceWorker.register(WORKER_PATH);
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!canPush()) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

export async function pushEnabled(): Promise<boolean> {
  return (await currentSubscription()) !== null;
}

function usesKey(subscription: PushSubscription, key: Uint8Array<ArrayBuffer>): boolean {
  const current = subscription.options.applicationServerKey;
  if (!current) return false;
  const bytes = new Uint8Array(current);
  return bytes.length === key.length && bytes.every((byte, index) => byte === key[index]);
}

export async function enablePush(): Promise<void> {
  if (!canPush()) throw new Error(UNSUPPORTED);
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications were not allowed. Allow them for this site in the browser settings and try again.");
  await registerPwa();
  const registration = await navigator.serviceWorker.ready;
  const key = base64UrlBytes((await api.pushPublicKey()).publicKey);
  const previous = await registration.pushManager.getSubscription();
  const reusable = previous && usesKey(previous, key) ? previous : null;
  if (previous && !reusable) await previous.unsubscribe();
  const subscription = reusable ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
  try {
    await api.pushSubscribe(subscription.toJSON());
  } catch (error) {
    if (!reusable) await subscription.unsubscribe();
    throw error;
  }
}

export async function disablePush(): Promise<void> {
  const subscription = await currentSubscription();
  if (!subscription) return;
  await api.pushUnsubscribe(subscription.endpoint);
  await subscription.unsubscribe();
}
