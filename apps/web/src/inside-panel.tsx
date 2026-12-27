import { useEffect, useState, type ReactNode } from "react";
import { call } from "./chat-lib";
import type { SettingsPanel } from "./settings-panel";

interface Written {
  name: string;
  path: string;
  text: string;
}

interface Inside {
  told: string;
  servers: { id: string; address: string; key: "saved" | "missing" | "none"; models?: string[] }[];
  projects: { name: string; path: string; instructions: Written[] }[];
  accounts: Written[];
  connectors: { name: string; command: string; asks: boolean; tools: string[] }[];
  keys: { name: string; saved: string }[];
  machines: string[];
  home: string;
  settings: string;
}

const KEY = { saved: "Key saved", missing: "Its key is missing", none: "No key needed" };

const Text = ({ title, text }: { title: string; text: string }) => (
  <details>
    <summary>{title}</summary>
    <pre>{text}</pre>
  </details>
);

function Part({ title, hint, empty, children }: { title: string; hint: string; empty?: string | false; children?: ReactNode }) {
  return (
    <section>
      <h3>{title}</h3>
      <p className="dim">{hint}</p>
      {empty ? <p>{empty}</p> : children}
    </section>
  );
}

/** Everything the agent is told and uses, so nothing about it is only in a file. */
export function InsidePanel({ open, fail }: { open: (panel: SettingsPanel) => void; fail: (e: unknown) => void }) {
  const [data, setData] = useState<Inside | null>(null);
  useEffect(() => void call<Inside>("/api/inside").then(setData, fail), [fail]);
  if (!data) return null;
  return (
    <div className="inside">
      <Part title="What each chat starts with" hint="Word for word, before you type anything. It comes from your profile, its memory and the names of its skills.">
        <Text title="Read it" text={data.told} />
        <div className="actions">
          <button onClick={() => open("you")}>Change your profile</button>
          <button onClick={() => open("memory")}>Change its memory</button>
          <button onClick={() => open("skills")}>Open its skills</button>
        </div>
      </Part>
      <Part title="Projects" hint="Folders it can work on in Code, with the instructions each one brings." empty={!data.projects.length && "None yet. In Code, open a folder to add one."}>
        {data.projects.map((p) => (
          <div key={p.path} className="card">
            <b>{p.name}</b>
            <p className="dim">{p.path}</p>
            {p.instructions.map((file) => <Text key={file.path} title={file.name} text={file.text} />)}
          </div>
        ))}
      </Part>
      <Part title="Instructions Claude and ChatGPT add" hint="Their own programs read these in every chat on this computer, not only here." empty={!data.accounts.length && "None."}>
        {data.accounts.map((file) => <Text key={file.path} title={file.path} text={file.text} />)}
      </Part>
      <Part title="Model servers" hint="Where models that aren't Claude or ChatGPT run." empty={!data.servers.length && "None yet."}>
        {data.servers.map((s) => (
          <div key={s.id} className="card">
            <b>{s.id}</b>
            <p className="dim">{[s.address, KEY[s.key], s.models && `Only ${s.models.join(", ")}`].filter(Boolean).join(" · ")}</p>
          </div>
        ))}
        <div className="actions"><button onClick={() => open("models")}>Open models</button></div>
      </Part>
      <Part title="Connectors" hint="Other programs whose tools it can use. Those you set up in Claude or ChatGPT are not listed: they come with that account." empty={!data.connectors.length && "None."}>
        {data.connectors.map((s) => (
          <div key={s.name} className="card">
            <b>{s.name}</b>
            <p className="dim">{s.tools.length ? s.tools.join(", ") : "Not running"}. {s.asks ? "Asks you each time." : "Doesn't ask you."}</p>
          </div>
        ))}
      </Part>
      <Part title="Machines it can reach" hint="Names in your SSH settings. It uses your keys, and asks unless the chat is on Auto." empty={!data.machines.length && "None are named in your SSH settings."}>
        <p>{data.machines.join(", ")}</p>
      </Part>
      <Part title="Keys on this computer" hint="Only the names. What is in them is never shown, here or to a model." empty={!data.keys.length && "None."}>
        <ul>{data.keys.map((k) => <li key={k.name}>{k.name} <span className="dim">saved {new Date(k.saved).toLocaleDateString()}</span></li>)}</ul>
      </Part>
      <Part title="Where it is kept" hint="Copy this folder to back everything up. It has your keys in it, so keep the copy somewhere safe.">
        <p>{data.home}</p>
        {data.settings && <p className="dim">Settings: {data.settings}</p>}
      </Part>
    </div>
  );
}
