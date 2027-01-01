import { expect, test } from "bun:test";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import yaml from "yaml";
import { startVps, type Vps } from "../support/vps.ts";

test("starts a Bun app in production, with the packages of its lockfile", async () => {
  const vps = await startVps();
  await vps.run("init");
  await vps.run("add", "bun", "app");

  expect(yaml.parse(await vps.read("party/docker-compose.yml"))).toEqual({
    services: {
      app: {
        image: "oven/bun:1",
        container_name: "app",
        userns_mode: "host",
        user: `${process.getuid?.()}:${process.getgid?.()}`,
        cap_drop: ["ALL"],
        security_opt: ["no-new-privileges:true"],
        init: true,
        working_dir: "/app",
        volumes: [`${vps.home}/party/apps/app:/app`],
        command: [
          "sh",
          "-c",
          "bun install --frozen-lockfile && exec bun run start",
        ],
        networks: ["default"],
        restart: "unless-stopped",
        environment: { NODE_ENV: "production", HOME: "/tmp" },
      },
    },
    networks: { default: { name: "party_network" } },
    volumes: {},
  });
});

test("gives every MySQL its own secret passwords, outside the compose file", async () => {
  const vps = await startVps();
  await vps.run("init");
  const { output } = await vps.run("add", "mysql", "db");
  await vps.run("add", "mysql", "stats-db");

  const { services } = yaml.parse(await vps.read("party/docker-compose.yml"));
  expect(services.db.image).toBe("mysql:8.4");
  expect(services.db.environment).toEqual({
    MYSQL_ROOT_PASSWORD: "${DB_ROOT_PASSWORD}",
    MYSQL_DATABASE: "db_db",
    MYSQL_USER: "db_user",
    MYSQL_PASSWORD: "${DB_PASSWORD}",
  });

  const lines = (await vps.read("party/.env")).trimEnd().split("\n");
  expect(lines.map((line) => line.replace(/=[0-9a-f]{48}$/, "=secret"))).toEqual(
    [
      "DB_ROOT_PASSWORD=secret",
      "DB_PASSWORD=secret",
      "STATS_DB_ROOT_PASSWORD=secret",
      "STATS_DB_PASSWORD=secret",
    ],
  );
  const passwords = lines.map((line) => line.split("=")[1] ?? "");
  expect(new Set(passwords).size).toBe(4);
  expect(passwords.filter((password) => output.includes(password))).toEqual([]);
  expect((await stat(join(vps.home, "party/.env"))).mode & 0o777).toBe(0o600);
});

test("adds Umami with a database of its own, both out of reach from outside", async () => {
  const vps = await startVps();
  await vps.run("init");
  const { output } = await vps.run("add", "umami", "stats");

  expect(yaml.parse(await vps.read("party/docker-compose.yml"))).toEqual({
    services: {
      stats: {
        image: "ghcr.io/umami-software/umami:3",
        container_name: "stats",
        init: true,
        cap_drop: ["ALL"],
        security_opt: ["no-new-privileges:true"],
        environment: {
          DATABASE_URL:
            "postgresql://umami:${STATS_DB_PASSWORD}@stats-db:5432/umami",
          APP_SECRET: "${STATS_SECRET}",
          SALT_ROTATION: "day",
          PRIVATE_MODE: "1",
        },
        depends_on: { "stats-db": { condition: "service_healthy" } },
        networks: ["default"],
        restart: "unless-stopped",
        healthcheck: {
          test: ["CMD", "curl", "-f", "http://localhost:3000/api/heartbeat"],
          interval: "10s",
          timeout: "5s",
          retries: 5,
        },
      },
      "stats-db": {
        image: "postgres:18-alpine",
        container_name: "stats-db",
        security_opt: ["no-new-privileges:true"],
        environment: {
          POSTGRES_DB: "umami",
          POSTGRES_USER: "umami",
          POSTGRES_PASSWORD: "${STATS_DB_PASSWORD}",
        },
        volumes: ["stats-db_data:/var/lib/postgresql"],
        networks: ["default"],
        restart: "unless-stopped",
        healthcheck: {
          test: ["CMD", "pg_isready", "-U", "umami", "-d", "umami"],
          interval: "10s",
          timeout: "5s",
          retries: 5,
        },
      },
    },
    networks: { default: { name: "party_network" } },
    volumes: { "stats-db_data": {} },
  });

  const lines = (await vps.read("party/.env")).trimEnd().split("\n");
  expect(lines.map((line) => line.replace(/=[0-9a-f]{48}$/, "=secret"))).toEqual(
    ["STATS_SECRET=secret", "STATS_DB_PASSWORD=secret"],
  );
  const secrets = lines.map((line) => line.split("=")[1] ?? "");
  expect(secrets.filter((secret) => output.includes(secret))).toEqual([]);
});

test("adds nothing when the database of Umami would replace another service", async () => {
  const vps = await startVps();
  await vps.run("init");
  await vps.run("add", "mysql", "stats-db");
  const before = await vps.read("party/docker-compose.yml");
  const { exitCode, output } = await vps.run("add", "umami", "stats");

  expect([exitCode, output]).toEqual([
    1,
    "[WARN] Service 'stats-db' already exists in docker-compose.yml\n",
  ]);
  expect(await vps.read("party/docker-compose.yml")).toBe(before);
});

test("keeps the passwords of a database that is added again", async () => {
  const vps = await startVps();
  await vps.run("init");
  await vps.write("party/.env", "DB_ROOT_PASSWORD=old\nDB_PASSWORD=older\n");
  await vps.run("add", "mysql", "db");

  expect(await vps.read("party/.env")).toBe(
    "DB_ROOT_PASSWORD=old\nDB_PASSWORD=older\n",
  );
});

test("keeps the compose file from before a change, for its owner only", async () => {
  const vps = await startVps();
  await vps.run("init");
  const before = await vps.read("party/docker-compose.yml");
  await vps.run("add", "bun", "app");

  const [name = "", ...others] = await readdir(join(vps.home, "party/compose-backups"));
  expect(others).toEqual([]);
  expect(await vps.read(`party/compose-backups/${name}`)).toBe(before);
  const { mode } = await stat(join(vps.home, "party/compose-backups", name));
  expect(mode & 0o777).toBe(0o600);
});

const startOldParty = async (...services: string[]): Promise<Vps> => {
  const vps = await startVps();
  await vps.run("init");
  for (const service of services) {
    await vps.write(`running/party/${service}`, "old version");
  }
  return vps;
};

test("updates the services that are running", async () => {
  const vps = await startOldParty("app", "db");
  await vps.write("registry", "new version");

  expect(await vps.run("update")).toEqual({
    exitCode: 0,
    output: "[OK] Up to date and running: app, db\n",
  });
  expect([
    await vps.read("running/party/app"),
    await vps.read("running/party/db"),
  ]).toEqual(["new version", "new version"]);
});

test("starts nothing when a project that is stopped is updated", async () => {
  const vps = await startOldParty();
  await vps.write("registry", "new version");
  const before = await vps.readAll();

  expect(await vps.run("update")).toEqual({
    exitCode: 0,
    output: "[INFO] Nothing of party is running, so there is nothing to update\n",
  });
  expect(await vps.readAll()).toEqual(before);
});

test("leaves the old version running when the new one cannot be fetched", async () => {
  const vps = await startOldParty("app");
  const { exitCode, output } = await vps.run("update");

  expect([exitCode, output.includes("[OK]")]).toEqual([1, false]);
  expect(await vps.read("running/party/app")).toBe("old version");
});

test("reports a new version that does not stay up", async () => {
  const vps = await startOldParty("app");
  await vps.write("registry", "new version");
  await vps.write("crashes", "");
  const { exitCode, output } = await vps.run("update");

  expect([exitCode, output.includes("[OK]")]).toEqual([1, false]);
});

test("adds a service with any name, also one that JavaScript knows", async () => {
  const vps = await startVps();
  await vps.run("init");
  await vps.run("add", "bun", "constructor");

  const { services } = yaml.parse(await vps.read("party/docker-compose.yml"));
  expect(Object.keys(services)).toEqual(["constructor"]);
});

test.each([
  ["one service and leaves the others running", ["app"], "restart app\n", "[INFO] Restarting service 'app' in project 'party' on VPS\n[OK] Service 'app' restarted successfully\n"],
  ["the whole project", [], "restart\n", "[INFO] Restarting docker-compose project 'party' on VPS\n[OK] Project 'party' restarted successfully\n"],
])("restarts %s", async (_, args, restarts, message) => {
  const vps = await startVps();
  await vps.run("init");

  expect(await vps.run("restart", ...args)).toEqual({
    exitCode: 0,
    output: message,
  });
  expect(await vps.read("restarts")).toBe(restarts);
});
