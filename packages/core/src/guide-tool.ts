// How Oriel answers "how do I…": its own guide, read on this computer. Nothing is sent anywhere.
import { findAnswers, parseGuide } from "./guide.js";
import { GUIDE } from "./guide-text.js";
import type { RouteMount } from "./server.js";
import { ok, str, type Tool } from "./tools.js";

const entries = parseGuide(GUIDE);

export function guideTool(name = "Oriel"): Tool {
  return {
    spec: {
      name: "read_guide",
      description: `Look up how ${name} or Annex works. Use it whenever the owner asks how to use, set up, connect or fix ${name} itself or Annex, before answering: your own knowledge of them is out of date. Answer from what it returns, and say so if it isn't covered.`,
      parameters: { type: "object", properties: { question: { type: "string", description: "What the owner wants to know, in a few words." } }, required: ["question"] },
    },
    run(args) {
      const found = findAnswers(entries, str(args, "question"));
      return Promise.resolve(ok(found.length
        ? found.map((e) => `## ${e.title}\n${e.body}`).join("\n\n")
        : `The guide doesn't cover that. It has:\n${entries.map((e) => `- ${e.title}`).join("\n")}`));
    },
  };
}

/** The app is about Oriel: what the guide says of Annex is on Annex's own help page, and read_guide still finds it. */
const inApp = entries.filter((e) => e.topic === "Start with Oriel" && e.id !== "how-do-i-link-oriel-to-annex");

/** The guide for the Help page. With ?q= it returns only the answers to that question. */
export function guideRoutes(): RouteMount {
  return (app) => {
    app.get("/api/guide", (c) => {
      const q = c.req.query("q")?.trim().slice(0, 300);
      return c.json({ entries: (q ? findAnswers(inApp, q) : inApp).map(({ id, topic, title, body }) => ({ id, topic, title, body })) });
    });
  };
}
