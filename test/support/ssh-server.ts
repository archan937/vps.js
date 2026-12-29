import { $ } from "bun";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { startVps, type Vps } from "./vps.ts";

export interface SshServer extends Vps {
  forgetServer: () => Promise<void>;
  replaceServer: () => Promise<void>;
  listAgentAccess: () => Promise<string[]>;
  stop: () => Promise<void>;
}

const findFreePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

const makeKey = async (file: string): Promise<void> => {
  await $`rm -f ${file} ${file}.pub && ssh-keygen -q -t ed25519 -N ${""} -f ${file}`;
};

export const startSshServer = async (): Promise<SshServer> => {
  const folder = await mkdtemp("/tmp/vps-ssh-");
  const [port, agentSocket] = [await findFreePort(), join(folder, "agent")];
  const vps = await startVps(userInfo().username, {
    SSH_AUTH_SOCK: agentSocket,
  });
  const inFolder = (name: string): string => join(folder, name);
  await makeKey(inFolder("host"));
  await makeKey(inFolder("user"));
  const agent = Bun.spawn(["ssh-agent", "-D", "-a", agentSocket], {
    stdout: "ignore",
  });
  while ((await $`test -S ${agentSocket}`.nothrow().quiet()).exitCode !== 0) {
    await Bun.sleep(10);
  }
  await $`ssh-add -q ${inFolder("user")}`.env({
    ...process.env,
    SSH_AUTH_SOCK: agentSocket,
  });

  await writeFile(
    inFolder("command"),
    `#!/bin/bash
ssh-add -l >/dev/null 2>&1 && access=yes || access=no
echo "$access" >> "${folder}/access"
export HOME="${vps.home}" FAKE_HOME="${vps.home}" PATH="${vps.programs}:/usr/bin:/bin"
cd "$HOME"
exec bash -c "$SSH_ORIGINAL_COMMAND"
`,
  );
  await chmod(inFolder("command"), 0o755);
  await writeFile(
    inFolder("sshd_config"),
    `ListenAddress 127.0.0.1
Port ${port}
HostKey ${folder}/host
AuthorizedKeysFile ${folder}/user.pub
PidFile none
StrictModes no
UsePAM no
PasswordAuthentication no
ForceCommand ${folder}/command
`,
  );
  await writeFile(
    inFolder("ssh_config"),
    `Host vps.test
  HostName 127.0.0.1
  Port ${port}
  UserKnownHostsFile ${folder}/known_hosts
  ForwardAgent yes
`,
  );
  await writeFile(
    join(vps.programs, "ssh"),
    `#!/bin/bash\nexec /usr/bin/ssh -F "${folder}/ssh_config" "$@"\n`,
  );

  const listen = async () => {
    const server = Bun.spawn(
      ["/usr/sbin/sshd", "-D", "-f", inFolder("sshd_config")],
      { stderr: "ignore" },
    );
    while ((await $`nc -z 127.0.0.1 ${port}`.nothrow().quiet()).exitCode !== 0) {
      await Bun.sleep(10);
    }
    return server;
  };
  let server = await listen();
  const hostKey = await Bun.file(inFolder("host.pub")).text();
  await writeFile(inFolder("known_hosts"), `[127.0.0.1]:${port} ${hostKey}`);

  return {
    ...vps,
    forgetServer: () => writeFile(inFolder("known_hosts"), ""),
    replaceServer: async () => {
      server.kill();
      await server.exited;
      await makeKey(inFolder("host"));
      server = await listen();
    },
    listAgentAccess: async () => {
      const access = Bun.file(inFolder("access"));
      return (await access.exists())
        ? (await access.text()).trim().split("\n")
        : [];
    },
    stop: async () => {
      server.kill();
      agent.kill();
      await Promise.all([server.exited, agent.exited]);
    },
  };
};
