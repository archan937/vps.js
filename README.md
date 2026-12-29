# Ubuntu VPS Provisioning Script

This script securely provisions an Ubuntu VPS with a non-root user, Docker tooling, and sensible security hardening.  
It is designed to be **idempotent**, **minimal**, and **safe to re-run**.

## Features

- Creates a non-root user with sudo access
- Hardens SSH:
  - Disables root login
  - Disables password authentication
  - Enforces key-based login
- Configures UFW firewall (OpenSSH allowed, all other inbound traffic denied)
- Installs Docker and Docker Compose from the packages of Docker, and LazyDocker after a check of its published checksum
- Sets system timezone and enables NTP
- Enables Fail2Ban and unattended security upgrades
- Hardens Docker daemon (user namespace remap, log rotation)
- Safe to run multiple times without breaking the system

## Usage

### Quick Start (Recommended)

Install Bun dependencies:

```bash
bun install
```

Configure `bin/.env` accordingly and from your local machine, run the following command to copy your SSH key, execute the script, and provision the server in one step:

```bash
bin/provision
```

Provisioning stops when another file of the provider would keep SSH open for more users or for passwords.

After provisioning completes, log in as the new user:

```bash
ssh SERVER
```

### The identity of the server

The first connection keeps the key of the server in `~/.ssh/known_hosts` on your computer. When another server answers later, every command stops with `REMOTE HOST IDENTIFICATION HAS CHANGED`. After you reinstall the VPS yourself, forget the old key once:

```bash
ssh-keygen -R <VPS_HOST>
```

Your SSH keys stay on your computer. Only `bin/git` lets the VPS use them, while it clones, pulls or checks out.

## Run a security audit against the provisioned VPS

Run the following command:

```bash
bin/audit
```

## Manage docker-compose projects on the VPS

The `bin/compose` command helps you manage docker-compose projects on your provisioned VPS:

### Initialize a new project

```bash
bin/compose init <project-name>
```

### Add services to a project

Supported service types: `bun`, `mysql`

```bash
bin/compose add <project> <type> <alias>
```

Examples:

```bash
bin/compose add myapp bun app
bin/compose add myapp mysql db
```

### Manage project lifecycle

Start, stop, restart, or execute commands in a docker-compose project:

```bash
bin/compose up <project>
bin/compose down <project>
bin/compose restart <project>
bin/compose exec <project> <alias> <command>
```

Example:

```bash
bin/compose exec myapp app bun --version
```

### Install security updates

Containers do not update themselves. Fetch the newest images and restart what is running with:

```bash
bin/compose update <project>
bin/compose update caddy
```

This stays within the version in `docker-compose.yml`, such as MySQL 8.4. A service that is stopped stays stopped.

### What a service gets

A `bun` service runs in production, as your own user and without extra rights. Every start installs the packages of `bun.lock` and then runs `bun run start`, so the app needs a `start` script in its `package.json`.

A `mysql` service gets its own random passwords. They are in `~/<project>/.env` on the VPS, and only your user can read that file.

`bin/compose add` keeps the previous `docker-compose.yml` in `~/<project>/compose-backups`.

### Projects made before these settings

`docker-compose.yml` of an existing project does not change by itself. For a `bun` service, add `user` (the output of `id -u` and `id -g`, as `"1000:1000"`), `cap_drop: ["ALL"]`, `security_opt: ["no-new-privileges:true"]` and `HOME: "/tmp"` under `environment`, and remove the volume `/app/node_modules`. Remove the old folder `node_modules` of the app too, because it belongs to root.

MySQL 8.0 gets no security updates since April 2026. Run `bin/backup create`, change the image to `mysql:8.4` and run `bin/compose up`. MySQL then converts its data, and there is no way back to 8.0 other than the backup.

## Upload what you built

Build the app on your computer and send only the result, so that the VPS needs no memory for it:

```bash
bin/upload <project> <alias> <folder> <path>...
```

Example:

```bash
bin/upload myapp app ~/Sources/myapp dist
```

Every path in the folder of the app replaces the same path of the app on the VPS. When the upload breaks off, the previous version stays.

## Lead a domain to an app

Let the DNS records of the domain point to the VPS first. Then run:

```bash
bin/domain add <project> <alias>:<port> <address> [email]
```

Example:

```bash
bin/domain add myapp app:3000 https://myapp.com me@myapp.com
```

This starts [Caddy](https://caddyserver.com) as the one web server of the VPS. For an `https` address it gets a certificate from Let's Encrypt, renews it, and sends visitors of `http` on to `https`. The email address belongs to that certificate.

The app gets the address of the visitor in the header `X-Forwarded-For`. Caddy replaces whatever a visitor puts in that header.

```bash
bin/domain list
bin/domain remove myapp.com
```

Docker opens the ports 80 and 443 itself, past UFW. The same goes for every port in `ports:` of a compose file, so give only `127.0.0.1` ports to other services.

## Back up a database

```bash
bin/backup create <project> <alias>
bin/backup schedule <project> <alias>
bin/backup list <project> <alias>
bin/backup download <project> <alias> <folder>
bin/backup restore <project> <alias> <backup>
```

`schedule` makes a backup every night at 03:15, server time. The backups are in `~/<project>/backups` on the VPS and none is ever deleted. `download` copies the newest one to your computer, so that you still have it when the VPS is gone. `restore` first backs up what is there now.

## Manage Git repositories in compose projects

The `bin/git` command helps you manage Git repositories within your docker-compose projects:

### Clone a Git repository

Clone a repository into a project's app directory:

```bash
bin/git clone <project> <alias> <url>
```

Example:

```bash
bin/git clone myapp app https://github.com/user/repo.git
```

### Pull latest changes

```bash
bin/git pull <project> <alias>
```

### List branches

```bash
bin/git branch <project> <alias>
```

### Checkout a branch or commit

```bash
bin/git checkout <project> <alias> <ref>
```

Example:

```bash
bin/git checkout myapp app main
```

**Note:** All commands require `VPS_HOST` and `VPS_USER` environment variables (or configuration in `bin/.env`).

## Notes

- Root SSH login is disabled after provisioning.
- Suited for Ubuntu 20.04, 22.04 and 24.04 LTS

## Tests

```bash
bun run test
bun run test:server
```

`test:server` needs Docker. It provisions a fresh Ubuntu 24.04 and takes a few minutes.
