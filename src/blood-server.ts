/**
 * The experimental MCP server written in Blood (see blood/), which `init --experimental-blood` sets up instead
 * of this package's Node one. It's a program for one platform, so the package carries one for each, and `init`
 * copies the right one to a place that stays: npx may delete or replace its own copy of the package.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "./version.js";

/** Like Node's os.homedir() on POSIX ($HOME first); Bun's ignores runtime changes to HOME. */
export function homeDir(): string {
  return (process.platform !== "win32" && process.env.HOME) || os.homedir();
}

/** Why it can't be used here. */
export class BloodServerError extends Error {}

const FILE_NAME = "synapse-mcp";
/** One folder per platform, next to dist/, which every build empties. The release workflow fills it; tests use their own. */
const bundledDir = (): string => process.env.SYNAPSE_NATIVE_DIR ?? fileURLToPath(new URL("../native", import.meta.url));

export const bloodServerFile = (): string => path.join(homeDir(), ".synapse", "bin", FILE_NAME);

/** Copies the server for this platform into place, and returns where it is. Nothing changes if it doesn't run here. */
export function installBloodServer(): string {
  const platform = `${process.platform}-${process.arch}`;
  const source = path.join(bundledDir(), platform, FILE_NAME);
  if (!existsSync(source)) {
    throw new BloodServerError(`the experimental server isn't available for ${platform} in this copy of Synapse. Run init without --experimental-blood.`);
  }
  const file = bloodServerFile();
  mkdirSync(path.dirname(file), { recursive: true });
  // A new file under the old name, never new bytes in the old file: an agent may be running it, and macOS
  // kills a program whose file no longer matches its signature.
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    copyFileSync(source, tmp);
    chmodSync(tmp, 0o755);
    const { status, stdout, stderr, error } = spawnSync(tmp, ["--version"], { encoding: "utf-8", timeout: 10_000 });
    if (status !== 0 || stdout.trim() !== VERSION) {
      const why = error?.message ?? (stderr.trim() || `--version gave "${stdout.trim()}", not ${VERSION}`);
      throw new BloodServerError(`the experimental server doesn't run on this computer (${why}). Nothing was changed. Run init without --experimental-blood.`);
    }
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
  return file;
}
