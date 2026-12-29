import { isName } from "./compose.js";
import type { Project } from "./project.js";

export interface Command {
  usage: string;
  about: string;
  run: (args: string[], project: Project) => Promise<void>;
}

const SERVICE = "<service>";

export function checkArguments(
  name: string,
  { usage }: Command,
  args: string[]
): void {
  const places = usage.slice(name.length).split(" ").slice(1);
  const needed = places.filter((place) => !place.startsWith("["));
  const isOpen = usage.endsWith("...");
  if (args.length < needed.length || (!isOpen && args.length > places.length)) {
    throw new Error(`Usage: vps ${usage}`);
  }
  const service = args[places.indexOf(SERVICE)];
  if (service !== undefined && !isName(service)) {
    throw new Error(`Not a service: ${service}`);
  }
}
