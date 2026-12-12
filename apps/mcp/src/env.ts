import { config } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

// load the repo-root .env (docker sets env directly, which wins)
config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../.env") });
