import { createRequire } from "node:module";

// package.json sits one level above both src/ and dist/. It ships with this code, so its shape is
// known and the cast of require()'s `any` is safe.
export const VERSION: string = (createRequire(import.meta.url)("../package.json") as { version: string }).version;

const numbers = (version: string): number[] => version.split(/[.+-]/, 3).map((part) => Number.parseInt(part, 10) || 0);

/** Whether `version` is a later release than `than`. Pre-release tags are ignored. */
export function isNewer(version: string, than: string = VERSION): boolean {
  const [a, b] = [numbers(version), numbers(than)];
  for (let i = 0; i < 3; i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}
