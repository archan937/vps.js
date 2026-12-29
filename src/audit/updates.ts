import { toFinding, type Check } from "./check.js";

const FRESH_DAYS = 7;

export const updates: Check = {
  topic: "Security updates",
  judge: async (run) => {
    const service = await run("systemctl is-enabled unattended-upgrades || true");
    const settings = await run("apt-config dump");
    const fresh = await run(
      `find /var/lib/apt/lists -maxdepth 1 -name '*-security_InRelease' -newerct '${FRESH_DAYS} days ago'`
    );
    const upgradable = await run("LC_ALL=C apt list --upgradable 2>/dev/null");
    const waiting = upgradable
      .split("\n")
      .filter((line) => /^\S+\/\S*-security\b/.test(line)).length;
    const restart = await run(
      "if [ -e /var/run/reboot-required ]; then echo yes; else echo no; fi"
    );
    return [
      toFinding(
        service === "enabled" &&
          /^APT::Periodic::Unattended-Upgrade "[1-9]\d*";$/m.test(settings) &&
          /^APT::Periodic::Update-Package-Lists "[1-9]\d*";$/m.test(settings),
        "The server installs security updates by itself",
        "The server does not install security updates by itself"
      ),
      toFinding(
        fresh !== "",
        `The server looked for security updates in the last ${FRESH_DAYS} days`,
        `The server did not look for security updates in the last ${FRESH_DAYS} days`
      ),
      toFinding(
        waiting === 0,
        "No security updates are waiting",
        `${waiting} security updates are waiting`,
        "warn"
      ),
      toFinding(
        restart === "no",
        "No update needs a restart",
        "An update needs a restart of the server: sudo reboot",
        "warn"
      ),
    ];
  },
};
