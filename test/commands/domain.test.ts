import { expect, test } from "bun:test";
import yaml from "yaml";
import { startVps, type Vps } from "../support/vps.ts";

const startParty = async (): Promise<Vps> => {
  const vps = await startVps();
  await vps.run("init");
  await vps.run("add", "bun", "app");
  return vps;
};

const addDomain = (vps: Vps, target = "app:4100") =>
  vps.run("domain", "add", target, "https://party.test", "me@party.test");

test("serves an app over https on its domain", async () => {
  const vps = await startParty();
  const { exitCode, output } = await addDomain(vps);

  expect({ exitCode, output }).toEqual({
    exitCode: 0,
    output: "[OK] https://party.test now leads to app:4100\n",
  });
  expect(await vps.read("caddy/config/Caddyfile")).toBe(
    "import sites/*.caddy\n",
  );
  expect(await vps.read("caddy/config/sites/party.test.caddy")).toBe(
    `https://party.test {
	tls me@party.test
	encode
	reverse_proxy app:4100 {
		lb_try_duration 30s
	}
}
`,
  );
  expect(yaml.parse(await vps.read("caddy/docker-compose.yml"))).toEqual({
    services: {
      caddy: {
        image: "caddy:2",
        container_name: "caddy",
        userns_mode: "host",
        cap_drop: ["ALL"],
        cap_add: ["NET_BIND_SERVICE"],
        security_opt: ["no-new-privileges:true"],
        ports: ["80:80", "443:443", "443:443/udp"],
        volumes: [
          `${vps.home}/caddy/config:/etc/caddy:ro`,
          "caddy_data:/data",
          "caddy_config:/config",
        ],
        networks: ["web"],
        restart: "unless-stopped",
      },
    },
    networks: { web: { name: "web", external: true } },
    volumes: { caddy_data: null, caddy_config: null },
  });
});

test("lets Caddy reach the app and nothing else of the project", async () => {
  const vps = await startParty();
  await vps.run("add", "mysql", "db");
  await addDomain(vps);

  const { services, networks } = yaml.parse(
    await vps.read("party/docker-compose.yml"),
  );
  expect([services.app.networks, services.db.networks, networks]).toEqual([
    ["default", "web"],
    ["default"],
    {
      default: { name: "party_network" },
      web: { name: "web", external: true },
    },
  ]);
});

test("lets Caddy reach an app that was already running", async () => {
  const vps = await startParty();
  await vps.run("up");
  await addDomain(vps);

  const { services } = yaml.parse(await vps.read("running/party/app"));
  expect(services.app.networks).toEqual(["default", "web"]);
});

test("does not start an app that is not running", async () => {
  const vps = await startParty();
  await addDomain(vps);

  expect(
    Object.keys(await vps.readAll()).filter((path) =>
      path.startsWith("running/party/"),
    ),
  ).toEqual([]);
});

test("leaves out the certificate for a domain on http", async () => {
  const vps = await startParty();
  await vps.run("domain", "add", "app:4100", "http://party.test");

  expect(await vps.read("caddy/config/sites/party.test.caddy")).toBe(
    "http://party.test {\n\tencode\n\treverse_proxy app:4100 {\n\t\tlb_try_duration 30s\n\t}\n}\n",
  );
});

test("lists the domains and forgets a removed one", async () => {
  const vps = await startParty();
  await addDomain(vps);
  await vps.run("domain", "add", "app:4100", "http://fun.party.test");
  const before = await vps.run("domain", "list");
  const removed = await vps.run("domain", "remove", "party.test");
  const after = await vps.run("domain", "list");

  expect([before.output, removed.output, after.output]).toEqual([
    "http://fun.party.test -> app:4100\nhttps://party.test -> app:4100\n",
    "[OK] party.test is removed\n",
    "http://fun.party.test -> app:4100\n",
  ]);
});

test("says so when there are no domains", async () => {
  const vps = await startVps();
  expect(await vps.run("domain", "list")).toEqual({
    exitCode: 0,
    output: "[INFO] No domains yet\n",
  });
});

test.each([
  [
    "an address with something else in it",
    ["app:4100", "https://party.test/{evil}"],
    "[ERROR] Not a web address: https://party.test/{evil}\n",
  ],
  [
    "an email address with something else in it",
    ["app:4100", "https://party.test", "me@party.test {"],
    "[ERROR] Not an email address: me@party.test {\n",
  ],
  [
    "an app without a port",
    ["app", "https://party.test"],
    "[ERROR] Not a service with its port, such as app:3000: app\n",
  ],
  [
    "an unknown service",
    ["web:4100", "https://party.test"],
    "[ERROR] Project party has no service web\n",
  ],
  [
    "a service that only sounds known",
    ["constructor:4100", "https://party.test"],
    "[ERROR] Project party has no service constructor\n",
  ],
])("refuses %s and changes nothing", async (_, args, message) => {
  const vps = await startParty();
  const before = await vps.readAll();
  const outcome = await vps.run("domain", "add", ...args);

  expect([outcome, await vps.readAll()]).toEqual([
    { exitCode: 1, output: message },
    before,
  ]);
});

test("does not take a domain away from another app", async () => {
  const vps = await startParty();
  await vps.run("add", "bun", "blog");
  await addDomain(vps);
  const { exitCode, output } = await addDomain(vps, "blog:3000");

  expect([exitCode, output, (await vps.run("domain", "list")).output]).toEqual([
    1,
    "[ERROR] party.test already leads to app:4100, remove it first\n",
    "https://party.test -> app:4100\n",
  ]);
});

test("reports a failure when Caddy does not accept the domain", async () => {
  const vps = await startParty();
  await vps.write("caddy-broken", "");
  const { exitCode, output } = await addDomain(vps);

  expect([exitCode, output.includes("[OK]")]).toEqual([1, false]);
  expect((await vps.run("domain", "list")).output).toBe(
    "[INFO] No domains yet\n",
  );
});

test("refuses to remove an unknown domain", async () => {
  const vps = await startParty();
  expect(await vps.run("domain", "remove", "party.test")).toEqual({
    exitCode: 1,
    output: "[ERROR] party.test is not a domain of this VPS\n",
  });
});

test("updates Caddy, which serves every project", async () => {
  const vps = await startParty();
  await addDomain(vps);
  await vps.write("running/caddy/caddy", "old version");
  await vps.write("registry", "new version");

  expect(await vps.run("domain", "update")).toEqual({
    exitCode: 0,
    output: "[OK] Up to date and running: caddy\n",
  });
  expect(await vps.read("running/caddy/caddy")).toBe("new version");
});
