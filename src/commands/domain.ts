#!/usr/bin/env bun
import {
  addSite,
  connectService,
  listSites,
  removeSite,
  startCaddy,
} from "../lib/caddy.js";
import { readCompose, type Vps } from "../lib/compose.js";
import { loadAndValidateVPSConfig } from "../lib/config.js";
import { log } from "../lib/logger.js";

const ADDRESS = /^(https?):\/\/((?:[a-z0-9-]+\.)+[a-z]{2,})$/;
const EMAIL = /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/;
const TARGET = /^([a-z0-9][\w-]*):(\d{1,5})$/i;

const USAGE = `Usage: bin/domain <command> [arguments]

Environment Variables:
  VPS_HOST          VPS hostname or IP (required)
  VPS_USER          VPS username (required)

Commands:
  add <project> <alias>:<port> <address> [email]
                                 Lead a domain to a container, with a
                                 certificate of Let's Encrypt for https
  list                           List the domains
  remove <domain>                Remove a domain

Examples:
  bin/domain add myapp app:3000 https://myapp.com me@myapp.com
  bin/domain list
  bin/domain remove myapp.com`;

const add = async (
  [project = "", target = "", address = "", email]: string[],
  vps: Vps
): Promise<void> => {
  const [, service] = target.match(TARGET) ?? [];
  if (service === undefined) {
    throw new Error(
      `Not a service with its port, such as app:3000: ${target}`
    );
  }
  const [, scheme, domain] = address.match(ADDRESS) ?? [];
  if (scheme === undefined || domain === undefined) {
    throw new Error(`Not a web address: ${address}`);
  }
  if (email !== undefined && !EMAIL.test(email)) {
    throw new Error(`Not an email address: ${email}`);
  }
  const { services } = await readCompose(project, vps);
  if (services?.[service] === undefined) {
    throw new Error(`Project ${project} has no service ${service}`);
  }
  const taken = (await listSites(vps)).find((site) => site.domain === domain);
  if (taken !== undefined && taken.target !== target) {
    throw new Error(
      `${domain} already leads to ${taken.target}, remove it first`
    );
  }

  await startCaddy(vps);
  await connectService(project, service, vps);
  await addSite({ scheme, domain, target, email }, vps);
  log.ok(`${address} now leads to ${target}`);
};

const list = async (_: string[], vps: Vps): Promise<void> => {
  const sites = await listSites(vps);
  if (sites.length === 0) {
    log.info("No domains yet");
  }
  sites.forEach(({ scheme, domain, target }) => {
    log.raw(`${scheme}://${domain} -> ${target}`);
  });
};

const remove = async ([domain = ""]: string[], vps: Vps): Promise<void> => {
  const sites = await listSites(vps);
  if (!sites.some((site) => site.domain === domain)) {
    throw new Error(`${domain} is not a domain of this VPS`);
  }
  await removeSite(domain, vps);
  log.ok(`${domain} is removed`);
};

const COMMANDS = new Map([
  ["add", { run: add, needs: 3 }],
  ["list", { run: list, needs: 0 }],
  ["remove", { run: remove, needs: 1 }],
]);

const runDomain = async (): Promise<void> => {
  const [name = "", ...args] = process.argv.slice(2);
  const command = COMMANDS.get(name);
  if (command === undefined || args.length < command.needs) {
    log.raw(USAGE);
    process.exit(1);
  }
  await command.run(args, await loadAndValidateVPSConfig());
};

runDomain().catch((error: unknown) => {
  log.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
