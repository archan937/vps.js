import { toFinding, type Check } from "./check.js";

export const intruders: Check = {
  topic: "Fail2Ban",
  judge: async (run) => {
    const state = await run("systemctl is-active fail2ban || true");
    if (state !== "active") {
      return [toFinding(false, "", "Fail2Ban is not running")];
    }
    const jails = await run("sudo -n fail2ban-client status");
    const boot = await run("systemctl is-enabled fail2ban || true");
    return [
      toFinding(
        /Jail list:.*\bsshd\b/.test(jails),
        "Fail2Ban guards SSH",
        "Fail2Ban runs, but does not guard SSH"
      ),
      toFinding(
        boot === "enabled",
        "Fail2Ban starts with the server",
        "Fail2Ban does not start with the server"
      ),
    ];
  },
};
