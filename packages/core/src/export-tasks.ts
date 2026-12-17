import { resolve } from "node:path";
import { StorageError } from "./storage.js";
import { exportTasksToFile } from "./task-storage.js";

const dataDir = process.argv[2];
if (!dataDir) {
  console.error("usage: export-tasks <dataDir>");
  process.exit(1);
}
try {
  const done = exportTasksToFile(resolve(dataDir));
  console.log(`wrote ${done.count} tasks to ${done.file}; the database was moved to ${done.database}`);
} catch (e) {
  if (!(e instanceof StorageError)) throw e;
  console.error(`storage error: ${e.message.replace(/\s+/g, " ")}`);
  process.exit(1);
}
