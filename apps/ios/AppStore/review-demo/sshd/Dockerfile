# Demo SSH server for App Review: password login, SFTP and a simulated `docker` command.
# socat is for the ssh-proxy service, which uses this image too.
FROM alpine:3.22
RUN apk add --no-cache openssh-server socat && ssh-keygen -A && adduser -D -s /bin/sh demo && rm -f /etc/motd
COPY sshd_config /etc/ssh/sshd_config
COPY --chmod=755 docker /usr/local/bin/docker
COPY --chmod=755 entrypoint.sh /entrypoint.sh
COPY --chown=demo:demo home/ /home/demo/
EXPOSE 22
ENTRYPOINT ["/entrypoint.sh"]
