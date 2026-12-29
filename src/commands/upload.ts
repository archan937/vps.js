#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  getProjectDir,
  readCompose,
  toSSHOptions,
  type Vps,
} from "../lib/compose.js";
import { loadAndValidateVPSConfig } from "../lib/config.js";
import { log } from "../lib/logger.js";
import { sshExecStdout, sshUpload } from "../lib/ssh.js";

const PATH = /^(?!\.{1,2}(\/|$))[\w@.-]+(\/(?!\.{1,2}(\/|$))[\w@.-]+)*$/;

const USAGE = `Usage: bin/upload <project> <alias> <folder> <path>...

Environment Variables:
  VPS_HOST          VPS hostname or IP (required)
  VPS_USER          VPS username (required)

Puts what you built on this computer in the app on the VPS. <folder> is the
folder of the app on this computer, and every <path> in it replaces the same
path on the VPS.

Example:
  bin/upload myapp app ~/Sources/myapp dist`;

const checkPaths = (folder: string, paths: string[]): void => {
  for (const path of paths) {
    if (!PATH.test(path)) {
      throw new Error(`Not a path inside the app: ${path}`);
    }
    const parent = paths.find((other) => path.startsWith(`${other}/`));
    if (parent !== undefined) {
      throw new Error(`${path} is already part of ${parent}`);
    }
    if (!existsSync(join(folder, path))) {
      throw new Error(`There is no ${path} in ${folder}`);
    }
  }
};

const toReplacement = (path: string): string =>
  `mkdir -p "$(dirname "$app/${path}")" "$(dirname "$upload/old/${path}")"
if [ -e "$app/${path}" ]; then mv "$app/${path}" "$upload/old/${path}"; fi
mv "$upload/new/${path}" "$app/${path}"`;

const upload = async (
  [project = "", alias = "", folder = "", ...names]: string[],
  vps: Vps
): Promise<void> => {
  const paths = [...new Set(names)];
  checkPaths(folder, paths);
  const { services } = await readCompose(project, vps);
  if (services?.[alias] === undefined) {
    throw new Error(`Project ${project} has no service ${alias}`);
  }
  const apps = `${await getProjectDir(project, vps)}/apps`;
  const start = `set -e
app="${apps}/${alias}"
upload="${apps}/.upload-${alias}"`;

  await sshUpload(
    folder,
    paths,
    `${start}
rm -rf "$upload"
mkdir -p "$upload/new"
tar -xzf - -C "$upload/new"`,
    toSSHOptions(vps)
  );
  await sshExecStdout(
    [start, ...paths.map(toReplacement), 'rm -rf "$upload"'].join("\n"),
    toSSHOptions(vps)
  );
  log.ok(`Uploaded to ${project}/${alias}: ${paths.join(", ")}`);
};

const runUpload = async (): Promise<void> => {
  const args = process.argv.slice(2);
  if (args.length < 4) {
    log.raw(USAGE);
    process.exit(1);
  }
  await upload(args, await loadAndValidateVPSConfig());
};

runUpload().catch((error: unknown) => {
  log.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
