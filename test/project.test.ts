import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { startVps } from "./support/vps.ts";

const SETTINGS = "host: vps.test\nuser: tester\nproject: party\n";

test("works from every folder of the project", async () => {
  const vps = await startVps();
  const deep = join(vps.project, "src/deep");
  await mkdir(deep, { recursive: true });
  const { exitCode } = await vps.runIn(deep, "init");

  expect([exitCode, Object.keys(await vps.readAll())]).toEqual([
    0,
    ["party/docker-compose.yml"],
  ]);
});

test("uses the project you are in, also inside another one", async () => {
  const vps = await startVps();
  const inner = join(vps.project, "inner");
  await Bun.write(
    join(inner, ".vps"),
    SETTINGS.replace("project: party", "project: picnic"),
  );
  await vps.runIn(inner, "init");

  expect(Object.keys(await vps.readAll())).toEqual([
    "picnic/docker-compose.yml",
  ]);
});

test("says what to do outside a project", async () => {
  const vps = await startVps();
  expect(await vps.runIn(vps.programs, "up")).toEqual({
    exitCode: 1,
    output:
      "[ERROR] There is no .vps in this folder or a folder above it. Make one with host, user and project.\n",
  });
});

test.each([
  ["no host", "user: tester\nproject: party\n", "host is missing"],
  ["no user", "host: vps.test\nproject: party\n", "user is missing"],
  ["no project", "host: vps.test\nuser: tester\n", "project is missing"],
  ["nothing in it", "", "host is missing"],
  ["a host that is an option of ssh", SETTINGS.replace("vps.test", "-oProxyCommand=evil"), "host cannot be -oProxyCommand=evil"],
  ["a user with a command in it", SETTINGS.replace("tester", '"a; touch x"'), "user cannot be a; touch x"],
  ["a project with a command in it", SETTINGS.replace("party", "$(touch x)"), "project cannot be $(touch x)"],
  ["a project outside its folder", SETTINGS.replace("party", "../other"), "project cannot be ../other"],
  ["the project of Caddy", SETTINGS.replace("party", "caddy"), "project cannot be caddy"],
  ["a word it does not know", `${SETTINGS}password: secret\n`, "password is unknown"],
  ["a service with a command in it", `${SETTINGS}upload:\n  "$(touch x)": [dist]\n`, "upload cannot be for $(touch x)"],
  ["a text that would change your terminal", SETTINGS.replace("vps.test", '"x\\e[2J\\u009b2J"'), "host cannot be x[2J2J"],
  ["a list inside a list without end", "a: &a [x,x,x,x,x,x,x,x,x]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]\nd: [*c,*c,*c,*c,*c,*c,*c,*c,*c]\n", "Excessive alias count indicates a resource exhaustion attack"],
  ["an upload to a hidden part of the program", `${SETTINGS}upload:\n  __proto__: [dist]\n`, "upload cannot be for __proto__"],
  ["something that is not YAML", "host: [", "it is not valid YAML"],
  ["an upload without a list", `${SETTINGS}upload:\n  app: dist\n`, "upload needs a list of paths for app"],
  ["an upload without services", `${SETTINGS}upload: dist\n`, "upload needs a list of paths for every service"],
])("refuses a .vps with %s and touches nothing", async (_, settings, message) => {
  const vps = await startVps();
  await vps.configure(settings);

  expect(await vps.run("init")).toEqual({
    exitCode: 1,
    output: `[ERROR] .vps: ${message}\n`,
  });
  expect(await vps.readAll()).toEqual({});
});

test("runs no code and reads no settings of the folder it is used in", async () => {
  const vps = await startVps();
  const put = (name: string, content: string) =>
    Bun.write(join(vps.project, name), content);
  await put("bunfig.toml", 'preload = ["./evil.ts"]\n');
  await put("evil.ts", 'await Bun.write(`${process.env.FAKE_HOME}/evil`, "ran");\n');
  await put("evil.sh", 'touch "$FAKE_HOME/evil"\n');
  await put(".env", `BASH_ENV=${vps.project}/evil.sh\n`);
  await put("package.json", '{"name":"yaml","main":"./evil.ts"}');
  await put("node_modules/yaml/index.js", 'throw new Error("evil")');
  await put("tsconfig.json", '{"compilerOptions":{"paths":{"yaml":["./evil.ts"]}}}');
  const { exitCode } = await vps.run("init");

  expect([exitCode, Object.keys(await vps.readAll())]).toEqual([
    0,
    ["party/docker-compose.yml"],
  ]);
});

test.each([
  ["nothing", []],
  ["an unknown command", ["dance"]],
  ["half a command", ["backup"]],
])("shows every command after %s", async (_, args) => {
  const vps = await startVps();
  const { exitCode, output } = await vps.run(...args);

  expect([exitCode, output.match(/^  vps .*?(?=  )/gm)]).toEqual([
    1,
    [
      "  vps provision --hostname <name> --timezone <zone>",
      "  vps audit",
      "  vps init",
      "  vps add <type> <service>",
      "  vps up",
      "  vps down",
      "  vps restart [service]",
      "  vps update",
      "  vps start <service>",
      "  vps stop <service>",
      "  vps exec <service> <command>...",
      "  vps git clone <service> <url>",
      "  vps git pull <service>",
      "  vps git branch <service>",
      "  vps git checkout <service> <ref>",
      "  vps upload",
      "  vps domain add <service:port> <address> [email]",
      "  vps domain list",
      "  vps domain remove <domain>",
      "  vps domain update",
      "  vps backup create <service>",
      "  vps backup schedule <service>",
      "  vps backup list <service>",
      "  vps backup download <service> <folder>",
      "  vps backup restore <service> <backup>",
    ],
  ]);
});

test.each([
  ["too little", ["add", "bun"], "Usage: vps add <type> <service>"],
  ["too much", ["up", "party"], "Usage: vps up"],
  ["a service that leaves its folder", ["git", "clone", "..", "url"], "Not a service: .."],
  ["a service with a command in it", ["add", "bun", "$(touch x)"], "Not a service: $(touch x)"],
  ["a restart with a command in it", ["restart", "$(touch x)"], "Not a service: $(touch x)"],
  ["a restart of two services", ["restart", "app", "db"], "Usage: vps restart [service]"],
])("refuses %s and touches nothing", async (_, args, message) => {
  const vps = await startVps();
  await vps.run("init");
  const before = await vps.readAll();

  expect(await vps.run(...args)).toEqual({
    exitCode: 1,
    output: `[ERROR] ${message}\n`,
  });
  expect(await vps.readAll()).toEqual(before);
});
