# One recipe for everything written in TypeScript:
#   docker build -f infra/docker/Dockerfile --target service --build-arg SERVICE=auth .
#   docker build -f infra/docker/Dockerfile --target web .
FROM node:26.15.1-trixie-slim AS node

# ------------------------------------------------------------------ build --
# Everything is built once. Docker shares this stage between all the images.
FROM node AS build
ENV NEXT_TELEMETRY_DISABLED=1 TURBO_TELEMETRY_DISABLED=1
WORKDIR /repo

# The lockfile alone fills the store, so a change in the code downloads nothing again.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# pnpm is a native program, put in place by its install script: the only one we allow npm to run.
RUN npm install --global --allow-scripts=pnpm "$(node -p 'require("./package.json").packageManager')"
RUN pnpm fetch

COPY . .
RUN pnpm install --offline --frozen-lockfile && pnpm build

# ------------------------------------------------------------------- pack --
# One application with its production dependencies, and nothing else of the repository.
FROM build AS packed
ARG SERVICE
RUN pnpm --filter "@seans/$SERVICE" deploy --prod --legacy /packed

FROM build AS packed-web
# The compiler of Next.js weighs 100 MB and is not used after the build.
RUN pnpm --filter @seans/web deploy --prod --legacy /packed \
  && rm -rf /packed/node_modules/.pnpm/@next+swc-*

# -------------------------------------------------------------------- run --
FROM node AS runtime
ENV NODE_ENV=production
WORKDIR /app
USER node
EXPOSE 9090
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --start-interval=1s CMD \
  ["node", "-e", "fetch('http://127.0.0.1:9090/ready').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

FROM runtime AS web
COPY --from=packed-web /packed ./
CMD ["node", "server/main.ts"]

FROM runtime AS service
COPY --from=packed /packed ./
CMD ["node", "--enable-source-maps", "dist/main.js"]
