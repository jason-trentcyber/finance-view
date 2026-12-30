# The public demo's image (ADR-0005). Build: docker build --build-arg FV_VERSION=$(git rev-parse HEAD) -t finance-view .
# Runs as a non-root user with a read-only root filesystem; needs only a writable /tmp.

ARG NODE_IMAGE=node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a

FROM ${NODE_IMAGE} AS build
WORKDIR /src
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# The demo's bundle leaves out the bank sync (ADR-0006 clause 1; scripts/check-container.sh fails the image if it is there).
# Any other build, such as a private instance's npm run build, keeps it.
ENV NEXT_PUBLIC_FV_BUILD=demo
RUN npm run build \
 && npx tsx scripts/demo-snapshot.ts /src/demo-snapshot.json \
 && cp -r .next/static .next/standalone/.next/static

FROM ${NODE_IMAGE} AS runtime
ARG FV_VERSION=dev
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    FV_DEMO=true \
    FV_DEMO_SNAPSHOT=/app/demo-snapshot.json \
    FV_VERSION=${FV_VERSION} \
    NODE_OPTIONS=--max-old-space-size=256
WORKDIR /app
# npm, npx and corepack are not needed to run the server.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
 && addgroup -S -g 10001 app && adduser -S -D -H -u 10001 -G app app
COPY --from=build --chown=root:root /src/.next/standalone ./
COPY --from=build --chown=root:root /src/demo-snapshot.json ./demo-snapshot.json
USER 10001:10001
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s CMD wget -q -O /dev/null http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "server.js"]
