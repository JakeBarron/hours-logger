// Node does not read .env files on its own, and nothing in this project did
// either — a key sitting in local.env silently never reached process.env, and
// the demo just said "no key" forever.
//
// Every name people actually reach for is honoured, because the failure mode
// of guessing wrong is indistinguishable from having no key at all. All three
// are git-ignored; later files win on duplicate keys.

import process from "node:process";

const ENV_FILES = [".env", ".env.local", "local.env"];

export function loadEnvFiles(): void {
  for (const file of ENV_FILES) {
    try {
      process.loadEnvFile(file);
    } catch (error) {
      // Absent is the normal case. Anything else — a malformed file, bad
      // permissions — should be loud rather than look like "no key".
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
