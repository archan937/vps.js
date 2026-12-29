import { expect, test } from "bun:test";
import { auditServer, GOOD } from "../support/audited.ts";

const HEALTHY = {
  SSH: [
    "root cannot log in",
    "tester cannot log in with a password",
    "Only tester can log in",
    "SSH logs in without a slow DNS lookup",
  ],
  Firewall: [
    "The firewall closes every port that has no rule",
    "The firewall opens no other ports than those of SSH and the web server",
    "The firewall lets SSH in",
    "The firewall starts with the server",
  ],
  "Open ports": [
    "Only SSH, the web server and the network of the server itself are open to the internet",
  ],
  Fail2Ban: ["Fail2Ban guards SSH", "Fail2Ban starts with the server"],
  "Security updates": [
    "The server installs security updates by itself",
    "The server looked for security updates in the last 7 days",
    "No security updates are waiting",
    "No update needs a restart",
  ],
  Docker: [
    "Docker 29.10.2 runs, and tester can use it",
    "root in a container is not root on the server",
    "The logs of containers cannot fill the disk",
  ],
  Clock: ["The timezone is Europe/Amsterdam", "The clock is kept right"],
};

const auditProblems = async (
  changes: Parameters<typeof auditServer>[0],
): Promise<{ exitCode: number; problems: string[] }> => {
  const { exitCode, output } = await auditServer(changes);
  const problems = output
    .split("\n")
    .filter((line) => /^\[(FAIL|WARN)\]/.test(line));
  return { exitCode, problems };
};

test("shows everything it looked at on a server that is secure", async () => {
  const report = Object.entries(HEALTHY)
    .map(
      ([topic, findings]) =>
        `${topic}\n${findings.map((finding) => `[OK] ${finding}\n`).join("")}\n`,
    )
    .join("");

  expect(await auditServer()).toEqual({
    exitCode: 0,
    output: `${report}20 good, 0 to look at, 0 wrong\n`,
  });
});

const ssh = (from: string, to: string) => ({
  "sshd-tester": GOOD["sshd-tester"].replace(from, to),
});
const rule = (line: string) => ({ ufw: `${GOOD.ufw}${line}\n` });
const port = (line: string) => ({
  ss: `${GOOD.ss}${line} users:(("mysqld",pid=9,fd=9))\n`,
});
const without = (service: string) => ({
  services: GOOD.services.replace(new RegExp(`^${service} .*\n`, "m"), ""),
});

test.each([
  ["root may log in", { "sshd-root": "permitrootlogin yes\n" }, "root can log in"],
  ["root may log in with a key", { "sshd-root": "permitrootlogin without-password\n" }, "root can log in"],
  ["passwords are allowed", ssh("passwordauthentication no", "passwordauthentication yes"), "tester can log in with a password"],
  ["passwords are allowed another way", ssh("kbdinteractiveauthentication no", "kbdinteractiveauthentication yes"), "tester can log in with a password"],
  ["it is not known whether passwords are allowed", ssh("kbdinteractiveauthentication no\n", ""), "tester can log in with a password"],
  ["somebody else may log in", ssh("allowusers tester", "allowusers tester\nallowusers hacker"), "SSH lets in: tester, hacker"],
  ["everybody may log in", ssh("allowusers tester\n", ""), "SSH lets in: everybody"],
  ["the firewall is off", { ufw: "Status: inactive\n" }, "The firewall is off"],
  ["the firewall lets everything in", { ufw: GOOD.ufw.replace("deny (incoming)", "allow (incoming)") }, "The firewall lets in everything that has no rule"],
  ["the firewall opens a database", rule("3306/tcp                   ALLOW IN    Anywhere"), "The firewall also opens: 3306/tcp"],
  ["the firewall opens many ports", rule("1:65535/tcp                ALLOW IN    Anywhere"), "The firewall also opens: 1:65535/tcp"],
  ["the firewall trusts everything", rule("Anywhere                   ALLOW IN    Anywhere"), "The firewall also opens: Anywhere"],
  ["the firewall does not know SSH", { ufw: GOOD.ufw.replace(/^22.*\n/gm, "") }, "The firewall has no rule for SSH"],
  ["the firewall stays off after a restart", { services: GOOD.services.replace("ufw active enabled", "ufw active disabled") }, "The firewall does not start with the server"],
  ["a database is open on every address", port("tcp LISTEN 0 151 0.0.0.0:3306 0.0.0.0:*"), "Open to the internet: tcp:3306 (mysqld)"],
  ["a database is open on one address", port("tcp LISTEN 0 151 203.0.113.9:3306 0.0.0.0:*"), "Open to the internet: tcp:3306 (mysqld)"],
  ["a database is open on IPv6", port("tcp LISTEN 0 151 [2001:db8::1]:3306 [::]:*"), "Open to the internet: tcp:3306 (mysqld)"],
  ["a database is open on IPv4 and IPv6 together", port("tcp LISTEN 0 151 *:3306 *:*"), "Open to the internet: tcp:3306 (mysqld)"],
  ["something is open over UDP", port("udp UNCONN 0 0 0.0.0.0:11211 0.0.0.0:*"), "Open to the internet: udp:11211 (mysqld)"],
  ["a DNS server answers everybody", port("udp UNCONN 0 0 0.0.0.0:53 0.0.0.0:*"), "Open to the internet: udp:53 (mysqld)"],
  ["Fail2Ban is stopped", without("fail2ban"), "Fail2Ban is not running"],
  ["Fail2Ban does not look at SSH", { "fail2ban-client": "Status\n|- Number of jail:\t0\n`- Jail list:\t\n" }, "Fail2Ban runs, but does not guard SSH"],
  ["Fail2Ban stays off after a restart", { services: GOOD.services.replace("fail2ban active enabled", "fail2ban active disabled") }, "Fail2Ban does not start with the server"],
  ["updates are off", without("unattended-upgrades"), "The server does not install security updates by itself"],
  ["updates are on, but set to never", { "apt-config": GOOD["apt-config"].replace('Upgrade "1"', 'Upgrade "0"') }, "The server does not install security updates by itself"],
  ["the list of updates is never fetched", { "apt-config": GOOD["apt-config"].replace('Lists "1"', 'Lists "0"') }, "The server does not install security updates by itself"],
  ["the list of updates is old", { find: "" }, "The server did not look for security updates in the last 7 days"],
  ["tester cannot use Docker", { id: "tester sudo\n" }, "Docker 29.10.2 runs, but tester cannot use it"],
  ["root in a container is root", { "docker-info": '["name=seccomp,profile=builtin"]\n' }, "root in a container is also root on the server"],
])("is not satisfied when %s", async (_, changes, message) => {
  expect(await auditProblems(changes)).toEqual({
    exitCode: 1,
    problems: [`[FAIL] ${message}`],
  });
});

test.each([
  ["logging in is slow", ssh("usedns no", "usedns yes"), "SSH does a DNS lookup that makes logging in slow"],
  ["a database is open to the private network", port("tcp LISTEN 0 151 10.0.0.4:3306 0.0.0.0:*"), "Open to the private network of the server: tcp:3306 (mysqld)"],
  ["security updates are waiting", { apt: "Listing...\nopenssl/noble-updates,noble-security 3.0.14 amd64 [upgradable from: 3.0.13]\ncurl/noble-security 8.6 amd64 [upgradable from: 8.5]\n" }, "2 security updates are waiting"],
  ["logs can fill the disk", { daemon: "{}\n" }, "The logs of containers can fill the disk"],
  ["the clock is on its own", without("ntpsec"), "Nothing keeps the clock right"],
])("points out, without calling it insecure, that %s", async (_, changes, message) => {
  expect(await auditProblems(changes)).toEqual({
    exitCode: 0,
    problems: [`[WARN] ${message}`],
  });
});

test.each([
  ["SSH", "sshd-root"],
  ["SSH", "sshd-tester"],
  ["Firewall", "ufw"],
  ["Open ports", "ss"],
  ["Fail2Ban", "fail2ban-client"],
  ["Security updates", "apt-config"],
  ["Security updates", "find"],
  ["Security updates", "apt"],
  ["Docker", "docker-version"],
  ["Docker", "docker-info"],
  ["Clock", "timedatectl"],
] as const)(
  "never calls %s good when the server does not answer: %s",
  async (topic, name) => {
    expect(await auditProblems({ [name]: null })).toEqual({
      exitCode: 1,
      problems: [`[FAIL] ${topic} could not be checked: SSH command failed: `],
    });
  },
);

test("never calls the ports good when the list is empty", async () => {
  expect(await auditProblems({ ss: "" })).toEqual({
    exitCode: 1,
    problems: [
      "[FAIL] Open ports could not be checked: SSH is missing from the list of ports",
    ],
  });
});
