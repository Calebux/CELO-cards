// Local portrait integration: public sign-in config, no production backend
// credentials. Never loads treasury keys or the production Redis into Next.
import fs from "node:fs";
import { spawn } from "node:child_process";
import { parse } from "dotenv";

const env = { ...process.env };
const publicConfig = {};
for (const name of [".env", ".env.development", ".env.local", ".env.development.local"]) {
  if (!fs.existsSync(name)) continue;
  for (const [key, value] of Object.entries(parse(fs.readFileSync(name)))) {
    env[key] = ""; // Explicit empties prevent Next from reloading private values.
    if (key.startsWith("NEXT_PUBLIC_")) publicConfig[key] = value;
  }
}
// Also clear credentials inherited from the shell.
for (const key of Object.keys(env)) {
  if (/PRIVATE_KEY|SECRET|TOKEN|REDIS|API_KEY|PASSWORD/.test(key) && !key.startsWith("NEXT_PUBLIC_")) env[key] = "";
}
Object.assign(env, publicConfig);
env.UPSTASH_REDIS_REST_URL = "";
env.UPSTASH_REDIS_REST_TOKEN = "";
env.ENABLE_RANKED_SPONSORSHIP = "false";
const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "0.0.0.0", "--port", "3001"], { stdio: "inherit", env });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", code => process.exit(code ?? 1));
