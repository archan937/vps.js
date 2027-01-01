import type { Command } from "../lib/command.js";
import { log } from "../lib/logger.js";
import {
  sshExec,
  sshExecQuiet,
  sshExecStdout,
  filterMOTDFromOutput,
} from "../lib/ssh.js";
import {
  getComposeHome,
  hasService,
  toSSHOptions,
  updateProject,
  writeCompose,
} from "../lib/compose.js";
import { keepSecrets } from "../lib/secrets.js";
import type {
  DockerComposeConfig,
  DockerComposeService,
} from "../lib/types.js";
import yaml from "yaml";

/**
 * Get Bun service configuration as an object
 */
async function getBunService(
  projectName: string,
  alias: string,
  composeHome: string,
  config: { vpsHost: string; vpsUser: string }
): Promise<DockerComposeService> {
  const appDir = `${composeHome}/${projectName}/apps/${alias}`;
  const user = await sshExecStdout(
    'echo "$(id -u):$(id -g)"',
    toSSHOptions(config)
  );

  return {
    image: "oven/bun:1",
    container_name: alias,
    userns_mode: "host",
    user: filterMOTDFromOutput(user),
    cap_drop: ["ALL"],
    security_opt: ["no-new-privileges:true"],
    init: true,
    working_dir: "/app",
    volumes: [`${appDir}:/app`],
    command: [
      "sh",
      "-c",
      "bun install --frozen-lockfile && exec bun run start",
    ],
    networks: ["default"],
    restart: "unless-stopped",
    environment: {
      NODE_ENV: "production",
      HOME: "/tmp",
    },
  };
}

interface Addition {
  services: Record<string, DockerComposeService>;
  volumes: string[];
  secrets: string[];
}

const toSecretName = (alias: string, name: string): string =>
  `${alias.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_${name}`;

const listSecretNames = (alias: string): [string, string] => [
  toSecretName(alias, "ROOT_PASSWORD"),
  toSecretName(alias, "PASSWORD"),
];

const toUmamiDatabase = (alias: string): string => `${alias}-db`;

function getUmamiServices(alias: string): Addition {
  const database = toUmamiDatabase(alias);
  const secret = toSecretName(alias, "SECRET");
  const password = toSecretName(database, "PASSWORD");
  const health = { interval: "10s", timeout: "5s", retries: 5 };

  return {
    services: {
      [alias]: {
        image: "ghcr.io/umami-software/umami:3",
        container_name: alias,
        init: true,
        cap_drop: ["ALL"],
        security_opt: ["no-new-privileges:true"],
        environment: {
          DATABASE_URL: `postgresql://umami:\${${password}}@${database}:5432/umami`,
          APP_SECRET: `\${${secret}}`,
          SALT_ROTATION: "day",
          PRIVATE_MODE: "1",
        },
        depends_on: { [database]: { condition: "service_healthy" } },
        networks: ["default"],
        restart: "unless-stopped",
        healthcheck: {
          test: ["CMD", "curl", "-f", "http://localhost:3000/api/heartbeat"],
          ...health,
        },
      },
      [database]: {
        image: "postgres:18-alpine",
        container_name: database,
        security_opt: ["no-new-privileges:true"],
        environment: {
          POSTGRES_DB: "umami",
          POSTGRES_USER: "umami",
          POSTGRES_PASSWORD: `\${${password}}`,
        },
        volumes: [`${database}_data:/var/lib/postgresql`],
        networks: ["default"],
        restart: "unless-stopped",
        healthcheck: {
          test: ["CMD", "pg_isready", "-U", "umami", "-d", "umami"],
          ...health,
        },
      },
    },
    volumes: [`${database}_data`],
    secrets: [secret, password],
  };
}

/**
 * Get MySQL service configuration as an object
 */
function getMysqlService(alias: string): DockerComposeService {
  const dbName = `${alias}_db`;
  const user = `${alias}_user`;
  const [rootPassword, password] = listSecretNames(alias);

  return {
    image: "mysql:8.4",
    container_name: alias,
    environment: {
      MYSQL_ROOT_PASSWORD: `\${${rootPassword}}`,
      MYSQL_DATABASE: dbName,
      MYSQL_USER: user,
      MYSQL_PASSWORD: `\${${password}}`,
    },
    volumes: [`${alias}_data:/var/lib/mysql`],
    networks: ["default"],
    restart: "unless-stopped",
    ports: ["127.0.0.1:3306:3306"],
    healthcheck: {
      test: ["CMD", "mysqladmin", "ping", "-h", "localhost"],
      interval: "10s",
      timeout: "5s",
      retries: 5,
    },
  };
}

/**
 * Initialize a new docker-compose project
 */
async function initProject(
  projectName: string,
  config: { vpsHost: string; vpsUser: string }
): Promise<void> {
  const composeHome = await getComposeHome(config);
  const projectDir = `${composeHome}/${projectName}`;

  // Check if directory exists on VPS
  const dirExists = await sshExecQuiet(
    `[ -d "${projectDir}" ]`,
    toSSHOptions(config)
  );

  if (dirExists.success) {
    log.warn(`Project directory already exists on VPS: ${projectDir}`);
    process.exit(1);
  }

  log.info(`Initializing docker-compose project on VPS: ${projectName}`);

  // Create directory
  await sshExec(`mkdir -p "${projectDir}"`, toSSHOptions(config));

  // Build docker-compose object
  const composeConfig: DockerComposeConfig = {
    services: {},
    networks: {
      default: {
        name: `${projectName}_network`,
      },
    },
  };

  await writeCompose(projectName, composeConfig, config);

  log.ok(`Project initialized on VPS at: ${projectDir}`);
  log.info(
    "You can now add services using: vps add <type> <service>"
  );
}

/**
 * Add a service to a docker-compose project
 */
async function addService(
  projectName: string,
  serviceType: string,
  alias: string,
  config: { vpsHost: string; vpsUser: string }
): Promise<void> {
  const composeHome = await getComposeHome(config);
  const projectDir = `${composeHome}/${projectName}`;
  const composeFile = `${projectDir}/docker-compose.yml`;

  // Check if project exists
  const dirExists = await sshExecQuiet(
    `[ -d "${projectDir}" ]`,
    toSSHOptions(config)
  );

  if (!dirExists.success) {
    log.error(`Project directory does not exist on VPS: ${projectDir}`);
    log.info("Initialize it first with: vps init");
    process.exit(1);
  }

  const fileExists = await sshExecQuiet(

    `[ -f "${composeFile}" ]`,

    toSSHOptions(config)

  );

  if (!fileExists.success) {
    log.error(`docker-compose.yml not found on VPS: ${composeFile}`);
    process.exit(1);
  }

  // Download compose file
  const composeContent = await sshExecStdout(
    `cat "${composeFile}"`,
    toSSHOptions(config)
  );

  // Parse YAML to object
  let composeConfig: DockerComposeConfig;
  try {
    composeConfig = yaml.parse(composeContent) as DockerComposeConfig;
    if (!composeConfig || typeof composeConfig !== "object") {
      throw new Error("Invalid docker-compose.yml structure");
    }
  } catch (error) {
    log.error(
      `Failed to parse docker-compose.yml: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    process.exit(1);
  }

  // Ensure services object exists
  if (!composeConfig.services) {
    composeConfig.services = {};
  }

  const serviceTypeLower = serviceType.toLowerCase();
  const names =
    serviceTypeLower === "umami" ? [alias, toUmamiDatabase(alias)] : [alias];
  const taken = names.find((name) => hasService(composeConfig, name));
  if (taken !== undefined) {
    log.warn(`Service '${taken}' already exists in docker-compose.yml`);
    process.exit(1);
  }

  log.info(
    `Adding ${serviceType} service '${alias}' to project '${projectName}' on VPS`
  );

  let addition: Addition;

  if (serviceTypeLower === "bun") {
    const appDir = `${composeHome}/${projectName}/apps/${alias}`;
    await sshExec(`mkdir -p "${appDir}"`, toSSHOptions(config));
    log.info(`Created app directory on VPS: ${appDir}`);
    const service = await getBunService(
      projectName,
      alias,
      composeHome,
      config
    );
    addition = { services: { [alias]: service }, volumes: [], secrets: [] };
  } else if (serviceTypeLower === "mysql") {
    addition = {
      services: { [alias]: getMysqlService(alias) },
      volumes: [`${alias}_data`],
      secrets: listSecretNames(alias),
    };
  } else if (serviceTypeLower === "umami") {
    addition = getUmamiServices(alias);
  } else {
    log.error(`Unknown service type: ${serviceType}`);
    log.info("Supported types: bun, mysql, umami");
    process.exit(1);
  }

  Object.assign(composeConfig.services, addition.services);

  // Ensure volumes section exists
  if (!composeConfig.volumes) {
    composeConfig.volumes = {};
  }

  // Ensure all existing volumes are empty objects, not null
  for (const volumeName in composeConfig.volumes) {
    if (
      composeConfig.volumes[volumeName] === null ||
      composeConfig.volumes[volumeName] === undefined
    ) {
      composeConfig.volumes[volumeName] = {};
    }
  }

  for (const volume of addition.volumes) {
    composeConfig.volumes[volume] = {};
  }

  // Ensure networks section exists
  if (!composeConfig.networks) {
    composeConfig.networks = {
      default: {
        name: `${projectName}_network`,
      },
    };
  }

  // Create backup
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, -5);
  const backupFile = `${projectDir}/compose-backups/docker-compose.${timestamp}.yml`;
  await sshExecStdout(
    `umask 077 && mkdir -p "${projectDir}/compose-backups" && cat "${composeFile}" > "${backupFile}"`,
    toSSHOptions(config)
  );
  log.info(`Backup created on VPS at: ${backupFile}`);

  await writeCompose(projectName, composeConfig, config);

  log.ok(`Service '${alias}' added successfully on VPS`);
  log.info(`Review and customize on VPS: ${composeFile}`);

  if (addition.secrets.length > 0) {
    await keepSecrets(projectName, addition.secrets, config);
    log.info(`Its passwords are in: ${projectDir}/.env`);
  }
}

/**
 * Execute a command in a container
 */
async function execProject(
  projectName: string,
  alias: string,
  command: string,
  config: { vpsHost: string; vpsUser: string }
): Promise<void> {
  const composeHome = await getComposeHome(config);
  const projectDir = `${composeHome}/${projectName}`;
  const composeFile = `${projectDir}/docker-compose.yml`;

  // Check if project exists
  const dirExists = await sshExecQuiet(
    `[ -d "${projectDir}" ]`,
    toSSHOptions(config)
  );

  if (!dirExists.success) {
    log.error(`Project directory does not exist on VPS: ${projectDir}`);
    log.info("Initialize it first with: vps init");
    process.exit(1);
  }

  const fileExists = await sshExecQuiet(

    `[ -f "${composeFile}" ]`,

    toSSHOptions(config)

  );

  if (!fileExists.success) {
    log.error(`docker-compose.yml not found on VPS: ${composeFile}`);
    process.exit(1);
  }

  // Check if container is running
  const containerRunning = await sshExecQuiet(
    `cd "${projectDir}" && docker compose ps -q ${alias} | grep -q .`,
    toSSHOptions(config)
  );

  if (!containerRunning.success) {
    log.error(`Container '${alias}' is not running`);
    log.info("Start it first with: vps up");
    process.exit(1);
  }

  log.info(
    `Executing command in container '${alias}' of project '${projectName}'`
  );

  // Execute command
  const result = await sshExec(
    `cd "${projectDir}" && docker compose exec -T ${alias} ${command}`,
    toSSHOptions(config)
  );

  if (result.stdout) {
    log.raw(result.stdout);
  }
  if (result.stderr) {
    log.raw(result.stderr);
  }

  // Exit with the same code as the command
  if (!result.success) {
    process.exit(result.exitCode ?? 1);
  }
}

/**
 * Restart a docker-compose project, or one service of it
 */
async function restartProject(
  projectName: string,
  serviceName: string | undefined,
  config: { vpsHost: string; vpsUser: string }
): Promise<void> {
  const composeHome = await getComposeHome(config);
  const projectDir = `${composeHome}/${projectName}`;
  const composeFile = `${projectDir}/docker-compose.yml`;

  // Check if project exists
  const dirExists = await sshExecQuiet(
    `[ -d "${projectDir}" ]`,
    toSSHOptions(config)
  );

  if (!dirExists.success) {
    log.error(`Project directory does not exist on VPS: ${projectDir}`);
    log.info("Initialize it first with: vps init");
    process.exit(1);
  }

  const fileExists = await sshExecQuiet(

    `[ -f "${composeFile}" ]`,

    toSSHOptions(config)

  );

  if (!fileExists.success) {
    log.error(`docker-compose.yml not found on VPS: ${composeFile}`);
    process.exit(1);
  }

  const name =
    serviceName === undefined
      ? `project '${projectName}'`
      : `service '${serviceName}'`;

  log.info(
    serviceName === undefined
      ? `Restarting docker-compose project '${projectName}' on VPS`
      : `Restarting service '${serviceName}' in project '${projectName}' on VPS`
  );

  const result = await sshExec(

    `cd "${projectDir}" && docker compose restart ${serviceName ?? ""}`,

    toSSHOptions(config)

  );

  if (result.stdout) {
    log.raw(result.stdout);
  }
  if (result.stderr) {
    log.raw(result.stderr);
  }

  if (!result.success) {
    log.error(`Failed to restart ${name}`);
    process.exit(1);
  }

  log.ok(`${name[0]?.toUpperCase()}${name.slice(1)} restarted successfully`);
}

/**
 * Start a docker-compose project
 */
async function upProject(
  projectName: string,
  config: { vpsHost: string; vpsUser: string }
): Promise<void> {
  const composeHome = await getComposeHome(config);
  const projectDir = `${composeHome}/${projectName}`;
  const composeFile = `${projectDir}/docker-compose.yml`;

  // Check if project exists
  const dirExists = await sshExecQuiet(
    `[ -d "${projectDir}" ]`,
    toSSHOptions(config)
  );

  if (!dirExists.success) {
    log.error(`Project directory does not exist on VPS: ${projectDir}`);
    log.info("Initialize it first with: vps init");
    process.exit(1);
  }

  const fileExists = await sshExecQuiet(

    `[ -f "${composeFile}" ]`,

    toSSHOptions(config)

  );

  if (!fileExists.success) {
    log.error(`docker-compose.yml not found on VPS: ${composeFile}`);
    process.exit(1);
  }

  log.info(`Starting docker-compose project '${projectName}' on VPS`);

  const result = await sshExec(

    `cd "${projectDir}" && docker compose up -d`,

    toSSHOptions(config)

  );

  if (result.stdout) {
    log.raw(result.stdout);
  }
  if (result.stderr) {
    log.raw(result.stderr);
  }

  if (!result.success) {
    log.error(`Failed to start project '${projectName}'`);
    process.exit(1);
  }

  log.ok(`Project '${projectName}' started successfully`);
}

/**
 * Stop a docker-compose project
 */
async function downProject(
  projectName: string,
  config: { vpsHost: string; vpsUser: string }
): Promise<void> {
  const composeHome = await getComposeHome(config);
  const projectDir = `${composeHome}/${projectName}`;
  const composeFile = `${projectDir}/docker-compose.yml`;

  // Check if project exists
  const dirExists = await sshExecQuiet(
    `[ -d "${projectDir}" ]`,
    toSSHOptions(config)
  );

  if (!dirExists.success) {
    log.error(`Project directory does not exist on VPS: ${projectDir}`);
    log.info("Initialize it first with: vps init");
    process.exit(1);
  }

  const fileExists = await sshExecQuiet(

    `[ -f "${composeFile}" ]`,

    toSSHOptions(config)

  );

  if (!fileExists.success) {
    log.error(`docker-compose.yml not found on VPS: ${composeFile}`);
    process.exit(1);
  }

  log.info(`Stopping docker-compose project '${projectName}' on VPS`);
  log.info('Note: Volumes will persist and can be reused on next "up"');

  const result = await sshExec(

    `cd "${projectDir}" && docker compose down`,

    toSSHOptions(config)

  );

  if (result.stdout) {
    log.raw(result.stdout);
  }
  if (result.stderr) {
    log.raw(result.stderr);
  }

  if (!result.success) {
    log.error(`Failed to stop project '${projectName}'`);
    process.exit(1);
  }

  log.ok(`Project '${projectName}' stopped successfully`);
}

/**
 * Start a specific service in a docker-compose project
 */
async function startService(
  projectName: string,
  serviceName: string,
  config: { vpsHost: string; vpsUser: string }
): Promise<void> {
  const composeHome = await getComposeHome(config);
  const projectDir = `${composeHome}/${projectName}`;
  const composeFile = `${projectDir}/docker-compose.yml`;

  // Check if project exists
  const dirExists = await sshExecQuiet(
    `[ -d "${projectDir}" ]`,
    toSSHOptions(config)
  );

  if (!dirExists.success) {
    log.error(`Project directory does not exist on VPS: ${projectDir}`);
    log.info("Initialize it first with: vps init");
    process.exit(1);
  }

  const fileExists = await sshExecQuiet(

    `[ -f "${composeFile}" ]`,

    toSSHOptions(config)

  );

  if (!fileExists.success) {
    log.error(`docker-compose.yml not found on VPS: ${composeFile}`);
    process.exit(1);
  }

  log.info(
    `Starting service '${serviceName}' in project '${projectName}' on VPS`
  );

  const result = await sshExec(
    `cd "${projectDir}" && docker compose start ${serviceName}`,
    toSSHOptions(config)
  );

  if (result.stdout) {
    log.raw(result.stdout);
  }
  if (result.stderr) {
    log.raw(result.stderr);
  }

  if (!result.success) {
    log.error(`Failed to start service '${serviceName}'`);
    process.exit(1);
  }

  log.ok(`Service '${serviceName}' started successfully`);
}

/**
 * Stop a specific service in a docker-compose project
 */
async function stopService(
  projectName: string,
  serviceName: string,
  config: { vpsHost: string; vpsUser: string }
): Promise<void> {
  const composeHome = await getComposeHome(config);
  const projectDir = `${composeHome}/${projectName}`;
  const composeFile = `${projectDir}/docker-compose.yml`;

  // Check if project exists
  const dirExists = await sshExecQuiet(
    `[ -d "${projectDir}" ]`,
    toSSHOptions(config)
  );

  if (!dirExists.success) {
    log.error(`Project directory does not exist on VPS: ${projectDir}`);
    log.info("Initialize it first with: vps init");
    process.exit(1);
  }

  const fileExists = await sshExecQuiet(

    `[ -f "${composeFile}" ]`,

    toSSHOptions(config)

  );

  if (!fileExists.success) {
    log.error(`docker-compose.yml not found on VPS: ${composeFile}`);
    process.exit(1);
  }

  log.info(
    `Stopping service '${serviceName}' in project '${projectName}' on VPS`
  );

  const result = await sshExec(
    `cd "${projectDir}" && docker compose stop ${serviceName}`,
    toSSHOptions(config)
  );

  if (result.stdout) {
    log.raw(result.stdout);
  }
  if (result.stderr) {
    log.raw(result.stderr);
  }

  if (!result.success) {
    log.error(`Failed to stop service '${serviceName}'`);
    process.exit(1);
  }

  log.ok(`Service '${serviceName}' stopped successfully`);
}

export const composeCommands: Command[] = [
  {
    usage: "init",
    about: "Make the project on the VPS",
    run: (_, project) => initProject(project.name, project),
  },
  {
    usage: "add <type> <service>",
    about: "Add a service of the type bun, mysql or umami",
    run: ([type = "", service = ""], project) =>
      addService(project.name, type, service, project),
  },
  {
    usage: "up",
    about: "Start the project",
    run: (_, project) => upProject(project.name, project),
  },
  {
    usage: "down",
    about: "Stop the project and keep its data",
    run: (_, project) => downProject(project.name, project),
  },
  {
    usage: "restart [service]",
    about: "Restart the project, or one service of it",
    run: ([service], project) =>
      restartProject(project.name, service, project),
  },
  {
    usage: "update",
    about: "Fetch security updates for what is running",
    run: (_, project) => updateProject(project.name, project),
  },
  {
    usage: "start <service>",
    about: "Start one service",
    run: ([service = ""], project) =>
      startService(project.name, service, project),
  },
  {
    usage: "stop <service>",
    about: "Stop one service",
    run: ([service = ""], project) =>
      stopService(project.name, service, project),
  },
  {
    usage: "exec <service> <command>...",
    about: "Run a command in a service",
    run: ([service = "", ...command], project) =>
      execProject(project.name, service, command.join(" "), project),
  },
];
