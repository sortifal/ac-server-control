#!/bin/bash
# Pelican/Wings passes the egg's startup command in $STARTUP (with {{VAR}} placeholders).
# Standalone (docker run / compose) there is no $STARTUP, so we just run the app.
cd /home/container 2>/dev/null || cd /app
mkdir -p "${DATA_DIR:-/home/container/data}" 2>/dev/null || true
echo "${APP_NAME:-AC Server Control} ${APP_VERSION:-dev}"
if [ -n "${STARTUP}" ]; then
  MODIFIED_STARTUP=$(echo "${STARTUP}" | sed -e 's/{{/${/g' -e 's/}}/}/g')
  MODIFIED_STARTUP=$(eval echo "${MODIFIED_STARTUP}")
  echo ":/home/container$ ${MODIFIED_STARTUP}"
  exec ${MODIFIED_STARTUP}
fi
exec node /app/server.js
