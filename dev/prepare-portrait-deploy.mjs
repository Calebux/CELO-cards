// Copy only application inputs. Local secrets, ops scripts, exports, promotional
// drafts, Git history and installed dependencies never enter the upload folder.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const production = process.argv.includes("--production");
const target = mkdtempSync(join(tmpdir(), production ? "action-order-production-" : "action-order-portrait-"));
for (const path of ["app", "public", "package.json", "package-lock.json", "tsconfig.json", "next-env.d.ts", "next.config.ts", "postcss.config.mjs", "proxy.ts"]) {
  cpSync(path, join(target, path), { recursive: true });
}
mkdirSync(join(target, ".vercel"));
cpSync(".vercel/project.json", join(target, ".vercel/project.json"));
// Production retains its scheduled jobs. Review deployments omit them.
const deploymentConfig = production ? JSON.parse(readFileSync("vercel.json", "utf8")) : {};
writeFileSync(join(target, "vercel.json"), JSON.stringify({ ...deploymentConfig, framework: "nextjs", buildCommand: "npm run build" }, null, 2) + "\n");
console.log(target);
