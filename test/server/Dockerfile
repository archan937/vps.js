FROM ubuntu:24.04
RUN apt-get update && apt-get install -y openssh-server openssh-client sudo adduser curl ca-certificates gnupg lsb-release locales
RUN mkdir -p /run/sshd /root/.ssh /fake && ssh-keygen -q -t ed25519 -N "" -f /key
RUN printf '#!/bin/bash\nexit 0\n' > /fake/quiet && chmod 755 /fake/quiet && for name in systemctl hostnamectl timedatectl ufw reboot; do ln -s /fake/quiet /fake/$name; done
ENV PATH=/fake:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin DEBIAN_FRONTEND=noninteractive
CMD ["sleep", "900"]
