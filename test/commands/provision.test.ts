import { expect, test } from "bun:test";
import { chmod, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startVps, type Vps } from "../support/vps.ts";

const startServer = async (
  config: string,
  keys: string[],
): Promise<Vps> => {
  const home = await mkdtemp(join(tmpdir(), "home-"));
  const vps = await startVps("tester", { HOME: home });
  await Bun.write(join(home, "config"), config);
  for (const key of keys) {
    await Bun.write(join(home, ".ssh", key), `content of ${key}`);
  }
  const programs = {
    ssh: `#!/bin/bash
if [ "$1" = "-G" ]; then exec /usr/bin/ssh -F "${home}/config" "$@"; fi
echo ready > "$FAKE_HOME/provisioned"
`,
    "ssh-copy-id": `#!/bin/bash
while [ "$1" != "-i" ]; do shift; done
cat "$2" > "$FAKE_HOME/authorized_keys"
`,
  };
  for (const [name, script] of Object.entries(programs)) {
    await Bun.write(join(vps.programs, name), script);
    await chmod(join(vps.programs, name), 0o755);
  }
  return vps;
};

const provision = (vps: Vps, hostname = "party", timezone = "Europe/Amsterdam") =>
  vps.run("provision", "--hostname", hostname, "--timezone", timezone);

test.each([
  [
    "the key that the settings of SSH name for the server",
    "Host vps.test\n  IdentityFile ~/.ssh/work\n",
    ["id_rsa", "id_rsa.pub", "work", "work.pub"],
    "content of work.pub",
  ],
  [
    "the key for the user that logs in afterwards, not the one for root",
    "Match user root\n  IdentityFile ~/.ssh/work\nMatch user tester\n  IdentityFile ~/.ssh/home\n",
    ["work", "work.pub", "home", "home.pub"],
    "content of home.pub",
  ],
  [
    "the standard key when the settings name none",
    "",
    ["id_ed25519", "id_ed25519.pub"],
    "content of id_ed25519.pub",
  ],
])("lets you in with %s", async (_, config, keys, installed) => {
  const vps = await startServer(config, keys);
  const { exitCode } = await provision(vps);

  expect([exitCode, await vps.readAll()]).toEqual([
    0,
    { authorized_keys: installed, provisioned: "ready\n" },
  ]);
});

test("does not touch the server when SSH has no key for it", async () => {
  const vps = await startServer("", ["id_rsa"]);

  expect([await provision(vps), await vps.readAll()]).toEqual([
    {
      exitCode: 1,
      output:
        "[ERROR] SSH has no key for vps.test on this computer. Make one with: ssh-keygen -t ed25519\n",
    },
    {},
  ]);
});

test.each([
  ["a name", ["a;reboot", "Europe/Amsterdam"], "Not a hostname: a;reboot"],
  ["a timezone", ["party", "$(reboot)"], "Not a timezone: $(reboot)"],
])(
  "refuses %s with a command in it before it reaches the server",
  async (_, [hostname, timezone], message) => {
    const vps = await startServer("", ["id_rsa", "id_rsa.pub"]);

    expect([await provision(vps, hostname, timezone), await vps.readAll()]).toEqual([
      { exitCode: 1, output: `[ERROR] ${message}\n` },
      {},
    ]);
  },
);
