import { expect, test } from "bun:test";
import { startVps } from "../support/vps.ts";

const toLine = (port: number): string =>
  `LISTEN 0 4096 0.0.0.0:${port} 0.0.0.0:* users:(("docker-proxy",pid=1,fd=4))`;

const auditPorts = async (...ports: number[]): Promise<string[]> => {
  const vps = await startVps();
  await vps.write("listening", `${ports.map(toLine).join("\n")}\n`);
  const { output } = await vps.run("audit");
  return output
    .split("\n")
    .filter((line) => /^\[(OK|WARN)\] .*(exposed to all|internet-accessible)/.test(line));
};

test("accepts the ports of the web server", async () => {
  expect(await auditPorts(22, 80, 443)).toEqual([
    "[OK] Only SSH, the web server and essential system services (DNS, NTP) are exposed to all interfaces",
  ]);
});

test("warns about a database that is open to the internet", async () => {
  expect(await auditPorts(80, 3306)).toEqual([
    "[WARN] 1 internet-accessible service(s) listening on ports:",
  ]);
});

test.each([
  ["no", "[OK] Challenge-response authentication disabled"],
  [
    "yes",
    "[WARN] Challenge-response authentication enabled (should be 'no')",
  ],
])(
  "sees whether Ubuntu 24.04 asks for a password another way: %s",
  async (value, message) => {
    const vps = await startVps();
    await vps.write("sshd", `kbdinteractiveauthentication ${value}\n`);
    const { output } = await vps.run("audit");

    expect(
      output.split("\n").filter((line) => /^\[\w+\] Challenge/.test(line)),
    ).toEqual([message]);
  },
);
