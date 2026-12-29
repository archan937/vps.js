import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startVps, type Vps } from "../support/vps.ts";

const APP = "party/apps/app";

const startParty = async (): Promise<Vps> => {
  const vps = await startVps();
  await vps.run("compose", "init", "party");
  await vps.run("compose", "add", "party", "bun", "app");
  await vps.write(`${APP}/package.json`, "{}");
  return vps;
};

const makeApp = async (files: Record<string, string>): Promise<string> => {
  const folder = await mkdtemp(join(tmpdir(), "app-"));
  for (const [path, content] of Object.entries(files)) {
    await Bun.write(join(folder, path), content);
  }
  return folder;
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
  const vps = await startParty();
  const app = await makeApp({
    "web/dist/index.html": "web",
    "web/dist/assets/a picture.png": "\u0000\u0001",
    "screen/dist/index.html": "screen",
    "screen/source.ts": "not asked for",
    ".env": "SECRET=1",
  });

  expect(
    await vps.run("upload", "party", "app", app, "web/dist", "screen/dist"),
  ).toEqual({
    exitCode: 0,
    output: "[OK] Uploaded to party/app: web/dist, screen/dist\n",
  });
  expect(await readApp(vps)).toEqual({
    "package.json": "{}",
    "web/dist/index.html": "web",
    "web/dist/assets/a picture.png": "\u0000\u0001",
    "screen/dist/index.html": "screen",
  });
});

test("replaces the previous upload, so that no old file stays behind", async () => {
  const vps = await startParty();
  const old = await makeApp({ "dist/index.html": "1", "dist/old.js": "1" });
  const app = await makeApp({ "dist/index.html": "2", "dist/new.js": "2" });
  await vps.run("upload", "party", "app", old, "dist");
  const { exitCode } = await vps.run("upload", "party", "app", app, "dist");

  expect([exitCode, await readApp(vps)]).toEqual([
    0,
    { "package.json": "{}", "dist/index.html": "2", "dist/new.js": "2" },
  ]);
});

test("uploads a single file", async () => {
  const vps = await startParty();
  const app = await makeApp({ "config.json": "new" });
  await vps.write(`${APP}/config.json`, "old");
  const { exitCode } = await vps.run("upload", "party", "app", app, "config.json");

  expect([exitCode, await readApp(vps)]).toEqual([
    0,
    { "package.json": "{}", "config.json": "new" },
  ]);
});

test("keeps the previous version when the upload breaks off", async () => {
  const vps = await startParty();
  const app = await makeApp({ "dist/index.html": "new", "dist/locked.js": "x" });
  await vps.write(`${APP}/dist/index.html`, "old");
  await Bun.$`chmod 000 ${app}/dist/locked.js`;
  const { exitCode, output } = await vps.run("upload", "party", "app", app, "dist");

  expect([
    exitCode,
    output.includes("[OK]"),
    await vps.read(`${APP}/dist/index.html`),
  ]).toEqual([1, false, "old"]);
});

test.each([
  ["a path outside the app", ["party", "app", "../secrets"], "Not a path inside the app: ../secrets"],
  ["a path from the root", ["party", "app", "/etc"], "Not a path inside the app: /etc"],
  ["the whole app", ["party", "app", "."], "Not a path inside the app: ."],
  ["a path with a command in it", ["party", "app", "$(touch x)"], "Not a path inside the app: $(touch x)"],
  ["a path inside another one", ["party", "app", "dist", "dist/assets"], "dist/assets is already part of dist"],
  ["something that was not built", ["party", "app", "build"], "There is no build in FOLDER"],
  ["an unknown project", ["other", "app", "dist"], "There is no project other on the VPS"],
  ["an unknown service", ["party", "web", "dist"], "Project party has no service web"],
])("refuses %s and changes nothing", async (_, args, message) => {
  const vps = await startParty();
  const app = await makeApp({ "dist/assets/a.js": "a" });
  const before = await vps.readAll();
  const [project = "", service = "", ...paths] = args;
  const { exitCode, output } = await vps.run("upload", project, service, app, ...paths);

  expect([exitCode, output.replace(app, "FOLDER")]).toEqual([
    1,
    `[ERROR] ${message}\n`,
  ]);
  expect(await vps.readAll()).toEqual(before);
});
