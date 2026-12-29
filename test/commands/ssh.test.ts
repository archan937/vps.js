import { afterEach, beforeEach, expect, test } from "bun:test";
import { $ } from "bun";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSshServer, type SshServer } from "../support/ssh-server.ts";

let vps: SshServer;

beforeEach(async () => {
  vps = await startSshServer();
});

afterEach(() => vps.stop());

test("works with a server it has not seen before, and again after that", async () => {
  const first = await vps.run("compose", "init", "party");
  const second = await vps.run("compose", "add", "party", "mysql", "db");

  expect([first.exitCode, second.exitCode]).toEqual([0, 0]);
});

test.each([
  "compose init other",
  "backup list party db",
  "git pull party app",
  "audit",
])(
  "does nothing on a server that poses as the known one: %s",
  async (command) => {
    await vps.run("compose", "init", "party");
    const before = await vps.readAll();
    await vps.replaceServer();
    const { exitCode, output } = await vps.run(...command.split(" "));

    expect([
      exitCode,
      output.includes("REMOTE HOST IDENTIFICATION HAS CHANGED"),
    ]).toEqual([1, true]);
    expect(await vps.readAll()).toEqual(before);
  },
);

test("keeps the keys of this computer out of reach of the server", async () => {
  await vps.run("compose", "init", "party");
  await vps.run("compose", "add", "party", "mysql", "db");
  await vps.run("compose", "up", "party");
  await vps.run("backup", "create", "party", "db");
  await vps.run("domain", "list");
  await vps.run("audit");

  expect([...new Set(await vps.listAgentAccess())]).toEqual(["no"]);
});

test("lends the keys to the server for the moment of a clone only", async () => {
  const repository = await mkdtemp(join(tmpdir(), "repository-"));
  await $`git init -q`.cwd(repository);
  const { exitCode } = await vps.run("git", "clone", "party", "app", repository);

  const access = await vps.listAgentAccess();
  expect([exitCode, access.filter((value) => value === "yes")]).toEqual([
    0,
    ["yes"],
  ]);
});
