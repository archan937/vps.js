import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "../lib/command.js";
import { getProjectDir, hasService, readCompose, toSSHOptions } from "../lib/compose.js";
import { log } from "../lib/logger.js";
import type { Project } from "../lib/project.js";
import { sshExecStdout, sshUpload } from "../lib/ssh.js";

const PATH = /^(?!\.{1,2}(\/|$))[\w@.-]+(\/(?!\.{1,2}(\/|$))[\w@.-]+)*$/;

const checkPaths = (folder: string, paths: string[]): void => {
  for (const path of paths) {
    if (!PATH.test(path)) {
      throw new Error(`Not a path inside the project: ${path}`);
    }
    const parent = paths.find((other) => path.startsWith(`${other}/`));
    if (parent !== undefined) {
      throw new Error(`${path} is already part of ${parent}`);
    }
    if (!existsSync(join(folder, path))) {
      throw new Error(`There is no ${path} in this project`);
    }
    if (realpathSync(join(folder, path)) !== join(realpathSync(folder), path)) {
      throw new Error(`${path} leads to another place`);
    }
  }
};

const toReplacement = (path: string): string =>
  `mkdir -p "$(dirname "$app/${path}")" "$(dirname "$upload/old/${path}")"
if [ -e "$app/${path}" ]; then mv "$app/${path}" "$upload/old/${path}"; fi
mv "$upload/new/${path}" "$app/${path}"`;

const uploadService = async (
  service: string,
  paths: string[],
  project: Project
): Promise<void> => {
  const apps = `${await getProjectDir(project.name, project)}/apps`;
  const start = `set -e
app="${apps}/${service}"
upload="${apps}/.upload-${service}"`;

  await sshUpload(
    project.folder,
    paths,
    `${start}
rm -rf "$upload"
mkdir -p "$upload/new"
tar -xzf - -C "$upload/new"`,
    toSSHOptions(project)
  );
  await sshExecStdout(
    [start, ...paths.map(toReplacement), 'rm -rf "$upload"'].join("\n"),
    toSSHOptions(project)
  );
  log.ok(`Uploaded to ${service}: ${paths.join(", ")}`);
};

const upload = async (_: string[], project: Project): Promise<void> => {
  const uploads = Object.entries(project.upload);
  if (uploads.every(([, paths]) => paths.length === 0)) {
    throw new Error(".vps names nothing to upload");
  }
  uploads.forEach(([, paths]) => checkPaths(project.folder, paths));
  const compose = await readCompose(project.name, project);
  const missing = uploads.find(([service]) => !hasService(compose, service));
  if (missing !== undefined) {
    throw new Error(`Project ${project.name} has no service ${missing[0]}`);
  }
  for (const [service, paths] of uploads) {
    await uploadService(service, paths, project);
  }
};

export const uploadCommands: Command[] = [
  {
    usage: "upload",
    about: "Send what you built, as named in .vps",
    run: upload,
  },
];
