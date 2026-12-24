import { useEffect, useState, type FormEvent } from "react";
import { api, type PhoneCode } from "./api";

const QUIET_ZONE = 4;
const NO_ADDRESS = "This core has no address a phone can reach yet. Give it an https name, through a tunnel or Tailscale, and list it in server.allowedHosts. docs/MOBILE.md has the steps.";
const UNENCRYPTED = "This address is not encrypted: anyone on the same network can read and change what the phone sends. Use an https address where you can.";
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function qrPath(rows: string[]): string {
  return rows.flatMap((row, y) => [...row.matchAll(/1+/g)].map((run) => `M${run.index + QUIET_ZONE} ${y + QUIET_ZONE}h${run[0].length}v1h-${run[0].length}z`)).join("");
}

export function PhoneCodeView({ made }: { made: PhoneCode }) {
  const size = made.qr.length + QUIET_ZONE * 2;
  return (
    <div className="phone-code">
      <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Pairing code to scan" shapeRendering="crispEdges">
        <rect width={size} height={size} fill="#fff" />
        <path d={qrPath(made.qr)} fill="#000" />
      </svg>
      <p>Scan this in the phone app, or type:</p>
      <dl>
        <dt>Address</dt>
        <dd>{made.address}</dd>
        <dt>Code</dt>
        <dd><code>{made.code}</code></dd>
      </dl>
      {made.address.startsWith("http://") && <p className="notice">{UNENCRYPTED}</p>}
      <p className="dim">It works once, until {new Date(made.expires).toLocaleTimeString()}. The phone gets a token named {made.name}.</p>
    </div>
  );
}

export function PairPhone() {
  const [addresses, setAddresses] = useState<string[] | null>(null);
  const [tokens, setTokens] = useState<{ name: string; createdAt: string }[]>([]);
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [made, setMade] = useState<PhoneCode | null>(null);
  const [problem, setProblem] = useState("");

  const attempt = (work: () => Promise<void>) => {
    setProblem("");
    work().catch((e: unknown) => setProblem(messageOf(e)));
  };
  const load = async () => {
    const [reach, held] = await Promise.all([api.phoneAddresses(), api.tokens()]);
    setAddresses(reach.addresses);
    setAddress((now) => now || (reach.addresses[0] ?? ""));
    setTokens(held.tokens);
  };
  useEffect(() => attempt(load), []);

  const make = (e: FormEvent) => {
    e.preventDefault();
    attempt(async () => setMade(await api.phoneCode(name.trim(), address)));
  };
  const revoke = (token: string) => {
    if (confirm(`End the token "${token}"? Whatever uses it is signed out at once.`)) attempt(() => api.revokeToken(token).then(load));
  };

  return (
    <>
      <p className="dim">The phone app holds a token of its own, never your owner token. You can end it here at any time.</p>
      {problem && <p className="notice" role="alert">{problem}</p>}
      {addresses?.length === 0 && <p className="notice">{NO_ADDRESS}</p>}
      {addresses !== null && addresses.length > 0 && (
        <form className="card" onSubmit={make}>
          <label>
            Address
            <select className="field" value={address} onChange={(e) => setAddress(e.target.value)}>
              {addresses.map((one) => <option key={one}>{one}</option>)}
            </select>
          </label>
          <label>
            Name (optional)
            <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="phone" maxLength={64} />
          </label>
          <button type="submit" className="primary">Make a code</button>
        </form>
      )}
      {made && <PhoneCodeView made={made} />}
      {tokens.length > 0 && (
        <>
          <h3>Tokens in use</h3>
          {tokens.map((token) => (
            <div key={token.name} className="card">
              <b>{token.name}</b>
              <p className="dim">Since {token.createdAt.slice(0, 10)}</p>
              <button className="danger" onClick={() => revoke(token.name)}>End</button>
            </div>
          ))}
        </>
      )}
    </>
  );
}
