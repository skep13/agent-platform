import { expect, it, vi } from "vitest";
import { inOrder } from "../src/in-order";

it("keeps keys in order however long each takes, and sends fast typing together", async () => {
  const got: string[] = [];
  const failed: unknown[] = [];
  const send = inOrder(async (b) => {
    await new Promise((r) => setTimeout(r, got.length ? 1 : 15));
    if (b.key === "bad") throw new Error("no");
    got.push(String(b.text ?? b.key));
  }, (e) => failed.push(e));
  for (const text of ["h", "e", "y"]) send({ type: "type", text });
  send({ type: "key", key: "bad" });
  send({ type: "key", key: "Return" });
  send({ type: "type", text: "ok" });
  await vi.waitFor(() => expect(got).toEqual(["h", "ey", "Return", "ok"]), 5_000);
  expect(failed).toHaveLength(1);
});
