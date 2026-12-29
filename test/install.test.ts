import { expect, test } from "bun:test";
import { $ } from "bun";
import { mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startVps } from "./support/vps.ts";

const ROOT = join(import.meta.dir, "..");

test("makes vps a command that works everywhere, in place of an older one", async () => {
  const programs = await mkdtemp(join(tmpdir(), "programs-"));
  await symlink("/usr/bin/false", join(programs, "vps"));
  const env = {
    PATH: `${programs}:${dirname(process.execPath)}:/usr/bin:/bin`,
    NO_COLOR: "1",
  };
  const install = await $`${ROOT}/bin/install ${programs}`
    .env(env)
    .cwd("/")
    .nothrow()
    .quiet();
  const elsewhere = (await startVps()).programs;
  const { exitCode, stderr } = await $`vps up`
    .env(env)
    .cwd(elsewhere)
    .nothrow()
    .quiet();

  expect([install.exitCode, exitCode, stderr.toString()]).toEqual([
    0,
    1,
    "[ERROR] There is no .vps in this folder or a folder above it. Make one with host, user and project.\n",
  ]);
});
