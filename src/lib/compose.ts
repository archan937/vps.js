import yaml from "yaml";
import {
  sshExecQuiet,
  sshExecStdout,
  filterMOTDFromOutput,
} from "./ssh.js";
import { log } from "./logger.js";
import type { DockerComposeConfig, SSHOptions } from "./types.js";

export interface Vps {
  vpsHost: string;
  vpsUser: string;
}

const NAME = /^[a-z0-9][\w-]*$/i;
const UPDATE_SECONDS = 120;

export const hasService = (
  { services }: DockerComposeConfig,
  service: string
): boolean => Object.hasOwn(services ?? {}, service);

export const isName = (name: string): boolean => NAME.test(name);

export const toSSHOptions = ({ vpsHost, vpsUser }: Vps): SSHOptions => ({
  host: vpsHost,
  user: vpsUser,
});

// Cache for remote HOME directory
let composeHomeCache: string | null = null;

/**
 * Get remote HOME directory (cached after first call)
 */
export async function getComposeHome(config: {
  vpsHost: string;
  vpsUser: string;
}): Promise<string> {
  if (!composeHomeCache) {
    const result = await sshExecStdout("echo $HOME", toSSHOptions(config));
    composeHomeCache = filterMOTDFromOutput(result);
  }
  return composeHomeCache;
}

/**
 * Add this helper to prepare the config for YAML output with inline arrays
 */
function prepareConfigForYaml(
  config: DockerComposeConfig
): DockerComposeConfig {
  // Deep clone to avoid mutating original
  const prepared = JSON.parse(JSON.stringify(config)) as DockerComposeConfig;

  // Recursively process services to mark arrays for inline formatting
  if (prepared.services) {
    for (const serviceName in prepared.services) {
      const service = prepared.services[serviceName];
      if (service) {
        // Ensure command is an array (already is, but ensure it's marked)
        if (service.command && Array.isArray(service.command)) {
          // Keep as array - yaml.stringify will handle it
        }
        // Ensure healthcheck.test is an array
        if (
          service.healthcheck?.test &&
          Array.isArray(service.healthcheck.test)
        ) {
          // Keep as array
        }
      }
    }
  }

  // Ensure all volumes are empty objects
  if (prepared.volumes) {
    for (const volumeName in prepared.volumes) {
      if (
        prepared.volumes[volumeName] === null ||
        prepared.volumes[volumeName] === undefined
      ) {
        prepared.volumes[volumeName] = {};
      }
    }
  }

  return prepared;
}

function toComposeYaml(composeConfig: DockerComposeConfig): string {
  const preparedConfig = prepareConfigForYaml(composeConfig);

  // Convert to YAML - use custom formatting
  let composeContent = yaml.stringify(preparedConfig, {
    indent: 2,
    lineWidth: 0,
    minContentWidth: 0,
    simpleKeys: false,
    defaultStringType: "QUOTE_DOUBLE",
    defaultKeyType: "PLAIN",
  });

  // Post-process to make command and healthcheck.test arrays inline
  // This is the ONLY string manipulation we need - just for formatting preference
  composeContent = composeContent.replace(
    /^(\s+command:\s*\n)((?:\s+- [^\n]+\n)+)/gm,
    (match, before, items) => {
      const itemLines = items
        .split("\n")
        .filter((l: string) => l.trim().startsWith("-"))
        .map((l: string) => {
          let item = l.trim().substring(1).trim();
          if (item.startsWith('"') && item.endsWith('"')) return item;
          if (item.includes(" ") || item.includes(":")) return `"${item}"`;
          return item;
        });
      const indent = before.match(/(\s+)command:/)?.[1] || "      ";
      return `${indent}command: [${itemLines.join(", ")}]\n`;
    }
  );

  composeContent = composeContent.replace(
    /^(\s+healthcheck:\s*\n(?:\s+[^\s:]+:[^\n]*\n)*)\s+test:\s*\n((?:\s+- [^\n]+\n)+)/gm,
    (match, before, items) => {
      const itemLines = items
        .split("\n")
        .filter((l: string) => l.trim().startsWith("-"))
        .map((l: string) => {
          let item = l.trim().substring(1).trim();
          if (item.startsWith('"') && item.endsWith('"')) return item;
          if (item.includes(" ") || item.includes(":")) return `"${item}"`;
          return item;
        });
      return `${before}      test: [${itemLines.join(", ")}]\n`;
    }
  );

  // Ensure volumes are {} not null
  composeContent = composeContent.replace(/^(\s+\w+):\s*null\s*$/gm, "$1:");

  // Remove empty object syntax (: {}) and replace with just colon
  composeContent = composeContent.replace(/^(\s+\w+):\s*\{\}\s*$/gm, "$1:");

  // Add blank lines between services (only in services section, not volumes/networks)
  const lines = composeContent.split("\n");
  let inServicesSection = false;
  let firstService = true;
  const processedLines = lines.map((line, index) => {
    if (line.trim() === "services:") {
      inServicesSection = true;
      firstService = true;
      return line;
    }
    if (line.trim() === "volumes:" || line.trim() === "networks:") {
      inServicesSection = false;
      return line;
    }
    if (inServicesSection && /^  \w+:\s*$/.test(line)) {
      if (firstService) {
        firstService = false;
        return line;
      }
      return `\n${line}`;
    }
    return line;
  });
  composeContent = processedLines.join("\n");

  // Add blank lines between major sections
  composeContent = composeContent.replace(/^volumes:\s*$/gm, "\nvolumes:");
  composeContent = composeContent.replace(/^networks:\s*$/gm, "\nnetworks:");

  return composeContent;
}

export async function getProjectDir(project: string, vps: Vps): Promise<string> {
  if (!isName(project)) {
    throw new Error(`Not a project name: ${project}`);
  }
  return `${await getComposeHome(vps)}/${project}`;
}

export async function readCompose(
  project: string,
  vps: Vps
): Promise<DockerComposeConfig> {
  const file = `${await getProjectDir(project, vps)}/docker-compose.yml`;
  const options = toSSHOptions(vps);
  const { success } = await sshExecQuiet(`[ -f "${file}" ]`, options);
  if (!success) {
    throw new Error(`There is no project ${project} on the VPS`);
  }
  return yaml.parse(await sshExecStdout(`cat "${file}"`, options));
}

export async function writeCompose(
  project: string,
  composeConfig: DockerComposeConfig,
  vps: Vps
): Promise<void> {
  const folder = await getProjectDir(project, vps);
  await sshExecStdout(
    `mkdir -p "${folder}" && cat > "${folder}/docker-compose.yml"`,
    toSSHOptions(vps),
    toComposeYaml(composeConfig)
  );
}

/**
 * Fetch the newest versions of the images and restart what changed
 */
export async function updateProject(project: string, vps: Vps): Promise<void> {
  await readCompose(project, vps);
  const inProject = `cd "${await getProjectDir(project, vps)}" &&`;
  const running = await sshExecStdout(
    `${inProject} docker compose ps --services --status running`,
    toSSHOptions(vps)
  );
  if (running === "") {
    log.info(`Nothing of ${project} is running, so there is nothing to update`);
    return;
  }
  const services = running.split("\n").sort();
  const names = services.join(" ");
  await sshExecStdout(
    `${inProject} docker compose pull ${names} && docker compose up -d --wait --wait-timeout ${UPDATE_SECONDS} ${names}`,
    toSSHOptions(vps)
  );
  log.ok(`Up to date and running: ${services.join(", ")}`);
}
