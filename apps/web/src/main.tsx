import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { api } from "./api";
import { Chat } from "./Chat";
import { Phone } from "./Phone";
import { isPhoneRoute } from "./phone-lib";
import { registerPwa } from "./pwa";
import "./styles.css";

/** Chat is the front page; the task board is at #tasks and the Annex page at #annex. */
function Root() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const changed = () => setHash(location.hash);
    addEventListener("hashchange", changed);
    return () => removeEventListener("hashchange", changed);
  }, []);
  if (isPhoneRoute(hash)) return <Phone />;
  return hash === "#tasks" || hash === "#annex" ? <App /> : <Chat />;
}

/** The desktop app opens the page with #login=<token>: trade it for a session and drop it from the address. */
async function signInFromApp(): Promise<void> {
  const m = /^#login=(.+)$/.exec(location.hash);
  if (!m) return;
  history.replaceState(null, "", location.pathname + location.search);
  await api.login(decodeURIComponent(m[1]!)).catch(() => undefined);
}

void signInFromApp().then(() =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Root />
    </StrictMode>,
  ),
);

registerPwa().catch((e: unknown) => console.error("The app could not register its service worker", e));
