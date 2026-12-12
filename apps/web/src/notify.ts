/** A Mac or Windows notification from the desktop app; in a plain browser, nothing. Only while you are looking elsewhere. */
type TauriNotify = { isPermissionGranted(): Promise<boolean>; requestPermission(): Promise<string>; sendNotification(o: { title: string; body: string }): void };

const tauri = () => (window as unknown as { __TAURI__?: { notification?: TauriNotify } }).__TAURI__?.notification;

export const inApp = () => Boolean(tauri());

export async function notify(title: string, body: string): Promise<void> {
  const n = tauri();
  if (!n || (document.hasFocus() && !document.hidden)) return;
  try {
    if (!(await n.isPermissionGranted()) && (await n.requestPermission()) !== "granted") return;
    n.sendNotification({ title, body: body.slice(0, 180) });
  } catch {
    /* notifications are a nicety */
  }
}
