# AC Server Control: admin dashboard for AssettoServer on Pelican.
# Works both as a Pelican/Pterodactyl egg image (Wings mounts the server
# volume at /home/container) and as a standalone container.
FROM node:22-alpine

ARG APP_VERSION=dev
ENV APP_VERSION=${APP_VERSION} \
    NODE_ENV=production \
    DATA_DIR=/home/container/data

LABEL org.opencontainers.image.title="ac-server-control" \
      org.opencontainers.image.description="Admin dashboard for AssettoServer (AI traffic / Shutoko) on Pelican, with Discord login through Pelican" \
      org.opencontainers.image.source="https://github.com/sortifal/ac-server-control" \
      org.opencontainers.image.licenses="MIT"

# libarchive-tools: bsdtar reads zip, 7z and rar (also when renamed); 7zip as a fallback for odd 7z files
RUN apk add --no-cache bash tini libarchive-tools 7zip \
 && adduser -D -h /home/container container

WORKDIR /app
COPY package.json server.js ./
COPY lib ./lib
COPY public ./public
COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod 755 /entrypoint.sh && mkdir -p /home/container/data && chown -R container:container /home/container

USER container
WORKDIR /home/container
EXPOSE 8080
ENTRYPOINT ["/sbin/tini", "--", "/entrypoint.sh"]
