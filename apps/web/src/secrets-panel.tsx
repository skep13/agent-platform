import { useCallback, useEffect, useState } from "react";
import { call } from "./chat-lib";

export interface StoredSecret {
  name: string;
  createdAt: string;
  hosts: string[];
  header: string;
  programs: string[];
  env: string | null;
  projects: string[];
  jobs: string[];
  tokens: boolean;
  changed?: { program: string; path: string; what: string }[];
}

export interface SecretFields {
  name: string;
  value: string;
  hosts: string;
  header: string;
  programs: string;
  env: string;
  projects: string;
  jobs: string;
  tokens: boolean;
  trustPrograms: boolean;
}

export interface SecretsState {
  secrets: StoredSecret[];
  canStore: boolean;
  problem: string | null;
  fields: SecretFields;
  failure: string;
  busy: boolean;
}

interface SecretsActions {
  change: (next: Partial<SecretFields>) => void;
  save: () => void;
  edit: (secret: StoredSecret) => void;
  remove: (name: string) => void;
}

interface SecretsList {
  secrets: StoredSecret[];
  canStore: boolean;
  problem: string | null;
}

const DEFAULT_HEADER = "Authorization: Bearer {secret}";
export const NO_FIELDS: SecretFields = { name: "", value: "", hosts: "", header: DEFAULT_HEADER, programs: "", env: "", projects: "", jobs: "", tokens: false, trustPrograms: false };
const LISTS = ["hosts", "programs", "projects", "jobs"] as const;
const TEXTS: { key: "hosts" | "header" | "projects" | "jobs" | "programs" | "env"; label: string; example: string }[] = [
  { key: "hosts", label: "Hosts it may be sent to", example: "api.example.com" },
  { key: "header", label: "Header that carries it", example: DEFAULT_HEADER },
  { key: "projects", label: "Projects that may use it", example: "shop" },
  { key: "jobs", label: "Single chats, tasks or scheduled jobs that may use it (ids)", example: "" },
  { key: "programs", label: "Programs that may be handed it", example: "gh" },
  { key: "env", label: "Variable those programs read it from", example: "GH_TOKEN" },
];

const listOf = (text: string): string[] => text.split(",").map((item) => item.trim()).filter(Boolean);

export function secretBody({ name: _name, value, header, env, tokens, trustPrograms, ...lists }: SecretFields): Record<string, unknown> {
  return { value, ...Object.fromEntries(LISTS.map((key) => [key, listOf(lists[key])])), ...(header.trim() ? { header: header.trim() } : {}), ...(env.trim() ? { env: env.trim() } : {}), tokens, ...(trustPrograms ? { trustPrograms } : {}) };
}

export const fieldsOf = (secret: StoredSecret): SecretFields => ({ name: secret.name, value: "", header: secret.header, env: secret.env ?? "", tokens: secret.tokens, trustPrograms: false, hosts: secret.hosts.join(", "), programs: secret.programs.join(", "), projects: secret.projects.join(", "), jobs: secret.jobs.join(", ") });

function useOf({ hosts, programs, env, projects, jobs, tokens }: StoredSecret): string {
  const where = [...(hosts.length ? [`Sent to ${hosts.join(", ")}.`] : []), ...(programs.length ? [`Handed to ${programs.join(", ")} as ${env}.`] : [])];
  const who = [...(projects.length ? [`projects ${projects.join(", ")}`] : []), ...(jobs.length ? [`jobs ${jobs.join(", ")}`] : [])];
  return `${where.join(" ")} Used by ${who.join(" and ") || "nobody yet"}${tokens ? ", named tokens too" : ""}.`;
}

export function SecretsForm({ state, change, save, edit, remove }: { state: SecretsState } & SecretsActions) {
  const { secrets, canStore, problem, fields, failure, busy } = state;
  return (
    <div className="secrets">
      <p className="dim">The agent never sees a secret, only its name. The value is added outside its sandbox, and you are asked each time. It cannot be shown again after you save it.</p>
      {problem && <p className="notice" role="alert">{problem}</p>}
      <ul>
        {secrets.map((secret) => (
          <li key={secret.name}>
            <div>
              <b>{secret.name}</b>
              <small>{useOf(secret)}</small>
              {(secret.changed ?? []).map(({ program, path, what }) => (
                <small key={path} role="alert">{program} ({path}) changed: {what}. It gets nothing until you look at it and save the secret again.</small>
              ))}
            </div>
            <button type="button" onClick={() => edit(secret)} disabled={busy}>Change</button>
            <button type="button" className="danger" onClick={() => remove(secret.name)} disabled={busy}>Remove</button>
          </li>
        ))}
      </ul>
      {canStore && (
        <form autoComplete="off" onSubmit={(e) => (e.preventDefault(), save())}>
          <label>
            Name <input value={fields.name} placeholder="github" onChange={(e) => change({ name: e.target.value })} required />
          </label>
          <label>
            Value, needed again for every change
            <input type="password" autoComplete="new-password" spellCheck={false} value={fields.value} onChange={(e) => change({ value: e.target.value })} required />
          </label>
          {TEXTS.map(({ key, label, example }) => (
            <label key={key}>
              {label} <input value={fields[key]} placeholder={example} onChange={(e) => change({ [key]: e.target.value })} />
            </label>
          ))}
          <label className="secrets-tokens">
            <input type="checkbox" checked={fields.tokens} onChange={(e) => change({ tokens: e.target.checked })} /> Also where a named token took part
          </label>
          {fields.programs.trim() && (
            <label className="secrets-tokens">
              <input type="checkbox" checked={fields.trustPrograms} onChange={(e) => change({ trustPrograms: e.target.checked })} /> I know these programs print no environment, change no text for an agent and start no other program
            </label>
          )}
          {failure && <p className="notice" role="alert">{failure}</p>}
          <button type="submit" disabled={busy}>Save</button>
        </form>
      )}
    </div>
  );
}

export function Secrets() {
  const [listed, setListed] = useState<SecretsList>({ secrets: [], canStore: false, problem: null });
  const [fields, setFields] = useState<SecretFields>(NO_FIELDS);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => call<SecretsList>("/api/secrets").then(setListed), []);
  const attempt = useCallback((action: () => Promise<unknown>) => {
    setBusy(true);
    setFailure("");
    void action()
      .catch((e: Error) => setFailure(e.message))
      .finally(() => setBusy(false));
  }, []);
  useEffect(() => attempt(load), [attempt, load]);
  const pathOf = (name: string) => `/api/secrets/${encodeURIComponent(name.trim())}`;

  const save = () => {
    const body = secretBody(fields);
    setFields((now) => ({ ...now, value: "" }));
    attempt(() => call(pathOf(fields.name), body, "PUT").then(() => setFields(NO_FIELDS)).then(load));
  };
  const remove = (name: string) => {
    if (window.confirm(`Remove the secret ${name}? Nothing can use it after that.`)) attempt(() => call(pathOf(name), undefined, "DELETE").then(load));
  };
  return <SecretsForm state={{ ...listed, fields, failure, busy }} change={(next) => setFields((now) => ({ ...now, ...next }))} save={save} edit={(secret) => setFields(fieldsOf(secret))} remove={remove} />;
}
