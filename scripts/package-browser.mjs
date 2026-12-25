import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

export function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: "inherit",
      ...options
    });

    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(new Error(`${command} ${args.join(" ")} failed with code ${code}`));
    });
    child.on("error", reject);
  });
}

// Packaging rebuilds the extension. Preserve the PR version through that rebuild.
export async function buildBrowser(target, version, args = process.argv.slice(2)) {
  const override = args.find((arg) => arg.startsWith("--version-override="));
  const name = target === "chrome" && args.find((arg) => arg.startsWith("--version-name="));
  const flags = [target === "firefox" && "--target=firefox", override, name].filter(Boolean);
  await run(process.execPath, [path.join(root, "scripts", "build.mjs"), ...flags]);
  return override?.split("=")[1] || version;
}
