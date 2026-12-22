// The guide (guide/guide.md): reading it and finding the answer to a question. No imports: the build puts
// findAnswers into Annex's help page too, so both give the same answers.

export interface GuideEntry { id: string; topic: string; title: string; also: string; body: string }

export function parseGuide(markdown: string): GuideEntry[] {
  const entries: GuideEntry[] = [];
  let topic = "";
  for (const part of markdown.replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?-->/g, "").split(/^(?=###? )/m)) {
    const [head = "", ...rest] = part.split("\n");
    if (head.startsWith("## ")) topic = head.slice(3).trim();
    if (!head.startsWith("### ")) continue;
    const title = head.slice(4).trim();
    const also = rest[0]?.startsWith("Also:") ? rest.shift()!.slice(5).trim() : "";
    entries.push({ id: title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), topic, title, also, body: rest.join("\n").trim() });
  }
  return entries;
}

/** The entries that best answer a question, best first; none when nothing fits. */
export function findAnswers<T extends { title: string; also: string; body: string }>(entries: T[], question: string, most = 3): T[] {
  const skip = new Set("a about am an and any are as at be been but by can could did do does for from get got had has have help how i if in into is it its just let like me my need no not of on or our please so some that the their them then there these thing they this through to up us use using want was we what when where which who why will with would you your annex oriel".split(" "));
  const words = (text: string): string[] => (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((w) => w.length > 1 && !skip.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w).replace(/(.)\1$/, "$1").replace(/e$/, ""));
  const asked = [...new Set(words(question))];
  const read = entries.map((entry) => ({ entry, title: new Set(words(entry.title)), also: new Set(words(entry.also)), body: new Set(words(entry.body)) }));
  const scored = read.map((r) => {
    let score = 0;
    for (const w of asked) {
      const seen = read.filter((o) => o.title.has(w) || o.also.has(w) || o.body.has(w)).length;
      const weight = r.title.has(w) ? 4 : r.also.has(w) ? 3 : r.body.has(w) ? 1 : 0;
      if (weight) score += weight * Math.log(1 + entries.length / seen);
    }
    // "Oriel" and "Annex" are in most entries, so they only settle which of two good answers comes first.
    for (const name of ["annex", "oriel"]) if (score && question.toLowerCase().includes(name) && r.entry.title.toLowerCase().includes(name)) score += 3;
    return { entry: r.entry, score };
  }).sort((a, b) => b.score - a.score);
  const best = scored[0]?.score ?? 0;
  return best < 5 ? [] : scored.filter((s) => s.score >= Math.max(5, best * 0.5)).slice(0, most).map((s) => s.entry);
}
