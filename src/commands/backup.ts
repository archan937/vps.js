#!/usr/bin/env bun
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  getProjectDir,
  readCompose,
  toSSHOptions,
  type Vps,
} from "../lib/compose.js";
import { loadAndValidateVPSConfig } from "../lib/config.js";
import { log } from "../lib/logger.js";
import { sshDownload, sshExecQuiet, sshExecStdout } from "../lib/ssh.js";

const NIGHTLY = "15 3 * * *";

const USAGE = `Usage: bin/backup <command> [arguments]

Environment Variables:
  VPS_HOST          VPS hostname or IP (required)
  VPS_USER          VPS username (required)

Commands:
  create <project> <alias>             Back up a MySQL database now
  schedule <project> <alias>           Back it up every night
  list <project> <alias>               List its backups on the VPS
  download <project> <alias> <folder>  Download the newest backup
  restore <project> <alias> <backup>   Put a backup back

Examples:
  bin/backup schedule myapp db
  bin/backup download myapp db ~/Backups`;

const toScript = (alias: string): string => `#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
mkdir -p backups
backup="backups/${alias}-$(date -u +%Y-%m-%dT%H-%M-%SZ).sql.gz"
trap 'rm -f "$backup.part"' EXIT
docker compose exec -T ${alias} sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump --user=root --single-transaction --routines --triggers --events "$MYSQL_DATABASE"' < /dev/null | gzip > "$backup.part"
mv "$backup.part" "$backup"
basename "$backup"
`;

interface Database {
  alias: string;
  name: string;
  folder: string;
  script: string;
  vps: Vps;
}

const findDatabase = async (
  [project = "", alias = ""]: string[],
  vps: Vps
): Promise<Database> => {
  const { services } = await readCompose(project, vps);
  if (!services?.[alias]?.image?.startsWith("mysql:")) {
    throw new Error(`${alias} is not a MySQL service of ${project}`);
  }
  const folder = await getProjectDir(project, vps);
  const script = `${folder}/backup-${alias}.sh`;
  return { alias, name: `${project}/${alias}`, folder, script, vps };
};

const writeScript = async ({ alias, script, vps }: Database): Promise<void> => {
  await sshExecStdout(
    `cat > "${script}" && chmod 700 "${script}"`,
    toSSHOptions(vps),
    toScript(alias)
  );
};

const listBackups = async ({
  alias,
  folder,
  vps,
}: Database): Promise<string[]> => {
  const files = await sshExecStdout(
    `mkdir -p "${folder}/backups" && ls "${folder}/backups"`,
    toSSHOptions(vps)
  );
  return files.split("\n").filter((file) => isBackupOf(alias, file)).sort();
};

const isBackupOf = (alias: string, file: string): boolean =>
  file.startsWith(`${alias}-`) &&
  /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ\.sql\.gz$/.test(
    file.slice(alias.length + 1)
  );

const create = async (database: Database): Promise<void> => {
  await writeScript(database);
  const backup = await sshExecStdout(
    `"${database.script}"`,
    toSSHOptions(database.vps)
  );
  log.ok(`Backup made: ${backup}`);
};

const schedule = async (database: Database): Promise<void> => {
  const { name, folder, alias, script, vps } = database;
  await writeScript(database);
  const task = `${NIGHTLY} ${script} >> ${folder}/backup-${alias}.log 2>&1`;
  await sshExecStdout(
    `tasks=$(crontab -l 2>/dev/null | grep -vF "${script}"); { [ -z "$tasks" ] || echo "$tasks"; echo "${task}"; } | crontab -`,
    toSSHOptions(vps)
  );
  log.ok(`${name} is backed up every night at 03:15, server time`);
};

const list = async (database: Database): Promise<void> => {
  const backups = await listBackups(database);
  if (backups.length === 0) {
    log.info(`No backups of ${database.name} yet`);
  }
  backups.forEach(log.raw);
};

const download = async (
  database: Database,
  target: string
): Promise<void> => {
  const backup = (await listBackups(database)).at(-1);
  if (backup === undefined) {
    throw new Error(`No backups of ${database.name} yet`);
  }
  const path = join(target, backup);
  await mkdir(target, { recursive: true });
  await sshDownload(
    `cat "${database.folder}/backups/${backup}"`,
    path,
    toSSHOptions(database.vps)
  );
  log.ok(`Backup downloaded: ${path}`);
};

const restore = async (database: Database, backup: string): Promise<void> => {
  const { alias, name, folder, vps } = database;
  if (!isBackupOf(alias, backup)) {
    throw new Error(`Not a backup of ${alias}: ${backup}`);
  }
  const file = `${folder}/backups/${backup}`;
  const { success } = await sshExecQuiet(
    `gzip -t "${file}"`,
    toSSHOptions(vps)
  );
  if (!success) {
    throw new Error(`There is no backup ${backup}`);
  }
  await create(database);
  await sshExecStdout(
    `cd "${folder}" && gunzip -c "${file}" | docker compose exec -T ${alias} sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --user=root "$MYSQL_DATABASE"'`,
    toSSHOptions(vps)
  );
  log.ok(`${name} is back to ${backup}`);
};

const COMMANDS = new Map([
  ["create", { run: create, needs: 2 }],
  ["schedule", { run: schedule, needs: 2 }],
  ["list", { run: list, needs: 2 }],
  ["download", { run: download, needs: 3 }],
  ["restore", { run: restore, needs: 3 }],
]);

const runBackup = async (): Promise<void> => {
  const [name = "", ...args] = process.argv.slice(2);
  const command = COMMANDS.get(name);
  if (command === undefined || args.length < command.needs) {
    log.raw(USAGE);
    process.exit(1);
  }
  const vps = await loadAndValidateVPSConfig();
  await command.run(await findDatabase(args, vps), args[2] ?? "");
};

runBackup().catch((error: unknown) => {
  log.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
