import { afterAll, beforeAll, expect, test } from "bun:test";
import { $ } from "bun";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const IMAGE = "vps-audit-test";
const MINUTES = 60_000;
const ROOT = join(import.meta.dir, "../..");
const SSHD = "/etc/ssh/sshd_config.d";
let id = "";
let folder = "";

const inside = (script: string) => $`docker exec ${id} bash -c ${script}`.quiet();

const run = async (...args: string[]) => {
  const { exitCode, stdout, stderr } = await $`${ROOT}/bin/vps ${args}`
    .cwd(folder)
    .env({ ...process.env, PATH: `${folder}:${process.env.PATH}`, NO_COLOR: "1" })
    .nothrow()
    .quiet();
  return { exitCode, output: `${stdout}${stderr}` };
};

const listProblems = async (): Promise<string[]> =>
  (await run("audit")).output
    .split("\n")
    .filter((line) => /^\[(FAIL|WARN)\]/.test(line));

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "vps-audit-"));
  const write = (name: string, content: string) =>
    Bun.write(join(folder, name), content);
  await $`ssh-keygen -q -t ed25519 -N ${""} -f ${folder}/key`;
  await $`docker build -q -t ${IMAGE} ${join(import.meta.dir, "running")}`.quiet();
  id = (
    await $`docker run -d --rm -h party --privileged --cgroupns=private --tmpfs /run --tmpfs /tmp -p 127.0.0.1::22 ${IMAGE}`.text()
  ).trim();
  await $`docker cp -q ${folder}/key.pub ${id}:/root/.ssh/authorized_keys`;
  await inside("chown -R root:root /root/.ssh");
  const port = (await $`docker port ${id} 22`.text()).trim().split(":").at(-1);
  await write(
    "config",
    `Host vps.test\n  HostName 127.0.0.1\n  Port ${port}\n  IdentityFile ${folder}/key\n  IdentitiesOnly yes\n  UserKnownHostsFile ${folder}/known_hosts\n`,
  );
  let hostKeys = "";
  while (hostKeys === "") {
    hostKeys = await $`ssh-keyscan -p ${port} 127.0.0.1`.nothrow().quiet().text();
    await Bun.sleep(200);
  }
  await write("known_hosts", hostKeys);
  await write("ssh", `#!/bin/bash\nexec /usr/bin/ssh -F ${folder}/config "$@"\n`);
  await write("ssh-copy-id", "#!/bin/bash\nexit 0\n");
  await $`chmod 755 ${folder}/ssh ${folder}/ssh-copy-id`;
  await write(".vps", "host: vps.test\nuser: tester\nproject: party\n");
  const { exitCode, output } = await run(
    "provision", "--hostname", "party", "--timezone", "Europe/Amsterdam",
  );
  expect([exitCode, exitCode === 0 ? "" : output.slice(-1500)]).toEqual([0, ""]);
}, 10 * MINUTES);

afterAll(async () => {
  await $`docker rm -fv ${id}`.nothrow().quiet();
  await $`docker image rm ${IMAGE}`.nothrow().quiet();
  await $`rm -rf ${folder}`;
}, MINUTES);

test("is satisfied with a server that was just set up", async () => {
  const { exitCode, output } = await run("audit");
  expect([exitCode, await listProblems(), output.split("\n").at(-2)]).toEqual([
    0,
    [],
    "20 good, 0 to look at, 0 wrong",
  ]);
}, MINUTES);

test.each([
  ["root may log in", `echo "PermitRootLogin yes" > ${SSHD}/00-a.conf`, `rm ${SSHD}/00-a.conf`, "[FAIL] root can log in"],
  ["passwords are allowed for one user", `printf "Match User tester\\n  PasswordAuthentication yes\\n" > ${SSHD}/99-a.conf`, `rm ${SSHD}/99-a.conf`, "[FAIL] tester can log in with a password"],
  ["somebody else may log in", `echo "AllowUsers hacker" > ${SSHD}/00-a.conf`, `rm ${SSHD}/00-a.conf`, "[FAIL] SSH lets in: hacker, tester"],
  ["the firewall is off", "ufw disable", "ufw --force enable", "[FAIL] The firewall is off"],
  ["the firewall lets everything in", "ufw default allow incoming", "ufw default deny incoming", "[FAIL] The firewall lets in everything that has no rule"],
  ["the firewall opens a database", "ufw allow 3306/tcp", "ufw delete allow 3306/tcp", "[FAIL] The firewall also opens: 3306/tcp, 3306/tcp (v6)"],
  ["something listens for everybody", "systemd-run --unit=open python3 -m http.server 3306 --bind 0.0.0.0 && until ss -Htln | grep -q :3306; do sleep 0.2; done", "systemctl stop open", "[FAIL] Open to the internet: tcp:3306 (python3)"],
  ["Fail2Ban is stopped", "systemctl stop fail2ban", "systemctl start fail2ban && until fail2ban-client status sshd; do sleep 0.2; done", "[FAIL] Fail2Ban is not running"],
  ["updates are off", "systemctl disable unattended-upgrades", "systemctl enable unattended-upgrades", "[FAIL] The server does not install security updates by itself"],
  ["an update needs a restart", "touch /var/run/reboot-required", "rm /var/run/reboot-required", "[WARN] An update needs a restart of the server: sudo reboot"],
  ["Docker is stopped", "systemctl stop docker.socket docker", "systemctl start docker", "[FAIL] Docker could not be checked: SSH command failed: "],
])("sees on a real server that %s", async (_, breakIt, repair, problem) => {
  await inside(breakIt);
  const problems = await listProblems();
  await inside(repair);

  expect(problems.map((line) => line.slice(0, problem.length))).toEqual([problem]);
  expect(await listProblems()).toEqual([]);
}, MINUTES);
