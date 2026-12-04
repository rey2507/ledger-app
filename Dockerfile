# syntax=docker/dockerfile:1

# Khata runs on Node, not on a Workers runtime: the ledger is node:sqlite and the
# evidence store is a directory. Both need a real filesystem with a persistent
# volume mounted at /data.

FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:24-bookworm-slim AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:24-bookworm-slim AS runner
WORKDIR /app

# The server reads next.config.ts at startup, and that config imports
# src/lib/security/origins.ts, so the build keeps both next to .next.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    KHATA_DATA_DIR=/data

RUN groupadd --system --gid 1001 khata \
 && useradd --system --uid 1001 --gid khata --create-home khata \
 && mkdir -p /data \
 && chown -R khata:khata /data

COPY --from=builder --chown=khata:khata /app/package.json /app/package-lock.json ./
COPY --from=builder --chown=khata:khata /app/node_modules ./node_modules
COPY --from=builder --chown=khata:khata /app/.next ./.next
COPY --from=builder --chown=khata:khata /app/src ./src
COPY --from=builder --chown=khata:khata /app/scripts ./scripts
COPY --from=builder --chown=khata:khata /app/next.config.ts ./next.config.ts
COPY --from=builder --chown=khata:khata /app/tsconfig.json ./tsconfig.json

USER khata

# The only directory that must survive a redeploy.
VOLUME ["/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 \
  CMD ["node", "scripts/healthcheck.mjs", "http://127.0.0.1:3000/api/health"]

CMD ["npm", "start"]
