import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { $ } from "bun";
import { join } from "node:path";
import { startVps } from "../support/vps.ts";

const NETWORK = "vps-restart-test";
const CADDY = "vps-restart-caddy";
const APP = "vps-restart-app";
const SLOW_START =
  "sleep 4 && exec bun -e 'Bun.serve({ port: 4100, fetch: () => new Response(\"party\") })'";

setDefaultTimeout(110_000);

const remove = async (): Promise<void> => {
  await $`docker rm -f ${CADDY} ${APP}`.quiet().nothrow();
  await $`docker network rm ${NETWORK}`.quiet().nothrow();
};

let address: string;

const visit = async (): Promise<string> => {
  const response = await fetch(address, { headers: { host: "party.test" } });
  return `${response.status} ${await response.text()}`;
};

beforeAll(async () => {
  await remove();
  const vps = await startVps();
  await vps.run("init");
  await vps.run("add", "bun", "app");
  await vps.run("domain", "add", "app:4100", "http://party.test");
  const config = join(vps.home, "caddy/config");
  await $`docker network create ${NETWORK}`.quiet();
  await $`docker run -d --init --name ${APP} --network ${NETWORK} --network-alias app oven/bun:1 sh -c ${SLOW_START}`.quiet();
  await $`docker run -d --name ${CADDY} --network ${NETWORK} -p 127.0.0.1::80 -v ${config}:/etc/caddy:ro caddy:2`.quiet();
  const port = (await $`docker port ${CADDY} 80`.text()).trim();
  address = `http://${port}/`;
  while ((await visit().catch(String)) !== "200 party") {
    await Bun.sleep(200);
  }
});

afterAll(remove);

test("lets a visitor wait for an app that restarts, instead of an error", async () => {
  const restart = Bun.spawn(["docker", "restart", APP], { stdout: "ignore" });
  const visits: Promise<string>[] = [];
  for (let count = 0; count < 30; count += 1) {
    visits.push(visit());
    await Bun.sleep(200);
  }
  expect(await restart.exited).toBe(0);
  expect([...new Set(await Promise.all(visits))]).toEqual(["200 party"]);
});
