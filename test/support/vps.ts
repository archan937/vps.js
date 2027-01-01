import { chmod, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

const ROOT = join(import.meta.dir, "../..");

const PROGRAMS = {
  ssh: `#!/bin/bash
export HOME="$FAKE_HOME"
cd "$HOME"
exec bash -c "\${@: -1}"
`,
  docker: `#!/bin/bash
project="$(basename "$PWD")"
service="\${@: -1}"
case "$*" in
  "network inspect web") [ -f "$FAKE_HOME/network-web" ] ;;
  "network create "*) touch "$FAKE_HOME/network-web" ;;
  "compose restart"|"compose restart "*) echo "\${*:2}" >> "$FAKE_HOME/restarts" ;;
  "compose ps -q "*) [ ! -f "$FAKE_HOME/running/$project/$service" ] || echo 3f2a ;;
  "compose ps --services --status running") ls "$FAKE_HOME/running/$project" 2>/dev/null || true ;;
  "compose pull "*) cp "$FAKE_HOME/registry" "$FAKE_HOME/pulled" ;;
  "compose up -d --wait --wait-timeout 120 "*)
    [ ! -f "$FAKE_HOME/crashes" ] || exit 1
    for name in "\${@:7}"; do [ ! -f "$FAKE_HOME/pulled" ] || cp "$FAKE_HOME/pulled" "$FAKE_HOME/running/$project/$name"; done ;;
  "compose up -d --wait") [ -f "$FAKE_HOME/network-web" ] ;;
  "compose up -d") mkdir -p "$FAKE_HOME/running/$project" && cp docker-compose.yml "$FAKE_HOME/running/$project/app" ;;
  "compose up -d "*) mkdir -p "$FAKE_HOME/running/$project" && cp docker-compose.yml "$FAKE_HOME/running/$project/$service" ;;
  *" caddy reload "*) [ ! -f "$FAKE_HOME/caddy-broken" ] ;;
  *mysqldump*) [ ! -f "$FAKE_HOME/dump-broken" ] && echo "CREATE TABLE users;" ;;
  *"exec mysql "*) cat > "$FAKE_HOME/restored.sql" ;;
esac
`,
  sudo: `#!/bin/bash
case "$1" in
  ss) cat "$FAKE_HOME/listening" ;;
  sshd) cat "$FAKE_HOME/sshd" ;;
esac
`,
  crontab: `#!/bin/bash
if [ "$1" = "-l" ]; then cat "$FAKE_HOME/crontab" 2>/dev/null; else cat > "$FAKE_HOME/crontab"; fi
`,
};

export interface Outcome {
  exitCode: number;
  output: string;
}

export interface Vps {
  home: string;
  project: string;
  programs: string;
  run: (...args: string[]) => Promise<Outcome>;
  runIn: (folder: string, ...args: string[]) => Promise<Outcome>;
  configure: (settings: string) => Promise<void>;
  read: (path: string) => Promise<string>;
  write: (path: string, content: string) => Promise<void>;
  readAll: () => Promise<Record<string, string>>;
}

export const startVps = async (
  user = "tester",
  env: Record<string, string> = {}
): Promise<Vps> => {
  const folder = await mkdtemp(join(tmpdir(), "vps-"));
  const home = join(folder, "home");
  const programs = join(folder, "programs");
  const project = join(folder, "project");
  await mkdir(home);
  await mkdir(project);
  await mkdir(programs);
  for (const [name, script] of Object.entries(PROGRAMS)) {
    await writeFile(join(programs, name), script);
    await chmod(join(programs, name), 0o755);
  }
  const configure = async (settings: string): Promise<void> => {
    await writeFile(join(project, ".vps"), settings);
  };
  await configure(`host: vps.test\nuser: ${user}\nproject: party\n`);
  const read = (path: string): Promise<string> =>
    readFile(join(home, path), "utf8");

  const runIn = async (cwd: string, ...args: string[]): Promise<Outcome> => {
    const process_ = Bun.spawn([join(ROOT, "bin/vps"), ...args], {
      cwd,
      env: {
        PATH: `${programs}:${dirname(process.execPath)}:/usr/bin:/bin`,
        FAKE_HOME: home,
        NO_COLOR: "1",
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, error, exitCode] = await Promise.all([
      new Response(process_.stdout).text(),
      new Response(process_.stderr).text(),
      process_.exited,
    ]);
    return { exitCode, output: `${out}${error}`.replaceAll(home, "~") };
  };

  return {
    home,
    project,
    programs,
    read,
    write: async (path, content) => {
      await mkdir(dirname(join(home, path)), { recursive: true });
      await writeFile(join(home, path), content);
    },
    readAll: async () => {
      const files = await readdir(home, { recursive: true, withFileTypes: true });
      const paths = files
        .filter((file) => file.isFile())
        .map((file) => relative(home, join(file.parentPath, file.name)))
        .sort();
      return Object.fromEntries(
        await Promise.all(
          paths.map(async (path) => [path, await read(path)] as const)
        )
      );
    },
    configure,
    run: (...args) => runIn(project, ...args),
    runIn,
  };
};
