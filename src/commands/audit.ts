import { CHECKS, runCheck, type Level } from "../audit/index.js";
import type { Command } from "../lib/command.js";
import { toSSHOptions } from "../lib/compose.js";
import { log } from "../lib/logger.js";
import type { Project } from "../lib/project.js";
import { sshExecStdout } from "../lib/ssh.js";

const CONNECT_SECONDS = 5;

const audit = async (_: string[], project: Project): Promise<void> => {
  const options = {
    ...toSSHOptions(project),
    batchMode: true,
    connectTimeout: CONNECT_SECONDS,
  };
  const run = (command: string) => sshExecStdout(command, options);
  await run("true");

  const totals: Record<Level, number> = { ok: 0, warn: 0, fail: 0 };
  const reports = await Promise.all(
    CHECKS.map((check) => runCheck(check, run, project.vpsUser))
  );
  CHECKS.forEach(({ topic }, index) => {
    log.raw(topic);
    reports[index]?.forEach(({ level, message }) => {
      log[level](message);
      totals[level] += 1;
    });
    log.raw("");
  });

  const { ok, warn, fail } = totals;
  log.raw(`${ok} good, ${warn} to look at, ${fail} wrong`);
  if (fail > 0) {
    throw new Error("This VPS is not secure yet");
  }
};

export const auditCommands: Command[] = [
  {
    usage: "audit",
    about: "Check the security of the VPS",
    run: audit,
  },
];
