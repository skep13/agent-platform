import { cpSync } from "node:fs";

cpSync(new URL("../src/eval-data", import.meta.url), new URL("../dist/eval-data", import.meta.url), { recursive: true });
