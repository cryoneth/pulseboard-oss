# Node 24 is the reference runtime; 22.13+ is the supported minimum.
FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production \
    NODE_USE_SYSTEM_CA=1

# Copy manifests first so dependency installation is cached independently of source.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY --chown=node:node src ./src

# Runtime state lives here: SQLite database plus daily backups.
RUN mkdir -p /app/data && chown node:node /app/data && chmod 700 /app/data
VOLUME ["/app/data"]

EXPOSE 3000
USER node
CMD ["node", "src/index.js"]
