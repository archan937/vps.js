import { expect, test } from "bun:test";
import { $ } from "bun";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startVps } from "../support/vps.ts";

const PUBLISHED_BY_GITHUB = [
  "SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU",
  "SHA256:p2QAMXNIC1TJYWeIOttrVc98/R1BUFWu3/LiyKgUfQM",
  "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s",
];

const makeRepository = async (): Promise<string> => {
  const folder = await mkdtemp(join(tmpdir(), "repository-"));
  await Bun.write(join(folder, "hello.txt"), "hello");
  await $`git init -q && git add . && git -c user.name=Test -c user.email=test@test.test commit -qm first`.cwd(
    folder,
  );
  return folder;
};

const makeKey = async (): Promise<string> => {
  const file = join(await mkdtemp(join(tmpdir(), "key-")), "key");
  await $`ssh-keygen -q -t ed25519 -N ${""} -f ${file}`;
  return (await Bun.file(`${file}.pub`).text()).trim();
};

test("clones a repository into the app", async () => {
  const vps = await startVps();
  const repository = await makeRepository();
  const { exitCode } = await vps.run("git", "clone", "party", "app", repository);

  expect([exitCode, await vps.read("party/apps/app/hello.txt")]).toEqual([
    0,
    "hello",
  ]);
});

test("reports a repository that cannot be cloned", async () => {
  const vps = await startVps();
  const { exitCode, output } = await vps.run(
    "git",
    "clone",
    "party",
    "app",
    "/no/repository",
  );

  expect([exitCode, output.includes("[OK]")]).toEqual([1, false]);
});

test.each(["clone", "pull", "checkout"] as const)(
  "trusts only the keys that GitHub publishes: %s",
  async (command) => {
    const vps = await startVps();
    const repository = await makeRepository();
    if (command !== "clone") {
      await vps.run("git", "clone", "party", "app", repository);
    }
    const other = `gitlab.com ${await makeKey()}\n`;
    await vps.write(
      ".ssh/known_hosts",
      `github.com ${await makeKey()}\n${other}`,
    );
    const args = { clone: repository, pull: "", checkout: "HEAD" }[command];
    const { exitCode } = await vps.run(
      "git",
      command,
      "party",
      "app",
      ...(args ? [args] : []),
    );

    const file = join(vps.home, ".ssh/known_hosts");
    const found = await $`ssh-keygen -F github.com -l -f ${file}`.text();
    expect([exitCode, (found.match(/SHA256:\S+/g) ?? []).map(String).sort()]).toEqual([
      0,
      PUBLISHED_BY_GITHUB,
    ]);
    expect((await vps.read(".ssh/known_hosts")).includes(other)).toBe(true);
  },
);
