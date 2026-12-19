FROM node:26-bookworm-slim AS base
WORKDIR /srv
RUN npm install -g pnpm@11.25.0
FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter @travel/web run build && pnpm --filter @travel/api run build
# The server bundle contains shared contracts. Runtime dependencies stay external.
FROM base AS prod
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/mobile/package.json apps/mobile/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
RUN pnpm --filter @travel/api... install --prod --frozen-lockfile && node -e "for (const p of ['@nestjs/core','@nestjs/platform-express','zod']) require.resolve(p)"
FROM node:26-bookworm-slim
LABEL travel.monitoring="33"
WORKDIR /srv
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3100 DATA_DIR=/srv/data WEB_DIR=/srv/web
RUN mkdir -p /srv/data && chown node:node /srv/data
COPY --from=prod /srv/node_modules ./node_modules
COPY --from=build /srv/apps/api/dist ./dist
COPY --from=build /srv/apps/web/dist ./web
RUN test -s dist/observer.js && test -s dist/main.js
USER node
EXPOSE 3100
HEALTHCHECK --interval=15s --timeout=4s --start-period=10s CMD node -e "fetch('http://127.0.0.1:3100/api/v1/health').then(r=>process.exit(r.ok?0:1))"
CMD ["node","dist/main.js"]
