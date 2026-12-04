# syntax=docker/dockerfile:1
# One image for both roles (Requirements 1.4, 34.1): ROLE=api serves HTTP on $PORT, ROLE=worker runs
# the jobs. The Shared_Core is compiled into the bundle from vendor/cread at build time.

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# no install scripts: the git-hook installer needs git, which the image does not carry
RUN npm ci --ignore-scripts

FROM deps AS build
COPY tsconfig.json tsup.config.ts ./
COPY src ./src
COPY vendor/cread/src ./vendor/cread/src
# the Seed_Data graph a Demo_World is written from (src/seed/demoWorld.ts), bundled into dist
COPY vendor/cread/scripts/generated/demo-seed.json ./vendor/cread/scripts/generated/demo-seed.json
RUN npm run build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production TZ=UTC
# pg_dump for the nightly Backup; a newer client dumps older servers
RUN apk add --no-cache postgresql17-client
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
# the API applies these at start-up, from the same path as in development
COPY src/db/migrations ./src/db/migrations
USER node
EXPOSE 3000
CMD ["node", "--enable-source-maps", "dist/main.js"]
