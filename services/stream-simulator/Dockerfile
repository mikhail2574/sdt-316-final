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

# ffmpeg encodes the feeds; fonts are needed for the on-screen camera name and clock
RUN apk add --no-cache ffmpeg fontconfig font-dejavu

WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --ignore-scripts --omit=dev

COPY --from=builder /app/dist ./dist
# optional real footage: sources/cam-1.mp4 … cam-3.mp4 are looped instead of the test feed
COPY sources/ ./sources/

RUN mkdir -p /data/segments && \
    addgroup -g 1001 appgroup && \
    adduser -D -u 1001 -G appgroup appuser && \
    chown -R appuser:appgroup /app /data

USER appuser

EXPOSE 3001
CMD ["node", "dist/simulator.js"]
