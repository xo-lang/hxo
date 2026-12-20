FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && rm -rf /var/lib/apt/lists/* \
 && useradd -r -u 10001 -d /data -s /usr/sbin/nologin hxo
COPY hxo /usr/local/bin/hxo
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /usr/local/bin/hxo /entrypoint.sh && mkdir -p /srv/w && chown -R hxo:hxo /srv/w
WORKDIR /srv/w
ENTRYPOINT ["/entrypoint.sh"]
