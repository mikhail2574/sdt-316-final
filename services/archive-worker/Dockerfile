# ── stage 1: build ────────────────────────────────────────────────────────
FROM node:20-alpine AS builder

WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build

# ── stage 2: runtime ──────────────────────────────────────────────────────
FROM node:20-alpine

# ffmpeg for .ts → .mp4 conversion
RUN apk add --no-cache ffmpeg

WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --ignore-scripts --omit=dev

COPY --from=builder /app/dist ./dist

RUN mkdir -p /data/segments /data/archive /tmp/archive-work && \
    addgroup -g 1001 appgroup && \
    adduser -D -u 1001 -G appgroup appuser && \
    chown -R appuser:appgroup /app /data /tmp/archive-work

USER appuser

EXPOSE 3002
HEALTHCHECK --interval=15s --timeout=5s --start-period=45s --retries=3 \
  CMD wget -qO- http://localhost:3002/health || exit 1

CMD ["node", "dist/worker.js"]
