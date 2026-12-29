import { auditCommands } from "./src/commands/audit.js";
import { backupCommands } from "./src/commands/backup.js";
import { composeCommands } from "./src/commands/compose.js";
import { domainCommands } from "./src/commands/domain.js";
import { gitCommands } from "./src/commands/git.js";
import { provisionCommands } from "./src/commands/provision.js";
import { uploadCommands } from "./src/commands/upload.js";
import { checkArguments, type Command } from "./src/lib/command.js";
import { log } from "./src/lib/logger.js";
import { readProject } from "./src/lib/project.js";

const GROUPS = ["git", "domain", "backup"];

const COMMANDS: Command[] = [
  ...provisionCommands,
  ...auditCommands,
  ...composeCommands,
  ...gitCommands,
  ...uploadCommands,
  ...domainCommands,
  ...backupCommands,
];

const CONTROL_CHARACTERS = /[^\P{Cc}\n\t]/gu;

const toName = (words: string[]): string =>
  words.slice(0, GROUPS.includes(words[0] ?? "") ? 2 : 1).join(" ");

const showCommands = (): void => {
  const width = Math.max(...COMMANDS.map(({ usage }) => usage.length));
  log.raw("Usage, in a project with a .vps:\n");
  COMMANDS.forEach(({ usage, about }) => {
    log.raw(`  vps ${usage.padEnd(width)}  ${about}`);
  });
};

const runCommand = async (words: string[]): Promise<void> => {
  const name = toName(words);
  const command = COMMANDS.find(
    ({ usage }) => toName(usage.split(" ")) === name
  );
  if (command === undefined) {
    showCommands();
    process.exit(1);
  }
  const args = words.slice(name.split(" ").length);
  checkArguments(name, command, args);
  await command.run(args, await readProject());
};

runCommand(process.argv.slice(2)).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  log.error(message.replace(CONTROL_CHARACTERS, ""));
  process.exit(1);
});
