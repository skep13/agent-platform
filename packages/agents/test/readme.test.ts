import { expect, it } from "vitest";
import { runReadmeExample } from "../../registry/test/plain-script.js";

it("runs the README example in a plain script, with no core installed", async () => {
  const { printed, promised, installed } = await runReadmeExample("agents");
  expect(printed).toBe(promised);
  expect(installed).toEqual(["agents", "registry"]);
}, 30_000);
