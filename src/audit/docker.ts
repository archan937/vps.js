import { toFinding, type Check } from "./check.js";

export const docker: Check = {
  topic: "Docker",
  judge: async (run, user) => {
    const groups = (await run(`id -nG ${user}`)).split(/\s+/);
    const version = await run(
      "sudo -n docker version --format '{{.Server.Version}}'"
    );
    const security: string[] = JSON.parse(
      await run("sudo -n docker info --format '{{json .SecurityOptions}}'")
    );
    const settings = await run("cat /etc/docker/daemon.json || echo '{}'");
    const logs = JSON.parse(settings)["log-opts"] ?? {};
    return [
      toFinding(
        groups.includes("docker"),
        `Docker ${version} runs, and ${user} can use it`,
        `Docker ${version} runs, but ${user} cannot use it`
      ),
      toFinding(
        security.some((option) => /\bname=userns\b/.test(option)),
        "root in a container is not root on the server",
        "root in a container is also root on the server"
      ),
      toFinding(
        "max-size" in logs,
        "The logs of containers cannot fill the disk",
        "The logs of containers can fill the disk",
        "warn"
      ),
    ];
  },
};
