import { afterAll, beforeAll, expect, test } from "bun:test";
import { $ } from "bun";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const IMAGE = "vps-provision-test";
const MINUTES = 60_000;
const containers: string[] = [];

const startUbuntu = async (): Promise<string> => {
  const id = (await $`docker run -d --rm ${IMAGE}`.text()).trim();
  containers.push(id);
  return id;
};

const inside = (id: string, script: string) =>
  $`docker exec ${id} bash -c ${script}`.nothrow().quiet();

const provision = async (id: string): Promise<{ exitCode: number; output: string }> => {
  const programs = await mkdtemp(join(tmpdir(), "provision-"));
  await Bun.write(
    join(programs, "ssh-copy-id"),
    `#!/bin/bash\nexec docker exec ${id} cp /key.pub /root/.ssh/authorized_keys\n`,
  );
  await Bun.write(
    join(programs, "ssh"),
    `#!/bin/bash\nif [ "$1" = "-G" ]; then echo "identityfile ${programs}/key"; exit; fi\nexec docker exec -i ${id} bash -c "\${@: -1}"\n`,
  );
  await $`chmod 755 ${programs}/ssh ${programs}/ssh-copy-id`;
  await Bun.write(join(programs, "key.pub"), "");
  await Bun.write(
    join(programs, ".vps"),
    "host: vps.test\nuser: tester\nproject: party\n",
  );
  const vps = join(import.meta.dir, "../../bin/vps");
  const run = await $`${vps} provision --hostname party --timezone Europe/Amsterdam`
    .cwd(programs)
    .env({
      ...process.env,
      PATH: `${programs}:${process.env.PATH}`,
      NO_COLOR: "1",
    })
    .nothrow()
    .quiet();
  return { exitCode: run.exitCode, output: `${run.stdout}${run.stderr}` };
};

const logIn = async (id: string, user: string, ...options: string[]) => {
  const { stdout, stderr } = await inside(
    id,
    `ssh -i /key -o BatchMode=yes -o StrictHostKeyChecking=no -o LogLevel=ERROR ${options.join(" ")} ${user}@localhost whoami`,
  );
  return `${stdout}${stderr}`.trim();
};

beforeAll(async () => {
  await $`docker build -q -t ${IMAGE} ${import.meta.dir}`.quiet();
}, 5 * MINUTES);

afterAll(async () => {
  await $`docker rm -fv ${containers}`.nothrow().quiet();
  await $`docker image rm ${IMAGE}`.nothrow().quiet();
});

test.concurrent(
  "sets up a server that only its user can enter, with a key, whatever the provider had set",
  async () => {
    const id = await startUbuntu();
    await inside(
      id,
      `printf "PermitRootLogin yes\\nPasswordAuthentication yes\\nKbdInteractiveAuthentication yes\\n" > /etc/ssh/sshd_config.d/50-cloud-init.conf`,
    );
    const { exitCode, output } = await provision(id);
    expect([exitCode, exitCode === 0 ? "" : output.slice(-1500)]).toEqual([0, ""]);
    await inside(id, "/usr/sbin/sshd");

    expect(await logIn(id, "tester")).toBe("tester");
    expect(await logIn(id, "root")).toBe(
      "root@localhost: Permission denied (publickey).",
    );
    expect(await logIn(id, "tester", "-o PubkeyAuthentication=no")).toBe(
      "tester@localhost: Permission denied (publickey).",
    );

    const compose = await inside(
      id,
      "docker compose version >/dev/null && dpkg -S $(find / -name docker-compose -type f 2>/dev/null)",
    );
    expect(compose.stdout.toString()).toBe(
      "docker-compose-plugin: /usr/libexec/docker/cli-plugins/docker-compose\n",
    );
    const lazydocker = await inside(id, "lazydocker --version | head -1");
    expect(lazydocker.stdout.toString()).toBe("Version: 0.25.2\n");

    expect((await provision(id)).exitCode).toBe(0);
  },
  8 * MINUTES,
);

test.concurrent(
  "stops when the provider lets somebody else in",
  async () => {
    const id = await startUbuntu();
    await inside(id, `echo "AllowUsers support" > /etc/ssh/sshd_config.d/50-provider.conf`);
    const { exitCode, output } = await provision(id);

    expect([exitCode, output.split("\n").filter((line) => line.startsWith("[ERROR]"))]).toEqual([
      1,
      [
        "[ERROR] Another file in /etc/ssh/sshd_config.d lets more users in than tester.",
        "[ERROR] Provisioning stopped, because SSH is not secure yet.",
        "[ERROR] Provisioning failed",
      ],
    ]);
  },
  8 * MINUTES,
);

test.concurrent(
  "installs no LazyDocker that was changed on the way",
  async () => {
    const id = await startUbuntu();
    await inside(
      id,
      `cat > /fake/curl <<'EOF'
#!/bin/bash
case "$*" in
  *lazydocker*) echo forged > /tmp/lazydocker && tar -czf "\${@: -1}" -C /tmp lazydocker ;;
  *) exec /usr/bin/curl "$@" ;;
esac
EOF
chmod 755 /fake/curl`,
    );
    const { exitCode, output } = await provision(id);
    const { stdout } = await inside(id, "ls /usr/local/bin");

    expect([exitCode, stdout.toString()]).toEqual([1, ""]);
    expect(output.split("\n").filter((line) => line.startsWith("[ERROR]"))).toEqual([
      "[ERROR] The download of LazyDocker is not the published one. Provisioning stopped.",
      "[ERROR] Provisioning failed",
    ]);
  },
  8 * MINUTES,
);
