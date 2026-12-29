# Commands to setup VPS for PME Discord

## Preparation

Put this in `.vps` in the main folder of the project:

```yaml
host: <IP address of the VPS, or its name in ~/.ssh/config>
user: <user to create and log in with on the VPS>
project: pme
```

## Installation

Run the following commands in that folder:

```bash
vps provision --hostname <name> --timezone <zone> --key <public SSH key>
# Wait 1-2 minutes before proceeding as the VPS reboots
vps audit
vps init
vps add mysql db
vps add bun bot
vps git clone bot git@github.com:archan937/sim-racer.git
vps up
vps backup schedule db
```
