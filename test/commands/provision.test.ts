import { expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { startVps } from "../support/vps.ts";

test.each([
  ["a name with a command in it", ["a;reboot", "Europe/Amsterdam", "key.pub"], "Not a hostname: a;reboot"],
  ["a timezone with a command in it", ["party", "$(reboot)", "key.pub"], "Not a timezone: $(reboot)"],
  ["a key that is not there", ["party", "Europe/Amsterdam", "no.pub"], "There is no key no.pub"],
  ["a private key", ["party", "Europe/Amsterdam", "key"], "Not a public key: key"],
])("refuses %s before it reaches the server", async (_, options, message) => {
  const vps = await startVps();
  for (const name of ["ssh", "ssh-copy-id"]) {
    await Bun.write(
      join(vps.programs, name),
      '#!/bin/bash\necho "$0" > "$FAKE_HOME/reached"\n',
    );
    await chmod(join(vps.programs, name), 0o755);
  }
  await Bun.write(join(vps.project, "key"), "private");
  await Bun.write(join(vps.project, "key.pub"), "public");
  const [hostname = "", timezone = "", key = ""] = options;
  const outcome = await vps.run(
    "provision", "--hostname", hostname, "--timezone", timezone, "--key", key,
  );

  expect([outcome, await vps.readAll()]).toEqual([
    { exitCode: 1, output: `[ERROR] ${message}\n` },
    {},
  ]);
});
