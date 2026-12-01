# ── Build stage ───────────────────────────────────────────────────────────────
FROM node:22-alpine AS builder
WORKDIR /app

COPY package*.json .npmrc ./
RUN npm ci --ignore-scripts

COPY . .
RUN npx prisma generate
RUN npm run build

# ── Production stage ──────────────────────────────────────────────────────────
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production

# curl for healthcheck; openssl for Prisma query/migration engine
RUN apk add --no-cache curl openssl

# Non-root user — security hardening
RUN addgroup -g 1001 -S nexagent && adduser -S -u 1001 -G nexagent nexagent

COPY package*.json .npmrc ./
RUN npm ci --omit=dev --ignore-scripts

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma ./node_modules/@prisma
COPY --from=builder /app/node_modules/prisma ./node_modules/prisma
COPY --from=builder /app/node_modules/.bin/prisma ./node_modules/.bin/prisma
COPY prisma ./prisma
COPY weights.json ./weights.json

RUN ./node_modules/.bin/prisma --version

# Hand off ownership to non-root user
RUN chown -R nexagent:nexagent /app
USER nexagent

EXPOSE 3001

# Healthcheck (requires /health/live probe added in B5)
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -f http://localhost:3001/health/live || exit 1

# Run migrations then start
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy && node dist/index.js"]
