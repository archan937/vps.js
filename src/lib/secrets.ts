import { randomBytes } from "node:crypto";
import { getProjectDir, toSSHOptions, type Vps } from "./compose.js";
import { sshExecStdout } from "./ssh.js";

const SECRET_BYTES = 24;

export async function keepSecrets(
  project: string,
  names: string[],
  vps: Vps
): Promise<void> {
  const file = `${await getProjectDir(project, vps)}/.env`;
  const options = toSSHOptions(vps);
  const known = await sshExecStdout(
    `touch "${file}" && chmod 600 "${file}" && cut -d= -f1 "${file}"`,
    options
  );
  const missing = names.filter((name) => !known.split("\n").includes(name));
  const lines = missing.map(
    (name) => `${name}=${randomBytes(SECRET_BYTES).toString("hex")}\n`
  );
  await sshExecStdout(`cat >> "${file}"`, options, lines.join(""));
}
