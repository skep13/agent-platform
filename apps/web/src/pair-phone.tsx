import { useEffect, useState, type FormEvent } from "react";
import { api, type Holder, type PhoneCode } from "./api";

const QUIET_ZONE = 4;
const LOOK_AGAIN_MS = 2_500;
const UNENCRYPTED = "This address is not encrypted: anyone on the same network can read and change what the phone sends. Use an https address where you can.";
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What someone pastes may be a whole address; the core wants the name in it. */
export const hostIn = (typed: string): string => typed.trim().replace(/^https?:\/\//i, "").replace(/[/?#].*$/, "").toLowerCase();

export function qrPath(rows: string[]): string {
  return rows.flatMap((row, y) => [...row.matchAll(/1+/g)].map((run) => `M${run.index + QUIET_ZONE} ${y + QUIET_ZONE}h${run[0].length}v1h-${run[0].length}z`)).join("");
}

export function PhoneCodeView({ made, app = false }: { made: PhoneCode; app?: boolean }) {
  const size = made.qr.length + QUIET_ZONE * 2;
  return (
    <div className="phone-code">
      <p>{app ? "Scan this in the phone app, or type:" : "Scan this with your phone's camera, or open the address and type the code:"}</p>
      <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Pairing code to scan" shapeRendering="crispEdges">
        <rect width={size} height={size} fill="#fff" />
        <path d={qrPath(made.qr)} fill="#000" />
      </svg>
      <dl>
        <dt>Address</dt>
        <dd>{made.address}</dd>
        <dt>Code</dt>
        <dd><code>{made.code}</code></dd>
      </dl>
      {made.address.startsWith("http://") && <p className="notice">{UNENCRYPTED}</p>}
      <p className="dim">Works once, until {new Date(made.expires).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.</p>
    </div>
  );
}

/** Settings, Phone: a code that lets a phone in, and the phones that are in. */
export function PairPhone() {
  const [addresses, setAddresses] = useState<string[] | null>(null);
  const [held, setHeld] = useState<{ phones: Holder[]; tokens: Holder[] }>({ phones: [], tokens: [] });
  const [address, setAddress] = useState("");
  const [host, setHost] = useState("");
  const [made, setMade] = useState<{ code: PhoneCode; app: boolean } | null>(null);
  const [said, setSaid] = useState("");
  const [problem, setProblem] = useState("");

  const attempt = (work: () => Promise<void>) => {
    setProblem("");
    work().catch((e: unknown) => setProblem(messageOf(e)));
  };
  const loadHeld = async () => {
    const { tokens, devices = [] } = await api.tokens();
    setHeld({ phones: devices, tokens });
    return [...devices, ...tokens];
  };
  const load = async () => {
    const [reach] = await Promise.all([api.phoneAddresses(), loadHeld()]);
    setAddresses(reach.addresses);
    setAddress((now) => (reach.addresses.includes(now) ? now : (reach.addresses[0] ?? "")));
  };
  useEffect(() => attempt(load), []);
  // While a code is up, watch for the phone that uses it, and take the code away once it ends.
  useEffect(() => {
    if (!made) return;
    const { name, expires } = made.code;
    const every = setInterval(() => {
      if (Date.now() > Date.parse(expires)) return setMade(null);
      loadHeld().then((all) => all.some((h) => h.name === name) && (setMade(null), setSaid(`${name} is connected.`)), () => undefined);
    }, LOOK_AGAIN_MS);
    return () => clearInterval(every);
  }, [made]);

  const make = (app: boolean) => attempt(async () => (setSaid(""), setMade({ code: await api.phoneCode("", address, !app), app })));
  const allow = (e: FormEvent) => {
    e.preventDefault();
    attempt(async () => (await api.allowHost(hostIn(host)), load()));
  };
  const remove = ({ name }: Holder) => {
    if (confirm(`Remove "${name}"? It is signed out at once.`)) attempt(async () => (await api.revokeToken(name), setSaid(""), void (await loadHeld())));
  };
  const list = (title: string, all: Holder[]) =>
    all.length > 0 && (
      <section>
        <h3>{title}</h3>
        <ul className="holders">
          {all.map((one) => (
            <li key={one.name}>
              <span>{one.name}<small>Since {new Date(one.createdAt).toLocaleDateString()}</small></span>
              <button type="button" onClick={() => remove(one)}>Remove<span className="sr-only"> {one.name}</span></button>
            </li>
          ))}
        </ul>
      </section>
    );

  return (
    <div className="you-form">
      {problem && <p className="notice" role="alert">{problem}</p>}
      {addresses?.length === 0 && (
        <form onSubmit={allow}>
          <label>
            <b>This computer's address</b>
            <input className="field" required autoComplete="off" autoCapitalize="none" spellCheck={false} value={host} placeholder="my-computer.example.ts.net" onChange={(e) => setHost(e.target.value)} />
            <small><a href="#help/how-do-i-use-oriel-from-my-phone">How to get one</a></small>
          </label>
          <div className="actions"><button className="primary">Save</button></div>
        </form>
      )}
      {addresses !== null && addresses.length > 0 && (
        <>
          {addresses.length > 1 && (
            <label>
              <b>Address</b>
              <select className="field" value={address} onChange={(e) => (setAddress(e.target.value), setMade(null))}>
                {addresses.map((one) => <option key={one}>{one}</option>)}
              </select>
            </label>
          )}
          {made ? <PhoneCodeView made={made.code} app={made.app} /> : (
            <div className="actions">
              <button type="button" className="primary" onClick={() => make(false)}>Connect a phone</button>
              <button type="button" onClick={() => make(true)}>Use the phone app</button>
            </div>
          )}
        </>
      )}
      <p className="look-said" role="status">{said}</p>
      {list("Your phones", held.phones)}
      {list("Apps and other access", held.tokens)}
    </div>
  );
}
