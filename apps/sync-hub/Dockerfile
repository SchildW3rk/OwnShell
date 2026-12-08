# Build from the repository root: docker build -f apps/sync-hub/Dockerfile .
# (or: cd apps/sync-hub && docker compose up -d)
FROM node:24-alpine AS build
WORKDIR /src
RUN npm install --no-save --no-package-lock --ignore-scripts esbuild@0.25.12 zod@3.23.6 && npx esbuild --version
COPY packages/sync-protocol/src packages/sync-protocol/src
COPY apps/sync-hub/src apps/sync-hub/src
RUN npx esbuild apps/sync-hub/src/server.ts --bundle --platform=node --format=esm --target=node22 \
      --alias:@ownshell/sync-protocol=./packages/sync-protocol/src/index.ts --outfile=/out/hub.mjs

FROM node:24-alpine
RUN apk add --no-cache openssl && mkdir /data && chown node:node /data
COPY --from=build /out/hub.mjs /app/hub.mjs
ENV HUB_DATA=/data NODE_ENV=production
VOLUME /data
EXPOSE 7464/tcp 7464/udp
USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "/app/hub.mjs"]
