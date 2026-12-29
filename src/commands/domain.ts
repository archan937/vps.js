import {
  addSite,
  CADDY,
  connectService,
  listSites,
  removeSite,
  startCaddy,
} from "../lib/caddy.js";
import type { Command } from "../lib/command.js";
import { hasService, readCompose, updateProject } from "../lib/compose.js";
import { log } from "../lib/logger.js";
import type { Project } from "../lib/project.js";

const ADDRESS = /^(https?):\/\/((?:[a-z0-9-]+\.)+[a-z]{2,})$/;
const EMAIL = /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/;
const TARGET = /^([a-z0-9][\w-]*):(\d{1,5})$/i;

const add = async (
  [target = "", address = "", email]: string[],
  project: Project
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
  if (!hasService(await readCompose(project.name, project), service)) {
    throw new Error(`Project ${project.name} has no service ${service}`);
  }
  const taken = (await listSites(project)).find((site) => site.domain === domain);
  if (taken !== undefined && taken.target !== target) {
    throw new Error(
      `${domain} already leads to ${taken.target}, remove it first`
    );
  }

  await startCaddy(project);
  await connectService(project.name, service, project);
  await addSite({ scheme, domain, target, email }, project);
  log.ok(`${address} now leads to ${target}`);
};

const list = async (_: string[], project: Project): Promise<void> => {
  const sites = await listSites(project);
  if (sites.length === 0) {
    log.info("No domains yet");
  }
  sites.forEach(({ scheme, domain, target }) => {
    log.raw(`${scheme}://${domain} -> ${target}`);
  });
};

const remove = async ([domain = ""]: string[], project: Project): Promise<void> => {
  const sites = await listSites(project);
  if (!sites.some((site) => site.domain === domain)) {
    throw new Error(`${domain} is not a domain of this VPS`);
  }
  await removeSite(domain, project);
  log.ok(`${domain} is removed`);
};

export const domainCommands: Command[] = [
  {
    usage: "domain add <service:port> <address> [email]",
    about: "Lead a domain to a service, with a certificate for https",
    run: add,
  },
  { usage: "domain list", about: "List the domains of the VPS", run: list },
  { usage: "domain remove <domain>", about: "Remove a domain", run: remove },
  {
    usage: "domain update",
    about: "Fetch security updates for Caddy, the web server",
    run: (_, project) => updateProject(CADDY, project),
  },
];
