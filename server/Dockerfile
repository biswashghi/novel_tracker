# Lightpanda 1.0.11, static musl build
FROM lightpanda/browser@sha256:3d584a2fec7fe300cef5110f6fe9e18e2eb06bee4bf2bd50e5b967e5daae87ad AS lightpanda
FROM node:26-alpine@sha256:0b36e8c136b94cd4fcf02188228e76c31ad5872eef3fec8cbd2eee500cfd9e80 AS app
WORKDIR /app
ARG NOVEL_TRACKER_COMMIT=unknown
ENV NODE_ENV=production
ENV NOVEL_TRACKER_COMMIT=${NOVEL_TRACKER_COMMIT}
COPY --chown=node:node package.json package-lock.json ./
RUN apk upgrade --no-cache \
    && npm ci --omit=dev \
    && npm cache clean --force \
    && rm -rf /root/.npm /usr/local/lib/node_modules/npm \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx
COPY --chown=node:node src ./src
COPY --chown=node:node server ./server
COPY --chown=node:node deploy/better-auth/export.mjs ./deploy/better-auth/export.mjs
COPY --chown=node:node scripts/rotate-apple-secret.mjs ./scripts/rotate-apple-secret.mjs
COPY --from=lightpanda /bin/lightpanda /usr/local/bin/lightpanda
USER node

# Bind public inputs to this exact registry without shipping test code.
FROM app AS samples
COPY --chown=node:node tests/sites/ ./tests/sites/
COPY --chown=node:node scripts/kindle-samples.mjs ./scripts/kindle-samples.mjs
RUN node scripts/kindle-samples.mjs > /tmp/kindle-samples.json

FROM app
COPY --from=samples /tmp/kindle-samples.json ./server/kindle/samples.json
CMD ["node", "server/index.js"]
