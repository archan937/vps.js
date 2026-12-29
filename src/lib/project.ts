import { dirname, join } from "node:path";
import yaml from "yaml";
import { CADDY } from "./caddy.js";
import { isName, type Vps } from "./compose.js";

export interface Project extends Vps {
  name: string;
  folder: string;
  upload: Record<string, string[]>;
}

const FILE = ".vps";
const HOST = /^[a-z0-9][\w.:-]*$/i;
const USER = /^[a-z_][a-z0-9_-]*$/;
const KEYS = ["host", "user", "project", "upload"];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isPaths = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((path) => typeof path === "string");

const findFolder = async (folder: string): Promise<string> => {
  if (await Bun.file(join(folder, FILE)).exists()) {
    return folder;
  }
  const parent = dirname(folder);
  if (parent === folder) {
    throw new Error(
      `There is no ${FILE} in this folder or a folder above it. Make one with host, user and project.`
    );
  }
  return findFolder(parent);
};

const readText = (
  settings: Record<string, unknown>,
  key: string,
  isValid: (value: string) => boolean
): string => {
  const value = settings[key];
  if (value === undefined || value === null) {
    throw new Error(`${FILE}: ${key} is missing`);
  }
  if (!isValid(String(value))) {
    throw new Error(`${FILE}: ${key} cannot be ${value}`);
  }
  return String(value);
};

const readUpload = (upload: unknown): Record<string, string[]> => {
  if (!isRecord(upload)) {
    throw new Error(`${FILE}: upload needs a list of paths for every service`);
  }
  return Object.fromEntries(
    Object.entries(upload).map(([service, paths]) => {
      if (!isName(service)) {
        throw new Error(`${FILE}: upload cannot be for ${service}`);
      }
      if (!isPaths(paths)) {
        throw new Error(`${FILE}: upload needs a list of paths for ${service}`);
      }
      return [service, [...new Set(paths)]];
    })
  );
};

const readSettings = async (folder: string): Promise<Record<string, unknown>> => {
  const document = yaml.parseDocument(
    await Bun.file(join(folder, FILE)).text()
  );
  if (document.errors.length > 0) {
    throw new Error(`${FILE}: it is not valid YAML`);
  }
  try {
    const settings = document.toJS();
    return isRecord(settings) ? settings : {};
  } catch (error) {
    throw new Error(
      `${FILE}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
};

export async function readProject(): Promise<Project> {
  const folder = await findFolder(process.cwd());
  const settings = await readSettings(folder);
  const unknown = Object.keys(settings).find((key) => !KEYS.includes(key));
  if (unknown !== undefined) {
    throw new Error(`${FILE}: ${unknown} is unknown`);
  }
  return {
    folder,
    vpsHost: readText(settings, "host", (host) => HOST.test(host)),
    vpsUser: readText(settings, "user", (user) => USER.test(user)),
    name: readText(
      settings,
      "project",
      (name) => isName(name) && name !== CADDY
    ),
    upload: readUpload(settings.upload ?? {}),
  };
}
