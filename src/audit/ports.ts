import { toFinding, type Check } from "./check.js";

interface Port {
  name: string;
  address: string;
  program: string;
}

const EXPECTED = new Set([
  "tcp:22",
  "tcp:80",
  "tcp:443",
  "udp:443",
  "udp:68",
  "udp:123",
  "udp:546",
]);
const THIS_SERVER = /^(?:127\.|::1$|::ffff:127\.)/;
const PRIVATE_NETWORK =
  /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|fe80:|f[cd])/i;

const toPort = (line: string): Port[] => {
  const [protocol = "", , , , local = ""] = line.trim().split(/\s+/);
  const [, address = "", number = ""] =
    local.match(/^\[?([^\]%]*)(?:%[^\]:]*)?\]?(?:%[^:]*)?:(\d+)$/) ?? [];
  if (!number) {
    throw new Error(`Not a port: ${line}`);
  }
  const [, program = "unknown"] = line.match(/users:\(\("([^"]+)"/) ?? [];
  return THIS_SERVER.test(address)
    ? []
    : [{ name: `${protocol}:${number}`, address, program }];
};

const listNames = (ports: Port[]): string =>
  [...new Set(ports.map(({ name, program }) => `${name} (${program})`))].join(
    ", "
  );

export const ports: Check = {
  topic: "Open ports",
  judge: async (run) => {
    const output = await run("sudo -n ss -H -tulnp");
    const open = output.split("\n").filter(Boolean).flatMap(toPort);
    if (!open.some(({ name }) => name === "tcp:22")) {
      throw new Error("SSH is missing from the list of ports");
    }
    const others = open.filter(({ name }) => !EXPECTED.has(name));
    const [inside, outside] = [true, false].map((isPrivate) =>
      others.filter(({ address }) => PRIVATE_NETWORK.test(address) === isPrivate)
    );
    return [
      toFinding(
        outside?.length === 0,
        "Only SSH, the web server and the network of the server itself are open to the internet",
        `Open to the internet: ${listNames(outside ?? [])}`
      ),
      ...(inside?.length
        ? [
            toFinding(
              false,
              "",
              `Open to the private network of the server: ${listNames(inside)}`,
              "warn"
            ),
          ]
        : []),
    ];
  },
};
