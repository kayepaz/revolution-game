// Lets Node run the TypeScript build (build/test-dist) the way the Worker runtime would:
// extensionless imports, JSON imports, and the `cloudflare:workers` module.
import { register } from "node:module";
register("./loader.mjs", import.meta.url);
