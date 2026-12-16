FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && rm -rf /var/lib/apt/lists/*
COPY hxo /usr/local/bin/hxo
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /usr/local/bin/hxo /entrypoint.sh && mkdir -p /srv/w
WORKDIR /srv/w
ENTRYPOINT ["/entrypoint.sh"]
