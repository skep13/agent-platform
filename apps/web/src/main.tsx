import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { api } from "./api";
import { Chat } from "./Chat";
import { Phone } from "./Phone";
import { Help } from "./Help";
import { inPhoneApp, refusePlainHttpElsewhere } from "./phone-app";
import { isPhoneRoute, reloadOnSignInLink, takePairLink, takeSignInLink } from "./phone-lib";
import { registerPwa } from "./pwa";
import "./styles.css";
import "../../../brand/snow/snow.js";

/** Chat is the front page; the task board is at #tasks, the Annex page at #annex and help at #help. */
function Root() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const changed = () => setHash(location.hash);
    addEventListener("hashchange", changed);
    return () => removeEventListener("hashchange", changed);
  }, []);
  if (isPhoneRoute(hash)) return <Phone />;
  if (/^#help(\/|$)/.test(hash)) return <Help />;
  return hash === "#tasks" || hash === "#annex" ? <App space={hash === "#annex" ? "global" : "personal"} /> : <Chat />;
}

/** The desktop app opens the page with #login=<token>: trade it for a session and drop it from the address. */
async function signInFromApp(): Promise<void> {
  const code = takePairLink(window);
  if (code) await api.pair(code).catch(() => sessionStorage.setItem("pairing", "failed"));
  const token = takeSignInLink(window);
  if (!token) return;
  await api.login(token).catch(() => undefined);
}

if (inPhoneApp()) refusePlainHttpElsewhere(document);
reloadOnSignInLink(window);
void signInFromApp().then(() =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Root />
    </StrictMode>,
  ),
);

registerPwa().catch((e: unknown) => console.error("The app could not register its service worker", e));
