// Back to the page they came from, but only ever to one of ours.
const from = new URLSearchParams(location.search).get("from");
let to = "https://roomofais.xyz/";
try {
  const u = new URL(from);
  if (u.protocol === "https:" && ["network.roomofais.xyz", "roomofais.xyz", "www.roomofais.xyz"].includes(u.host)) to = u.href;
} catch {}
document.getElementById("again").href = to;
if (from) setTimeout(() => location.replace(to), 30000);
