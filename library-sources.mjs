import { fileURLToPath } from "node:url";

const LIBRARIES = ["registry", "router", "agents"];

export const librarySources = Object.fromEntries(
  LIBRARIES.map((name) => [`@agent-platform/${name}`, fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url))]),
);
