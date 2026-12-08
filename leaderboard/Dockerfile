# AC Leaderboard: lap records for an AssettoServer / acServer, fed by the UDP plugin interface.
# Build from the repo root:  docker build -f leaderboard/Dockerfile .
FROM node:22-alpine

ARG APP_VERSION=dev
ENV APP_VERSION=${APP_VERSION} \
    APP_NAME="AC Leaderboard" \
    NODE_ENV=production \
    DATA_DIR=/home/container/data

LABEL org.opencontainers.image.title="ac-leaderboard" \
      org.opencontainers.image.description="Lap time leaderboard per track and layout for Assetto Corsa servers (UDP plugin interface)" \
      org.opencontainers.image.source="https://github.com/sortifal/ac-server-control" \
      org.opencontainers.image.licenses="MIT"

RUN apk add --no-cache bash tini \
 && adduser -D -h /home/container container

WORKDIR /app
COPY leaderboard/server.js ./
COPY leaderboard/lib ./lib
COPY leaderboard/public ./public
COPY public/srtbw ./public/srtbw
COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod 755 /entrypoint.sh && mkdir -p /home/container/data && chown -R container:container /home/container

USER container
WORKDIR /home/container
EXPOSE 8090/tcp 8090/udp
ENTRYPOINT ["/sbin/tini", "--", "/entrypoint.sh"]
