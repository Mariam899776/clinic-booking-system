# Hugging Face Spaces runs this image and expects the app on port 7860.
FROM node:22-bookworm-slim
WORKDIR /app

# better-sqlite3 ships prebuilt binaries; the toolchain is here only as a fallback.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production \
    PORT=7860 \
    DB_PATH=/data/clinicare.db

RUN mkdir -p /data && chown -R node:node /app /data
USER node

EXPOSE 7860
CMD ["node", "server.js"]
