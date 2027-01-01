FROM node:26-alpine@sha256:0b36e8c136b94cd4fcf02188228e76c31ad5872eef3fec8cbd2eee500cfd9e80 AS app
WORKDIR /app/deploy/better-auth
COPY deploy/better-auth/package*.json ./
RUN apk upgrade --no-cache \
    && npm ci --omit=dev --ignore-scripts \
    && npm cache clean --force \
    && rm -rf /root/.npm /usr/local/lib/node_modules/npm \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx
COPY deploy/better-auth/*.mjs ./
COPY deploy/better-auth/migrations ./migrations
COPY server/handoff-policy.mjs server/migrations.js server/sync-rollout.mjs server/sync-configuration.mjs /app/server/
COPY src/lib/config.js src/lib/api-version.js src/lib/sync-protocol.js /app/src/lib/
COPY package.json /app/
USER node
# Load the import and sign-in dependency trees without credentials or a database.
RUN node --input-type=module -e "await import('./import.mjs'); await import('./login.mjs'); await import('./runtime.mjs'); await import('./providers.mjs')"
CMD ["node", "--max-old-space-size=112", "service.mjs"]
