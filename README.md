# vps.js

One command, `vps`, that secures an Ubuntu VPS and runs your projects on it.

## Install

```bash
bin/install
```

This installs the packages and links `vps` in `/usr/local/bin`, for which it may ask your password. Give another folder to link it there, as in `bin/install ~/bin`. You need [Bun](https://bun.sh).

## Give a project its `.vps`

Put a file `.vps` in the main folder of the project:

```yaml
host: myvps
user: jane
project: myapp
upload:
  app:
    - dist
```

- `host`: the IP address of the VPS, or its name in `~/.ssh/config`
- `user`: the user to create and log in with on the VPS
- `project`: the folder of the project on the VPS, `~/myapp`
- `upload`: what `vps upload` sends, for every service (optional)

`vps` uses the `.vps` of the folder you are in, or of the nearest folder above it. The file holds no secrets, so it can go into Git. Look at the `host` before you use `vps` in a project of somebody else.

Run `vps` to see every command.

## Set up a VPS

```bash
vps provision --hostname myvps --timezone Europe/Amsterdam
```

This gives the server the key that SSH uses for it: the `IdentityFile` in `~/.ssh/config`, or else your standard key. It asks whether you trust the server and for its root password once, and restarts the server at the end. Provisioning stops when another file of the provider would keep SSH open for more users or for passwords.

Check the security of the VPS with:

```bash
vps audit
```

The audit reads the settings that the server really uses: who can log in over SSH, what the firewall lets in, which ports are open (TCP and UDP, IPv4 and IPv6), and whether Fail2Ban, security updates, Docker and the clock work. Every finding is `[OK]`, `[WARN]` or `[FAIL]`. Something that could not be checked is a `[FAIL]`, and with one or more of those the command ends with exit code 1.

### What provisioning does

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

### The identity of the server

`vps provision` keeps the key of the server in `~/.ssh/known_hosts` on your computer. Every other command only talks to a server that is known there. On another computer, log in once yourself with `ssh <user>@<host>`.

When another server answers later, every command stops with `REMOTE HOST IDENTIFICATION HAS CHANGED`. After you reinstall the VPS yourself, forget the old key once:

```bash
ssh-keygen -R <host>
```

Your SSH keys stay on your computer. Only `vps git` lets the VPS use them, while it clones, pulls or checks out.

## Run a project

Make the project on the VPS and add its services, of the type `bun`, `mysql` or `umami`:

```bash
vps init
vps add bun app
vps add mysql db
```

Start, stop or restart it, as a whole or one service:

```bash
vps up
vps down
vps restart
vps restart app
vps start app
vps stop app
```

After new code, `vps restart app` is enough: it leaves the database and the other services running.

Run a command in a service:

```bash
vps exec app bun --version
```

### Install security updates

Containers do not update themselves. Fetch the newest images and restart what is running with:

```bash
vps update
vps domain update
```

The second one updates Caddy, the web server of all projects. This stays within the version in `docker-compose.yml`, such as MySQL 8.4. A service that is stopped stays stopped.

### What a service gets

A `bun` service runs in production, as your own user and without extra rights. Every start installs the packages of `bun.lock` and then runs `bun run start`, so the app needs a `start` script in its `package.json`.

A `mysql` service gets its own random passwords. They are in `~/<project>/.env` on the VPS, and only your user can read that file.

An `umami` service counts the visitors of your websites with [Umami](https://umami.is), and comes with a database of its own: `vps add umami stats` adds `stats` and `stats-db`. Both are only reachable for the other services of the project. It recognises a visitor for one day at most and sends nothing to the makers of Umami. The first login is `admin` with the password `umami`, so change that password before you lead a domain to `stats:3000`.

`vps add` keeps the previous `docker-compose.yml` in `~/<project>/compose-backups`.

### Projects made before these settings

`docker-compose.yml` of an existing project does not change by itself. For a `bun` service, add `user` (the output of `id -u` and `id -g`, as `"1000:1000"`), `cap_drop: ["ALL"]`, `security_opt: ["no-new-privileges:true"]` and `HOME: "/tmp"` under `environment`, and remove the volume `/app/node_modules`. Remove the old folder `node_modules` of the app too, because it belongs to root.

MySQL 8.0 gets no security updates since April 2026. Run `vps backup create <service>`, change the image to `mysql:8.4` and run `vps up`. MySQL then converts its data, and there is no way back to 8.0 other than the backup.

## Get the code on the VPS

```bash
vps git clone app git@github.com:jane/myapp.git
vps git pull app
vps git branch app
vps git checkout app main
```

## Upload what you built

Build the app on your computer and send only the result, so that the VPS needs no memory for it:

```bash
vps upload
```

Every path under `upload` in `.vps` replaces the same path of that service on the VPS. When the upload breaks off, the previous version stays. A path that leads outside the project through a link is refused.

## Lead a domain to an app

Let the DNS records of the domain point to the VPS first. Then run:

```bash
vps domain add app:3000 https://myapp.com me@myapp.com
```

This starts [Caddy](https://caddyserver.com) as the one web server of the VPS. For an `https` address it gets a certificate from Let's Encrypt, renews it, and sends visitors of `http` on to `https`. The email address belongs to that certificate.

While an app restarts, a visitor waits up to 30 seconds for it instead of getting an error. A domain that you added earlier waits too once you run the same `vps domain add` again, with the same email address.

The app gets the address of the visitor in the header `X-Forwarded-For`. Caddy replaces whatever a visitor puts in that header.

```bash
vps domain list
vps domain remove myapp.com
```

Docker opens the ports 80 and 443 itself, past UFW. The same goes for every port in `ports:` of a compose file, so give only `127.0.0.1` ports to other services.

## Back up a database

```bash
vps backup create db
vps backup schedule db
vps backup list db
vps backup download db ~/Backups
vps backup restore db <backup>
```

`schedule` makes a backup every night at 03:15, server time. The backups are in `~/<project>/backups` on the VPS and none is ever deleted. `download` copies the newest one to your computer, so that you still have it when the VPS is gone. `restore` first backs up what is there now.

## Notes

- Root SSH login is disabled after provisioning.
- Suited for Ubuntu 20.04, 22.04 and 24.04 LTS

## Tests

```bash
bun run test
bun run test:server
```

`test:server` needs Docker. It provisions a fresh Ubuntu 24.04, breaks its security in several ways to see that the audit notices, and takes a few minutes.
