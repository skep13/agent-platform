import { expect, it } from "vitest";
import { runReadmeExample } from "./plain-script.js";

it("runs the README example in a plain script, with no core installed", async () => {
  const { printed, promised, installed } = await runReadmeExample("registry");
  expect(printed).toBe(promised);
  expect(installed).toEqual(["registry"]);
}, 30_000);
