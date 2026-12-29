import { expect, test } from "bun:test";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import yaml from "yaml";
import { startVps } from "../support/vps.ts";

test("starts a Bun app in production, with the packages of its lockfile", async () => {
  const vps = await startVps();
  await vps.run("compose", "init", "party");
  await vps.run("compose", "add", "party", "bun", "app");

  expect(yaml.parse(await vps.read("party/docker-compose.yml"))).toEqual({
    services: {
      app: {
        image: "oven/bun:latest",
        container_name: "app",
        userns_mode: "host",
        init: true,
        working_dir: "/app",
        volumes: [`${vps.home}/party/apps/app:/app`, "/app/node_modules"],
        command: [
          "sh",
          "-c",
          "bun install --frozen-lockfile && exec bun run start",
        ],
        networks: ["default"],
        restart: "unless-stopped",
        environment: { NODE_ENV: "production" },
      },
    },
    networks: { default: { name: "party_network" } },
    volumes: {},
  });
});

test("gives every MySQL its own secret passwords, outside the compose file", async () => {
  const vps = await startVps();
  await vps.run("compose", "init", "party");
  const { output } = await vps.run("compose", "add", "party", "mysql", "db");
  await vps.run("compose", "add", "party", "mysql", "stats-db");

  const { services } = yaml.parse(await vps.read("party/docker-compose.yml"));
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

test("keeps the passwords of a database that is added again", async () => {
  const vps = await startVps();
  await vps.run("compose", "init", "party");
  await vps.write("party/.env", "DB_ROOT_PASSWORD=old\nDB_PASSWORD=older\n");
  await vps.run("compose", "add", "party", "mysql", "db");

  expect(await vps.read("party/.env")).toBe(
    "DB_ROOT_PASSWORD=old\nDB_PASSWORD=older\n",
  );
});
