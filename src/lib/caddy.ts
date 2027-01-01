import {
  getProjectDir,
  readCompose,
  toSSHOptions,
  writeCompose,
  type Vps,
} from "./compose.js";
import { sshExecQuiet, sshExecStdout } from "./ssh.js";

export const CADDY = "caddy";
const NETWORK = "web";
const RESTART_SECONDS = 30;
const WEB_NETWORK = { name: NETWORK, external: true };
const SITE = /^(https?:\/\/\S+) \{[^]*reverse_proxy (\S+)/;

export interface Site {
  scheme: string;
  domain: string;
  target: string;
  email?: string;
}

const toSiteConfig = ({ scheme, domain, target, email }: Site): string =>
  [
    `${scheme}://${domain} {`,
    ...(email ? [`\ttls ${email}`] : []),
    "\tencode",
    `\treverse_proxy ${target} {`,
    `\t\tlb_try_duration ${RESTART_SECONDS}s`,
    "\t}",
    "}\n",
  ].join("\n");

const getSitesDir = async (vps: Vps): Promise<string> =>
  `${await getProjectDir(CADDY, vps)}/config/sites`;

const reloadCaddy = async (vps: Vps): Promise<void> => {
  await sshExecStdout(
    `cd "${await getProjectDir(CADDY, vps)}" && docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile`,
    toSSHOptions(vps)
  );
};

export async function startCaddy(vps: Vps): Promise<void> {
  const folder = await getProjectDir(CADDY, vps);
  await writeCompose(
    CADDY,
    {
      services: {
        [CADDY]: {
          image: "caddy:2",
          container_name: CADDY,
          userns_mode: "host",
          cap_drop: ["ALL"],
          cap_add: ["NET_BIND_SERVICE"],
          security_opt: ["no-new-privileges:true"],
          ports: ["80:80", "443:443", "443:443/udp"],
          volumes: [
            `${folder}/config:/etc/caddy:ro`,
            "caddy_data:/data",
            "caddy_config:/config",
          ],
          networks: [NETWORK],
          restart: "unless-stopped",
        },
      },
      networks: { [NETWORK]: WEB_NETWORK },
      volumes: { caddy_data: {}, caddy_config: {} },
    },
    vps
  );
  await sshExecStdout(
    `mkdir -p "${folder}/config/sites" && echo "import sites/*.caddy" > "${folder}/config/Caddyfile"`,
    toSSHOptions(vps)
  );
  await sshExecStdout(
    `docker network inspect ${NETWORK} >/dev/null 2>&1 || docker network create --ipv6 ${NETWORK}`,
    toSSHOptions(vps)
  );
  await sshExecStdout(
    `cd "${folder}" && docker compose up -d --wait`,
    toSSHOptions(vps)
  );
}

export async function connectService(
  project: string,
  service: string,
  vps: Vps
): Promise<void> {
  const compose = await readCompose(project, vps);
  const settings = compose.services?.[service];
  const networks = settings?.networks ?? ["default"];
  await writeCompose(
    project,
    {
      ...compose,
      services: {
        ...compose.services,
        [service]: {
          ...settings,
          networks: [...new Set([...networks, NETWORK])],
        },
      },
      networks: { ...compose.networks, [NETWORK]: WEB_NETWORK },
    },
    vps
  );
  await sshExecStdout(
    `cd "${await getProjectDir(project, vps)}" && if [ -n "$(docker compose ps -q ${service})" ]; then docker compose up -d ${service}; fi`,
    toSSHOptions(vps)
  );
}

export async function listSites(vps: Vps): Promise<Site[]> {
  const configs = await sshExecStdout(
    `for site in "${await getSitesDir(vps)}"/*.caddy; do [ ! -f "$site" ] || { cat "$site"; printf '\\0'; }; done`,
    toSSHOptions(vps)
  );
  return configs.split("\0").flatMap((config) => {
    const [, address = "", target = ""] = config.trim().match(SITE) ?? [];
    const [scheme = "", domain = ""] = address.split("://");
    return domain ? [{ scheme, domain, target }] : [];
  });
}

export async function addSite(site: Site, vps: Vps): Promise<void> {
  const file = `${await getSitesDir(vps)}/${site.domain}.caddy`;
  await sshExecStdout(
    `cat > "${file}"`,
    toSSHOptions(vps),
    toSiteConfig(site)
  );
  try {
    await reloadCaddy(vps);
  } catch (error) {
    await sshExecQuiet(`rm "${file}"`, toSSHOptions(vps));
    throw error;
  }
}

export async function removeSite(domain: string, vps: Vps): Promise<void> {
  await sshExecStdout(
    `rm "${await getSitesDir(vps)}/${domain}.caddy"`,
    toSSHOptions(vps)
  );
  await reloadCaddy(vps);
}
