import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pause } from "../trials/trial.mjs";
import { answerTo } from "../trials/stand-in-model.mjs";

const TURN_MS = 1100;

export const SHOP = "tea-shop";
export const OLD_FILE = "src/old-prices.js";
export const CART = "src/cart.js";
export const SECRET = { name: "shop-key", value: "made-up-7Hq2-value-x94Kd", program: "shop-stock", env: "SHOP_KEY" };
export const CART_JOB = "Sale prices are wrong. Fix it, add a test, and remove old-prices.js.";
export const STOCK_JOB = "Look up today's stock and tell me which teas run low.";

const OLD_LINE = "    sum += price(tea) * bags - sale;";
const NEW_LINE = "    sum += price(tea) * bags * (1 - sale);";
const NEW_TEST = 'test("takes the sale off as a share", () => {\n  const tea = "sencha";\n  const lines = [{ tea, bags: 2, sale: 0.25 }];\n  assert.equal(total(lines), 12);\n});\n';

const FILES = {
  "package.json": `${JSON.stringify({ name: SHOP, private: true, type: "module", scripts: { test: "node --test" } }, null, 2)}\n`,
  "README.md": "# Tea shop\n\nA made-up shop. A `sale` of 0.25 takes a quarter off.\n",
  "src/prices.js": "const PRICES = { sencha: 8, jasmine: 6, assam: 5 };\n\nexport const price = (tea) => PRICES[tea];\n",
  [OLD_FILE]: "export const PRICES = { sencha: 7, jasmine: 5 };\n",
  [CART]: `import { price } from "./prices.js";\n\nexport function total(lines) {\n  let sum = 0;\n  for (const line of lines) {\n    const { tea, bags, sale = 0 } = line;\n${OLD_LINE}\n  }\n  return sum;\n}\n`,
  "test/cart.test.js": 'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { total } from "../src/cart.js";\n\ntest("adds up the teas", () => {\n  assert.equal(total([{ tea: "sencha", bags: 1 }, { tea: "assam", bags: 2 }]), 18);\n});\n',
};

export function writeShop(folder) {
  for (const [name, text] of Object.entries(FILES)) {
    const file = join(folder, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

export function writeStockProgram(folder) {
  mkdirSync(folder);
  writeFileSync(join(folder, SECRET.program), `#!/bin/sh\ntest -n "$${SECRET.env}" || exit 1\nprintf 'sencha   2400 g\\njasmine   150 g\\nassam     900 g\\n'\n`, { mode: 0o755 });
}

const STEPS = ["Find where the sale is taken off", "Fix it and add a test", "Remove the old price file", "Run the tests"];
const steps = (done) => ({ name: "todo_write", args: { items: STEPS.map((text, i) => ({ text, status: i < done ? "done" : i === done ? "doing" : "pending" })) } });
const use = (name, args) => ({ name, args });
const runTests = use("run_command", { command: "node --test" });

const SCRIPTS = [
  {
    request: CART_JOB,
    turns: [
      { says: "I will look at how the sale is taken off first, then fix it and test it.", uses: [steps(0)] },
      { uses: [use("read_file", { path: CART })] },
      { uses: [use("read_file", { path: "test/cart.test.js" }), steps(1)] },
      { uses: [use("edit_file", { path: CART, old_text: OLD_LINE, new_text: NEW_LINE })] },
      { uses: [use("write_file", { path: "test/sale.test.js", content: `import assert from "node:assert/strict";\nimport test from "node:test";\nimport { total } from "../src/cart.js";\n\n${NEW_TEST}` }), steps(2)] },
      { uses: [use("run_command", { command: `rm ${OLD_FILE}` })] },
      { uses: [steps(3), runTests] },
      { uses: [steps(4)] },
      { says: "The sale was taken off as money, so 0.25 took 25 cents off. It is a share of the price, so now it takes a quarter off.\n\nI added a test for it and removed the old price file. Both tests pass." },
    ],
  },
  {
    request: STOCK_JOB,
    turns: [
      { uses: [use("run_with_secret", { secret: SECRET.name, command: `${SECRET.program} --today` })] },
      { says: "**Jasmine runs low:** 150 g are left.\n\nSencha (2400 g) and assam (900 g) are fine." },
    ],
  },
];

const textOf = ({ content }) => (typeof content === "string" ? content : "");
const callOf = ({ name, args }, id) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });

export async function followScript(asked) {
  const { messages = [], tools = [] } = asked;
  const from = tools.length ? messages.findIndex((message) => message.role === "user" && SCRIPTS.some(({ request }) => textOf(message).includes(request))) : -1;
  if (from === -1) return answerTo(asked);
  const { turns } = SCRIPTS.find(({ request }) => textOf(messages[from]).includes(request));
  const at = messages.slice(from).filter(({ role }) => role === "assistant").length;
  const { says = "", uses = [] } = turns[Math.min(at, turns.length - 1)];
  await pause(TURN_MS);
  return { content: says, ...(uses.length ? { tool_calls: uses.map((one, i) => callOf(one, `call-${at}-${i}`)) } : {}) };
}
