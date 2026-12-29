import type { Command } from "../lib/command.js";
import { log } from "../lib/logger.js";
import { sshExec, sshExecQuiet, sshExecStdout } from "../lib/ssh.js";
import { getComposeHome, toSSHOptions, type Vps } from "../lib/compose.js";
import { trustGitHub } from "../lib/github.js";
import type { SSHOptions } from "../lib/types.js";

const withKeys = (vps: Vps): SSHOptions => ({
  ...toSSHOptions(vps),
  agentForward: true,
});

/**
 * Get the app directory path for a project and alias
 */
async function getAppDir(
  projectName: string,
  alias: string,
  config: { vpsHost: string; vpsUser: string }
): Promise<string> {
  const composeHome = await getComposeHome(config);
  return `${composeHome}/${projectName}/apps/${alias}`;
}

/**
 * Ensure the app directory is a git repository
 */
async function ensureGitRepo(
  appDir: string,
  config: { vpsHost: string; vpsUser: string }
): Promise<void> {
  const gitExists = await sshExecQuiet(
    `[ -d "${appDir}/.git" ]`,
    toSSHOptions(config)
  );

  if (!gitExists.success) {
    log.error(`Not a git repository: ${appDir}`);
    log.info("Clone it first with: vps git clone <service> <url>");
    process.exit(1);
  }
}

/**
 * Clone a Git repository
 */
async function cloneRepo(
  projectName: string,
  alias: string,
  cloneUrl: string,
  config: { vpsHost: string; vpsUser: string }
): Promise<void> {
  const appDir = await getAppDir(projectName, alias, config);

  // Check if it's already a git repository
  const gitExists = await sshExecQuiet(
    `[ -d "${appDir}/.git" ]`,
    toSSHOptions(config)
  );

  if (gitExists.success) {
    log.warn(`Git repository already exists on VPS: ${appDir}`);
    log.info("If you want to re-clone, remove the directory first");
    process.exit(1);
  }

  // If directory exists but isn't a git repo, remove it
  const dirExists = await sshExecQuiet(
    `[ -d "${appDir}" ]`,
    toSSHOptions(config)
  );

  if (dirExists.success) {
    log.info(`Removing existing non-git directory: ${appDir}`);
    await sshExec(`rm -rf "${appDir}"`, toSSHOptions(config));
  }

  log.info(`Cloning repository into ${appDir} on VPS`);

  await trustGitHub(toSSHOptions(config));

  // Create parent directories and clone
  await sshExec(`mkdir -p "$(dirname "${appDir}")"`, toSSHOptions(config));

  await sshExecStdout(
    `git clone "${cloneUrl}" "${appDir}"`,
    withKeys(config)
  );

  log.ok(`Repository cloned successfully to: ${appDir}`);
}

/**
 * Pull latest changes from git repository
 */
async function pullRepo(
  projectName: string,
  alias: string,
  config: { vpsHost: string; vpsUser: string }
): Promise<void> {
  try {
    const appDir = await getAppDir(projectName, alias, config);
    await ensureGitRepo(appDir, config);

    log.info(`Pulling latest changes from ${appDir} on VPS`);

    await trustGitHub(toSSHOptions(config));
    const result = await sshExec(
      `cd "${appDir}" && git pull`,
      withKeys(config)
    );

    if (result.stdout) {
      log.raw(result.stdout);
    }
    if (result.stderr) {
      log.raw(result.stderr);
    }

    if (!result.success) {
      log.error(`Failed to pull from repository`);
      process.exit(1);
    }

    log.ok(`Repository pulled successfully`);
  } catch (error) {
    log.error(
      `Failed to pull from repository: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    process.exit(1);
  }
}

/**
 * List or show current branch
 */
async function branchRepo(
  projectName: string,
  alias: string,
  config: { vpsHost: string; vpsUser: string }
): Promise<void> {
  try {
    const appDir = await getAppDir(projectName, alias, config);
    await ensureGitRepo(appDir, config);

    log.info(`Getting branch information from ${appDir} on VPS`);

    const result = await sshExec(

      `cd "${appDir}" && git branch -a`,

      toSSHOptions(config)

    );

    if (result.stdout) {
      log.raw(result.stdout);
    }
    if (result.stderr) {
      log.raw(result.stderr);
    }

    if (!result.success) {
      log.error(`Failed to get branch information`);
      process.exit(1);
    }

    // Show current branch
    const currentBranchResult = await sshExecStdout(
      `cd "${appDir}" && git branch --show-current`,
      toSSHOptions(config)
    );

    if (currentBranchResult) {
      log.info(`Current branch: ${currentBranchResult.trim()}`);
    } else {
      log.warn("Could not determine current branch");
    }
  } catch (error) {
    log.error(
      `Failed to get branch information: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    process.exit(1);
  }
}

/**
 * Checkout a branch or commit
 */
async function checkoutRepo(
  projectName: string,
  alias: string,
  ref: string,
  config: { vpsHost: string; vpsUser: string }
): Promise<void> {
  const appDir = await getAppDir(projectName, alias, config);
  await ensureGitRepo(appDir, config);

  log.info(`Checking out ${ref} in ${appDir} on VPS`);

  // First, fetch to ensure we have the latest refs
  await trustGitHub(toSSHOptions(config));
  await sshExecStdout(`cd "${appDir}" && git fetch`, withKeys(config));

  const result = await sshExec(

    `cd "${appDir}" && git checkout "${ref}"`,

    toSSHOptions(config)

  );

  if (result.stdout) {
    log.raw(result.stdout);
  }
  if (result.stderr) {
    log.raw(result.stderr);
  }

  if (!result.success) {
    log.error(`Failed to checkout ${ref}`);
    process.exit(1);
  }

  log.ok(`Checked out ${ref} successfully`);
}

export const gitCommands: Command[] = [
  {
    usage: "git clone <service> <url>",
    about: "Clone a repository into a service",
    run: ([service = "", url = ""], project) =>
      cloneRepo(project.name, service, url, project),
  },
  {
    usage: "git pull <service>",
    about: "Pull the latest changes",
    run: ([service = ""], project) => pullRepo(project.name, service, project),
  },
  {
    usage: "git branch <service>",
    about: "List the branches",
    run: ([service = ""], project) =>
      branchRepo(project.name, service, project),
  },
  {
    usage: "git checkout <service> <ref>",
    about: "Check out a branch or commit",
    run: ([service = "", ref = ""], project) =>
      checkoutRepo(project.name, service, ref, project),
  },
];
