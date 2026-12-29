import { toFinding, type Check } from "./check.js";

export const clock: Check = {
  topic: "Clock",
  judge: async (run) => {
    const timezone = await run("timedatectl show --property=Timezone --value");
    const services = await run(
      "systemctl is-active ntpsec ntp chrony systemd-timesyncd || true"
    );
    return [
      { level: "ok", message: `The timezone is ${timezone}` },
      toFinding(
        services.split("\n").includes("active"),
        "The clock is kept right",
        "Nothing keeps the clock right",
        "warn"
      ),
    ];
  },
};
