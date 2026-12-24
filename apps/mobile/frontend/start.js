const PARTS = ["working", "problem", "left", "pair", "confirm"];
const CAMERA_REFUSED = "The camera is not allowed for this app. Allow it in the phone's settings, or type the address and the code.";
const NO_CAMERA = "The camera could not be used here. Type the address and the code.";

const part = (id) => document.getElementById(id);
const call = (command, given) => window.__TAURI__.core.invoke(command, given);
const callFromPage = async (command, given) => call(command, { page: await window.__ANNEX_PHONE_APP__.key(), ...given });
const camera = (command, given) => call(`plugin:barcode-scanner|${command}`, given);
const wordsOf = (error) => (typeof error === "string" ? error : (error?.message ?? String(error)));

let invitation = null;

function show(id) {
  for (const name of PARTS) part(name).hidden = name !== id;
  part("share").hidden = id === "working" || id === "confirm";
}

function showPairing(problem = "") {
  part("pair-problem").textContent = problem;
  show("pair");
}

function showProblem(text, address) {
  part("problem-text").textContent = text;
  part("problem-address").textContent = address ?? "";
  show("problem");
}

function showLeftBehind(text) {
  part("left-text").textContent = text;
  show("left");
}

async function open() {
  show("working");
  try {
    const opened = await call("open_phone");
    if (opened.state === "notPaired") showPairing();
    if (opened.state === "leftBehind") showLeftBehind(opened.text);
    if (opened.state === "problem") showProblem(opened.text, opened.address);
  } catch (error) {
    showProblem(wordsOf(error));
  }
}

function ask(read) {
  invitation = read;
  part("confirm-address").textContent = read.address;
  part("unencrypted").hidden = !read.address.startsWith("http://");
  show("confirm");
}

async function check(scanned) {
  try {
    ask(await call("read_invitation", { scanned }));
  } catch (error) {
    showPairing(wordsOf(error));
  }
}

async function mayUseCamera() {
  const { camera: now } = await camera("check_permissions");
  if (now === "granted") return true;
  return (await camera("request_permissions")).camera === "granted";
}

async function scan() {
  part("pair-problem").textContent = "";
  try {
    if (!(await mayUseCamera())) return showPairing(CAMERA_REFUSED);
    document.body.classList.add("scanning");
    part("scanning").hidden = false;
    const { content } = await camera("scan", { windowed: true, formats: ["QR_CODE"] });
    await check(content);
  } catch {
    if (document.body.classList.contains("scanning")) showPairing(NO_CAMERA);
  } finally {
    stopLooking();
  }
}

function stopLooking() {
  document.body.classList.remove("scanning");
  part("scanning").hidden = true;
}

async function pair() {
  part("yes").disabled = true;
  try {
    await call("pair_phone", { address: invitation.address, code: invitation.code, acceptsUnencrypted: !part("unencrypted").hidden });
    part("pair-form").reset();
    await open();
  } catch (error) {
    showPairing(wordsOf(error));
  } finally {
    invitation = null;
    part("yes").disabled = false;
  }
}

async function signOut() {
  try {
    const warning = await callFromPage("sign_out");
    if (warning) showLeftBehind(warning);
    else showPairing();
  } catch (error) {
    showProblem(wordsOf(error));
  }
}

async function goOn() {
  try {
    await call("dismiss_warning");
    await open();
  } catch (error) {
    showLeftBehind(wordsOf(error));
  }
}

part("retry").addEventListener("click", open);
part("go-on").addEventListener("click", goOn);
part("forget").addEventListener("click", signOut);
part("wipe-again").addEventListener("click", signOut);
part("scan").addEventListener("click", scan);
part("stop-scan").addEventListener("click", async () => {
  stopLooking();
  await camera("cancel").catch(() => undefined);
});
part("pair-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const typed = new URLSearchParams({ address: part("address").value, code: part("code").value });
  void check(`annex://pair?${typed}`);
});
part("yes").addEventListener("click", pair);
part("no").addEventListener("click", () => showPairing());
part("share").addEventListener("submit", async (event) => {
  event.preventDefault();
  part("share-problem").textContent = "";
  try {
    await callFromPage("open_share_link", { link: part("link").value });
    part("share").reset();
  } catch (error) {
    part("share-problem").textContent = wordsOf(error);
  }
});

void open();
