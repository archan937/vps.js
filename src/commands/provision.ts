import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Command } from "../lib/command.js";
import { log } from "../lib/logger.js";
import type { Project } from "../lib/project.js";

const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/i;
const TIMEZONE = /^[\w+-]+(\/[\w+-]+)*$/;
const SCRIPT = join(import.meta.dir, "provision-remote.sh");

const readOptions = (args: string[]) => {
  const { hostname = "", timezone = "", key = "" } = parseArgs({
    args,
    options: {
      hostname: { type: "string" },
      timezone: { type: "string" },
      key: { type: "string" },
    },
  }).values;
  if (!HOSTNAME.test(hostname)) {
    throw new Error(`Not a hostname: ${hostname}`);
  }
  if (!TIMEZONE.test(timezone)) {
    throw new Error(`Not a timezone: ${timezone}`);
  }
  if (!existsSync(key)) {
    throw new Error(`There is no key ${key}`);
  }
  if (!key.endsWith(".pub")) {
    throw new Error(`Not a public key: ${key}`);
  }
  return { hostname, timezone, key };
};

const provision = async (
  args: string[],
  { vpsHost, vpsUser }: Project
): Promise<void> => {
  const { hostname, timezone, key } = readOptions(args);
  const root = `root@${vpsHost}`;

  log.info(`Copying your SSH key to ${root}...`);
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
    usage: "provision --hostname <name> --timezone <zone> --key <file>",
    about: "Set up and secure a new VPS",
    run: provision,
  },
];
