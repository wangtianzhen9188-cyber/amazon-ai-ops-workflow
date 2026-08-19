import path from "node:path";
import { fileURLToPath } from "node:url";

const serverDir = path.dirname(fileURLToPath(import.meta.url));

export const projectRoot = path.resolve(serverDir, "..");

const configuredDataRoot = process.env.TOKENLINK_DATA_DIR?.trim();

export const dataRoot = configuredDataRoot
  ? path.isAbsolute(configuredDataRoot)
    ? path.normalize(configuredDataRoot)
    : path.resolve(projectRoot, configuredDataRoot)
  : path.join(projectRoot, "data");

export const distRoot = path.join(projectRoot, "dist");

export function resolveDataPath(...segments: string[]) {
  return path.join(dataRoot, ...segments);
}
