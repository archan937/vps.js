import { expect, test } from "bun:test";
import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { startVps, type Vps } from "../support/vps.ts";

const APP = "party/apps/app";

const setPaths = (vps: Vps, service: string, ...paths: string[]) =>
  vps.configure(
    `host: vps.test\nuser: tester\nproject: party\nupload:\n  ${service}:\n${paths.map((path) => `    - ${JSON.stringify(path)}\n`).join("")}`,
  );

const startParty = async (...paths: string[]): Promise<Vps> => {
  const vps = await startVps();
  await vps.run("init");
  await vps.run("add", "bun", "app");
  await vps.write(`${APP}/package.json`, "{}");
  await setPaths(vps, "app", ...paths);
  return vps;
};

const build = async (
  vps: Vps,
  files: Record<string, string>,
): Promise<void> => {
  for (const [path, content] of Object.entries(files)) {
    await Bun.write(join(vps.project, path), content);
  }
};

const readApp = async (vps: Vps): Promise<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(await vps.readAll()).flatMap(([path, content]) =>
      path.startsWith("party/apps/")
        ? [[path.replace(`${APP}/`, ""), content]]
        : [],
    ),
  );

test("puts what you built in the same place of the app on the VPS", async () => {
  const vps = await startParty("web/dist", "screen/dist");
  await build(vps, {
    "web/dist/index.html": "web",
    "web/dist/assets/a picture.png": "\u0000\u0001",
    "screen/dist/index.html": "screen",
    "screen/source.ts": "not asked for",
    ".env": "SECRET=1",
  });

  expect(await vps.run("upload")).toEqual({
    exitCode: 0,
    output: "[OK] Uploaded to app: web/dist, screen/dist\n",
  });
  expect(await readApp(vps)).toEqual({
    "package.json": "{}",
    "web/dist/index.html": "web",
    "web/dist/assets/a picture.png": "\u0000\u0001",
    "screen/dist/index.html": "screen",
  });
});

test("finds what you built from a folder deeper in the project", async () => {
  const vps = await startParty("dist");
  await build(vps, { "dist/index.html": "web", "src/deep/a.ts": "" });
  const { exitCode } = await vps.runIn(join(vps.project, "src/deep"), "upload");

  expect([exitCode, await readApp(vps)]).toEqual([
    0,
    { "package.json": "{}", "dist/index.html": "web" },
  ]);
});

test("replaces the previous upload, so that no old file stays behind", async () => {
  const vps = await startParty("dist");
  await vps.write(`${APP}/dist/index.html`, "1");
  await vps.write(`${APP}/dist/old.js`, "1");
  await build(vps, { "dist/index.html": "2", "dist/new.js": "2" });
  const { exitCode } = await vps.run("upload");

  expect([exitCode, await readApp(vps)]).toEqual([
    0,
    { "package.json": "{}", "dist/index.html": "2", "dist/new.js": "2" },
  ]);
});

test("uploads a single file", async () => {
  const vps = await startParty("config.json");
  await build(vps, { "config.json": "new" });
  await vps.write(`${APP}/config.json`, "old");
  const { exitCode } = await vps.run("upload");

  expect([exitCode, await readApp(vps)]).toEqual([
    0,
    { "package.json": "{}", "config.json": "new" },
  ]);
});

test("keeps the previous version when the upload breaks off", async () => {
  const vps = await startParty("dist");
  await build(vps, { "dist/index.html": "new", "dist/locked.js": "x" });
  await vps.write(`${APP}/dist/index.html`, "old");
  await Bun.$`chmod 000 ${vps.project}/dist/locked.js`;
  const { exitCode, output } = await vps.run("upload");

  expect([
    exitCode,
    output.includes("[OK]"),
    await vps.read(`${APP}/dist/index.html`),
  ]).toEqual([1, false, "old"]);
});

test.each([
  ["a path outside the project", ["../secrets"], "Not a path inside the project: ../secrets"],
  ["a path from the root", ["/etc"], "Not a path inside the project: /etc"],
  ["the whole project", ["."], "Not a path inside the project: ."],
  ["a path with a command in it", ["$(touch x)"], "Not a path inside the project: $(touch x)"],
  ["a path inside another one", ["dist", "dist/assets"], "dist/assets is already part of dist"],
  ["something that was not built", ["build"], "There is no build in this project"],
  ["a file that a link leads to, outside the project", ["keys/id_rsa"], "keys/id_rsa leads to another place"],
  ["a link to a folder outside the project", ["keys"], "keys leads to another place"],
])("refuses %s and changes nothing", async (_, paths, message) => {
  const vps = await startParty(...paths);
  const outside = join(vps.project, "../outside");
  await mkdir(outside);
  await Bun.write(join(outside, "id_rsa"), "private");
  await symlink(outside, join(vps.project, "keys"));
  await build(vps, { "dist/assets/a.js": "a" });
  const before = await vps.readAll();

  expect(await vps.run("upload")).toEqual({
    exitCode: 1,
    output: `[ERROR] ${message}\n`,
  });
  expect(await vps.readAll()).toEqual(before);
});

test.each(["web", "constructor"])("sends nothing at all when one of the services does not exist: %s", async (service) => {
  const vps = await startParty();
  await vps.configure(
    `host: vps.test\nuser: tester\nproject: party\nupload:\n  app: [dist]\n  ${service}: [dist]\n`,
  );
  await build(vps, { "dist/a.js": "a" });
  const before = await vps.readAll();

  expect(await vps.run("upload")).toEqual({
    exitCode: 1,
    output: `[ERROR] Project party has no service ${service}\n`,
  });
  expect(await vps.readAll()).toEqual(before);
});

test("says so when the project names nothing to upload", async () => {
  const vps = await startVps();
  expect(await vps.run("upload")).toEqual({
    exitCode: 1,
    output: "[ERROR] .vps names nothing to upload\n",
  });
});
