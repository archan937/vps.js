import { toFinding, type Check, type Finding } from "./check.js";

const VISITOR = "host=visitor,addr=203.0.113.1";

const readSettings = (output: string, name: string): string[] =>
  output.split("\n").flatMap((line) => {
    const [key, ...values] = line.trim().toLowerCase().split(/\s+/);
    return key === name ? values : [];
  });

const isOff = (output: string, name: string): boolean =>
  readSettings(output, name).join() === "no";

const judgeSettings = (settings: string, user: string): Finding[] => {
  const users = readSettings(settings, "allowusers");
  const questions = [
    "kbdinteractiveauthentication",
    "challengeresponseauthentication",
  ].flatMap((name) => readSettings(settings, name));
  return [
    toFinding(
      isOff(settings, "passwordauthentication") &&
        questions.length > 0 &&
        questions.every((value) => value === "no"),
      `${user} cannot log in with a password`,
      `${user} can log in with a password`
    ),
    toFinding(
      users.join() === user.toLowerCase(),
      `Only ${user} can log in`,
      `SSH lets in: ${users.join(", ") || "everybody"}`
    ),
    toFinding(
      isOff(settings, "usedns"),
      "SSH logs in without a slow DNS lookup",
      "SSH does a DNS lookup that makes logging in slow",
      "warn"
    ),
  ];
};

export const login: Check = {
  topic: "SSH",
  judge: async (run, user) => {
    const [asRoot, asUser] = [
      await run(`sudo -n sshd -T -C user=root,${VISITOR}`),
      await run(`sudo -n sshd -T -C user=${user},${VISITOR}`),
    ];
    return [
      toFinding(
        isOff(asRoot, "permitrootlogin"),
        "root cannot log in",
        "root can log in"
      ),
      ...judgeSettings(asUser, user),
    ];
  },
};
