import type { Check, Finding, Run } from "./check.js";
import { clock } from "./clock.js";
import { docker } from "./docker.js";
import { firewall } from "./firewall.js";
import { intruders } from "./intruders.js";
import { login } from "./login.js";
import { ports } from "./ports.js";
import { updates } from "./updates.js";

export type { Finding, Level, Run } from "./check.js";

export const CHECKS: Check[] = [
  login,
  firewall,
  ports,
  intruders,
  updates,
  docker,
  clock,
];

export async function runCheck(
  { topic, judge }: Check,
  run: Run,
  user: string
): Promise<Finding[]> {
  try {
    return await judge(run, user);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return [
      { level: "fail", message: `${topic} could not be checked: ${reason}` },
    ];
  }
}
