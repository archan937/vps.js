import { toFinding, type Check } from "./check.js";

const RULE = /^(.+?)\s{2,}(?:ALLOW|LIMIT)(?: IN)?\s+(.+)$/;
const SSH = /^(?:22(?:\/tcp)?|OpenSSH)(?: \(OpenSSH(?: \(v6\))?\))?(?: \(v6\))?$/;
const WEB = /^(?:80|443|80,443)(?:\/(?:tcp|udp))?(?: \(v6\))?$/;

export const firewall: Check = {
  topic: "Firewall",
  judge: async (run) => {
    const status = await run("sudo -n ufw status verbose");
    const isActive = /^Status: active$/m.test(status);
    if (!isActive) {
      return [toFinding(false, "", "The firewall is off")];
    }
    const rules = status
      .split("\n")
      .flatMap((line) => line.trim().match(RULE)?.[1] ?? []);
    const others = rules.filter((rule) => !SSH.test(rule) && !WEB.test(rule));
    const boot = await run("systemctl is-enabled ufw || true");
    return [
      toFinding(
        /^Default: (?:deny|reject) \(incoming\)/m.test(status),
        "The firewall closes every port that has no rule",
        "The firewall lets in everything that has no rule"
      ),
      toFinding(
        others.length === 0,
        "The firewall opens no other ports than those of SSH and the web server",
        `The firewall also opens: ${others.join(", ")}`
      ),
      toFinding(
        rules.some((rule) => SSH.test(rule)),
        "The firewall lets SSH in",
        "The firewall has no rule for SSH"
      ),
      toFinding(
        boot === "enabled",
        "The firewall starts with the server",
        "The firewall does not start with the server"
      ),
    ];
  },
};
