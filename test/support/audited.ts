import { chmod, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startVps, type Outcome } from "./vps.ts";

export const GOOD = {
  "sshd-root": "permitrootlogin no\npasswordauthentication no\n",
  "sshd-tester":
    "usedns no\npermitrootlogin no\npasswordauthentication no\nkbdinteractiveauthentication no\nallowusers tester\n",
  ufw: `Status: active
Logging: on (low)
Default: deny (incoming), allow (outgoing), deny (routed)
New profiles: skip

To                         Action      From
--                         ------      ----
22/tcp (OpenSSH)           ALLOW IN    Anywhere
22/tcp (OpenSSH (v6))      ALLOW IN    Anywhere (v6)
`,
  ss: `udp UNCONN 0 0 127.0.0.53%lo:53 0.0.0.0:* users:(("systemd-resolve",pid=1,fd=4))
udp UNCONN 0 0 203.0.113.9%eth0:68 0.0.0.0:* users:(("systemd-network",pid=1,fd=4))
udp UNCONN 0 0 0.0.0.0:123 0.0.0.0:* users:(("ntpd",pid=1,fd=4))
udp UNCONN 0 0 [fe80::1]%eth0:123 [::]:* users:(("ntpd",pid=1,fd=4))
udp UNCONN 0 0 *:443 *:* users:(("docker-proxy",pid=1,fd=4))
tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3),("systemd",pid=1,fd=4))
tcp LISTEN 0 4096 [::]:22 [::]:* users:(("sshd",pid=1,fd=3))
tcp LISTEN 0 4096 0.0.0.0:80 0.0.0.0:* users:(("docker-proxy",pid=1,fd=4))
tcp LISTEN 0 4096 [::]:443 [::]:* users:(("docker-proxy",pid=1,fd=4))
tcp LISTEN 0 4096 127.0.0.1:3306 0.0.0.0:* users:(("docker-proxy",pid=1,fd=4))
tcp LISTEN 0 4096 [::1]:6010 [::]:* users:(("sshd",pid=1,fd=4))
`,
  "fail2ban-client": "Status\n|- Number of jail:\t1\n`- Jail list:\tsshd\n",
  services:
    "ufw active enabled\nfail2ban active enabled\nunattended-upgrades active enabled\nntpsec active enabled\n",
  "apt-config":
    'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n',
  find: "/var/lib/apt/lists/archive.ubuntu.com_ubuntu_dists_noble-security_InRelease\n",
  apt: "Listing...\nvim/noble-updates 2:9.1 amd64 [upgradable from: 2:9.0]\n",
  id: "tester sudo docker\n",
  "docker-version": "29.10.2\n",
  "docker-info": '["name=seccomp,profile=builtin","name=userns"]\n',
  daemon: '{"log-opts": {"max-size": "10m"}, "userns-remap": "default"}\n',
  timedatectl: "Europe/Amsterdam\n",
};

const PROGRAMS = {
  ssh: 'export HOME="$FAKE_HOME"; exec bash -c "${@: -1}"',
  sudo: '[ "$1" = "-n" ] && shift && exec "$@"',
  sshd: 'user="${3#user=}"; show "sshd-${user%%,*}"',
  ufw: "show ufw",
  ss: "show ss",
  "fail2ban-client": "show fail2ban-client",
  systemctl: `question="$1"; shift
for service in "$@"; do
  read -r _ active enabled < <(grep "^$service " "$FAKE_HOME/server/services" || echo "$service inactive not-found")
  if [ "$question" = is-active ]; then echo "$active"; else echo "$enabled"; fi
done
exit 3`,
  "apt-config": "show apt-config",
  apt: "show apt",
  find: "show find",
  id: "show id",
  docker: 'show "docker-$1"',
  timedatectl: "show timedatectl",
  cat: 'if [ "$1" = /etc/docker/daemon.json ]; then show daemon; else exec /bin/cat "$@"; fi',
};

const makePrograms = async (): Promise<string> => {
  const folder = await mkdtemp(join(tmpdir(), "vps-programs-"));
  for (const [name, body] of Object.entries(PROGRAMS)) {
    await Bun.write(
      join(folder, name),
      `#!/bin/bash\nshow() { exec /bin/cat "$FAKE_HOME/server/$1" 2>/dev/null; }\n${body}\n`,
    );
    await chmod(join(folder, name), 0o755);
  }
  await Promise.all(
    Object.keys(PROGRAMS).map(
      (name) =>
        Bun.spawn([join(folder, name), "true"], {
          stdout: "ignore",
          stderr: "ignore",
        }).exited,
    ),
  );
  return folder;
};

const programs = await makePrograms();

export const auditServer = async (
  changes: Partial<Record<keyof typeof GOOD, string | null>> = {},
): Promise<Outcome> => {
  const vps = await startVps("tester", {
    PATH: `${programs}:${dirname(process.execPath)}:/usr/bin:/bin`,
  });
  for (const [name, content] of Object.entries({ ...GOOD, ...changes })) {
    if (content !== null) {
      await vps.write(`server/${name}`, content);
    }
  }
  return vps.run("audit");
};
