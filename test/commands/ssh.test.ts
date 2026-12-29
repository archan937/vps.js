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

test.each(["init", "git clone app git@github.com:me/app.git", "audit"])(
  "gives nothing to a server you never logged in to: %s",
  async (command) => {
    await vps.forgetServer();
    const { exitCode, output } = await vps.run(...command.split(" "));

    expect([exitCode, output.includes("log in to it yourself once: ssh ")]).toEqual(
      [1, true],
    );
    expect([await vps.readAll(), await vps.listAgentAccess()]).toEqual([{}, []]);
  },
);

test.each([
  "up",
  "backup list db",
  "git pull app",
  "audit",
])(
  "does nothing on a server that poses as the known one: %s",
  async (command) => {
    await vps.run("init");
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
  await vps.run("init");
  await vps.run("add", "mysql", "db");
  await vps.run("up");
  await vps.run("backup", "create", "db");
  await vps.run("domain", "list");
  await vps.run("audit");

  expect([...new Set(await vps.listAgentAccess())]).toEqual(["no"]);
});

test("lends the keys to the server for the moment of a clone only", async () => {
  const repository = await mkdtemp(join(tmpdir(), "repository-"));
  await $`git init -q`.cwd(repository);
  const { exitCode } = await vps.run("git", "clone", "app", repository);

  const access = await vps.listAgentAccess();
  expect([exitCode, access.filter((value) => value === "yes")]).toEqual([
    0,
    ["yes"],
  ]);
});
