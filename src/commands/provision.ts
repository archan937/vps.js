import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { $ } from "bun";
import type { Command } from "../lib/command.js";
import type { Vps } from "../lib/compose.js";
import { log } from "../lib/logger.js";
import type { Project } from "../lib/project.js";

const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/i;
const TIMEZONE = /^[\w+-]+(\/[\w+-]+)*$/;
const IDENTITY = /^identityfile (.+)$/gm;
const SCRIPT = join(import.meta.dir, "provision-remote.sh");

const readOptions = (args: string[]) => {
  const { hostname = "", timezone = "" } = parseArgs({
    args,
    options: {
      hostname: { type: "string" },
      timezone: { type: "string" },
    },
  }).values;
  if (!HOSTNAME.test(hostname)) {
    throw new Error(`Not a hostname: ${hostname}`);
  }
  if (!TIMEZONE.test(timezone)) {
    throw new Error(`Not a timezone: ${timezone}`);
  }
  return { hostname, timezone };
};

const findKey = async ({ vpsHost, vpsUser }: Vps): Promise<string> => {
  const settings = await $`ssh -G ${vpsUser}@${vpsHost}`.quiet().text();
  const key = [...settings.matchAll(IDENTITY)]
    .map(([, file = ""]) => `${file.replace(/^~(?=\/)/, homedir())}.pub`)
    .find((file) => existsSync(file));
  if (key === undefined) {
    throw new Error(
      `SSH has no key for ${vpsHost} on this computer. Make one with: ssh-keygen -t ed25519`
    );
  }
  return key;
};

const provision = async (
  args: string[],
  project: Project
): Promise<void> => {
  const { hostname, timezone } = readOptions(args);
  const { vpsHost, vpsUser } = project;
  const key = await findKey(project);
  const root = `root@${vpsHost}`;

  log.info(`Copying your SSH key ${key} to ${root}...`);
  const copy = Bun.spawn(
    ["ssh-copy-id", "-o", "ForwardAgent=no", "-i", key, root],
    { stdin: "inherit", stdout: "inherit", stderr: "inherit" }
  );
  if ((await copy.exited) !== 0) {
    throw new Error("Failed to copy SSH key to root");
  }

  log.info("Executing provisioning script on VPS...");
  const setUp = Bun.spawn(
    [
      "ssh",
      "-a",
      root,
      `VPS_USER=${vpsUser} VPS_HOSTNAME=${hostname} VPS_TIMEZONE=${timezone} bash -s`,
    ],
    { stdin: Bun.file(SCRIPT), stdout: "inherit", stderr: "inherit" }
  );
  if ((await setUp.exited) !== 0) {
    throw new Error("Provisioning failed");
  }
};

export const provisionCommands: Command[] = [
  {
    usage: "provision --hostname <name> --timezone <zone>",
    about: "Set up and secure a new VPS",
    run: provision,
  },
];
