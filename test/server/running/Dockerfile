FROM ubuntu:24.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y systemd systemd-sysv dbus openssh-server sudo adduser curl ca-certificates gnupg lsb-release locales ufw iproute2 kmod udev python3
RUN printf '#!/bin/bash\nexit 0\n' > /usr/local/sbin/reboot && chmod 755 /usr/local/sbin/reboot && mkdir -p /root/.ssh
VOLUME /var/lib/docker
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
