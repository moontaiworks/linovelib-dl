import { homedir } from "node:os";
import { join } from "node:path";

const APP = "linovelib-dl";

/**
 * The cache root: `LINOVELIB_DL_CACHE_DIR` when set, otherwise the platform's
 * user cache directory.
 */
export function defaultCacheDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const override = env.LINOVELIB_DL_CACHE_DIR;
  if (override) {
    return override;
  }

  if (platform === "win32") {
    return join(
      env.LOCALAPPDATA ?? join(home, "AppData", "Local"),
      APP,
      "Cache",
    );
  }
  if (platform === "darwin") {
    return join(home, "Library", "Caches", APP);
  }
  return join(env.XDG_CACHE_HOME || join(home, ".cache"), APP);
}
