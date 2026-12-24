import { useEffect, useState } from "react";
import { call } from "./chat-lib";

type Fail = (e: unknown) => void;
type Field = "name" | "callMe" | "work" | "style";
type You = Record<Field, string> & { limits: Record<Field, number> };

/** The profile picture is the first letter of the name. */
export const initialOf = (you: Pick<You, "name" | "callMe"> | null): string => [...(you?.callMe || you?.name || "")][0]?.toUpperCase() ?? "";

export function YouPanel({ fail, saved }: { fail: Fail; saved: (you: You) => void }) {
  const [you, setYou] = useState<You | null>(null);
  const [state, setState] = useState<"" | "changed" | "saved">("");
  useEffect(() => void call<You>("/api/you").then(setYou, fail), [fail]);
  if (!you) return null;
  const field = (id: Field, label: string, example: string, hint?: string) => {
    const props = { className: "field", value: you[id], maxLength: you.limits[id], placeholder: example, onChange: (e: { target: { value: string } }) => (setYou({ ...you, [id]: e.target.value }), setState("changed")) };
    return (
      <label>
        <b>{label}</b>
        {id === "style" ? <textarea rows={6} {...props} /> : <input autoComplete="off" {...props} />}
        {hint && <small>{hint}</small>}
      </label>
    );
  };
  const save = () => call<You>("/api/you", you, "PUT").then((now) => (setYou({ ...you, ...now }), saved({ ...you, ...now }), setState("saved")), fail);
  return (
    <form className="you-form" onSubmit={(e) => (e.preventDefault(), void save())}>
      {field("name", "Your name", "Sam Taylor")}
      {field("callMe", "What should it call you?", "Sam")}
      {field("work", "What do you do?", "Student, learning Python", "So answers are pitched right.")}
      {field("style", "How should it answer?", "Keep it short. Explain any technical words.", "It follows this in every chat.")}
      <p className="dim">Kept on this computer. It is sent with your chats to the model that answers them, so leave out anything you wouldn't tell that model.</p>
      <div className="actions">
        <button className="primary" disabled={state !== "changed"}>{state === "saved" ? "Saved" : "Save"}</button>
      </div>
    </form>
  );
}
