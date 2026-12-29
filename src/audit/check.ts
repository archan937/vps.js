export type Level = "ok" | "warn" | "fail";

export interface Finding {
  level: Level;
  message: string;
}

export type Run = (command: string) => Promise<string>;

export interface Check {
  topic: string;
  judge: (run: Run, user: string) => Promise<Finding[]>;
}

export const toFinding = (
  isGood: boolean,
  good: string,
  bad: string,
  level: Level = "fail"
): Finding =>
  isGood ? { level: "ok", message: good } : { level, message: bad };
