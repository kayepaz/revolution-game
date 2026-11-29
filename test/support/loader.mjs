// Node module hooks for the compiled Worker code (see register.mjs).
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const STUB = new URL("./cloudflare-workers.mjs", import.meta.url).href;
const BUILD = "/build/test-dist/";

export async function resolve(specifier, context, next) {
  if (specifier === "cloudflare:workers") return { url: STUB, shortCircuit: true };
  // `import x from "./auth"` → ./auth.js, as the bundler would.
  if ((specifier.startsWith("./") || specifier.startsWith("../")) && !/\.[cm]?[jt]s$|\.json$/.test(specifier) && context.parentURL) {
    const js = new URL(specifier + ".js", context.parentURL);
    if (existsSync(fileURLToPath(js))) return { url: js.href, shortCircuit: true };
  }
  if (specifier.endsWith(".json") && context.parentURL) {
    let url = new URL(specifier, context.parentURL);
    // JSON isn't copied into the build: read it from the repo.
    if (!existsSync(fileURLToPath(url))) url = pathToFileURL(fileURLToPath(url).replace(BUILD, "/"));
    return { url: url.href, shortCircuit: true, importAttributes: {} };
  }
  return next(specifier, context);
}

export async function load(url, context, next) {
  if (url.endsWith(".json")) {
    return { format: "module", source: `export default ${readFileSync(fileURLToPath(url), "utf8")};`, shortCircuit: true };
  }
  return next(url, context);
}
