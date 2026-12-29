import { expect, test } from "bun:test";
import { mkdtemp, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { startVps, type Vps } from "../support/vps.ts";

const DUMP = "CREATE TABLE users;\n";
const NAME = /db-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ\.sql\.gz/;

const startParty = async (): Promise<Vps> => {
  const vps = await startVps();
  await vps.run("compose", "init", "party");
  await vps.run("compose", "add", "party", "mysql", "db");
  return vps;
};

const listBackups = (vps: Vps): Promise<string[]> =>
  readdir(join(vps.home, "party/backups"));

const readDump = async (path: string): Promise<string> =>
  gunzipSync(await Bun.file(path).bytes()).toString();

test("keeps a copy of the database that only its owner can read", async () => {
  const vps = await startParty();
  const { exitCode, output } = await vps.run("backup", "create", "party", "db");

  const [name = ""] = await listBackups(vps);
  const path = join(vps.home, "party/backups", name);
  expect([exitCode, output.replace(NAME, "FILE")]).toEqual([
    0,
    "[OK] Backup made: FILE\n",
  ]);
  expect(await readDump(path)).toBe(DUMP);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
});

test("reports a failed backup and leaves no half file behind", async () => {
  const vps = await startParty();
  await vps.write("dump-broken", "");
  const { exitCode, output } = await vps.run("backup", "create", "party", "db");

  expect([exitCode, output.includes("[OK]"), await listBackups(vps)]).toEqual([
    1,
    false,
    [],
  ]);
});

test("backs up every night, once, next to the other tasks of the VPS", async () => {
  const vps = await startParty();
  await vps.write("crontab", "0 1 * * * /usr/bin/other\n");
  await vps.run("backup", "schedule", "party", "db");
  const { output } = await vps.run("backup", "schedule", "party", "db");

  expect([output, (await vps.read("crontab")).replaceAll(vps.home, "~")]).toEqual([
    "[OK] party/db is backed up every night at 03:15, server time\n",
    "0 1 * * * /usr/bin/other\n15 3 * * * ~/party/backup-db.sh >> ~/party/backup-db.log 2>&1\n",
  ]);
});

test("downloads the newest backup", async () => {
  const vps = await startParty();
  await vps.write("party/backups/db-2026-01-01T03-15-00Z.sql.gz", "old");
  await vps.run("backup", "create", "party", "db");
  const folder = await mkdtemp(join(tmpdir(), "backups-"));
  const { exitCode } = await vps.run("backup", "download", "party", "db", folder);

  const names = await readdir(folder);
  expect([exitCode, names.length]).toEqual([0, 1]);
  expect(await readDump(join(folder, names[0] ?? ""))).toBe(DUMP);
});

test("lists the backups, the newest last", async () => {
  const vps = await startParty();
  const empty = await vps.run("backup", "list", "party", "db");
  await vps.write("party/backups/db-2026-01-02T03-15-00Z.sql.gz", "two");
  await vps.write("party/backups/db-2026-01-01T03-15-00Z.sql.gz", "one");
  const { output } = await vps.run("backup", "list", "party", "db");

  expect([empty.output, output]).toEqual([
    "[INFO] No backups of party/db yet\n",
    "db-2026-01-01T03-15-00Z.sql.gz\ndb-2026-01-02T03-15-00Z.sql.gz\n",
  ]);
});

test("puts a backup back, after a copy of what is there now", async () => {
  const vps = await startParty();
  await vps.run("backup", "create", "party", "db");
  const [name = ""] = await listBackups(vps);
  await Bun.sleep(1100);
  const { exitCode } = await vps.run("backup", "restore", "party", "db", name);

  expect([
    exitCode,
    await vps.read("restored.sql"),
    (await listBackups(vps)).length,
  ]).toEqual([0, DUMP, 2]);
});

test("does not touch the database when the copy before it fails", async () => {
  const vps = await startParty();
  await vps.run("backup", "create", "party", "db");
  const [name = ""] = await listBackups(vps);
  await vps.write("dump-broken", "");
  const { exitCode } = await vps.run("backup", "restore", "party", "db", name);

  expect([exitCode, await Bun.file(join(vps.home, "restored.sql")).exists()]).toEqual(
    [1, false],
  );
});

test.each([
  [
    "a file that is not a backup of this database",
    ["restore", "party", "db", "../../other.sql.gz"],
    "[ERROR] Not a backup of db: ../../other.sql.gz\n",
  ],
  [
    "a backup that is not there",
    ["restore", "party", "db", "db-2026-01-01T03-15-00Z.sql.gz"],
    "[ERROR] There is no backup db-2026-01-01T03-15-00Z.sql.gz\n",
  ],
  [
    "a service that is not a database",
    ["create", "party", "app"],
    "[ERROR] app is not a MySQL service of party\n",
  ],
])("refuses %s", async (_, args, message) => {
  const vps = await startParty();
  await vps.run("compose", "add", "party", "bun", "app");

  expect(await vps.run("backup", ...args)).toEqual({
    exitCode: 1,
    output: message,
  });
});
