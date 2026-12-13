FROM node:22-alpine AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN apk add --no-cache openssl

FROM base AS deps
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund --fetch-retries=2
COPY prisma/schema.prisma ./prisma/
RUN ./node_modules/.bin/prisma generate

FROM deps AS build
COPY src ./src
COPY tsconfig.json next.config.ts postcss.config.mjs tailwind.config.ts .eslintrc.json ./
RUN AFF_STANDALONE=1 DATABASE_URL=postgresql://build@localhost/build REDIS_URL=redis://localhost:6379 \
    APP_BASE_URL=http://localhost:3000 LINK_TOKEN_SECRET="$(openssl rand -hex 32)" \
    VISITOR_COOKIE_SECRET="$(openssl rand -hex 32)" ADMIN_SESSION_SECRET="$(openssl rand -hex 32)" \
    npm run build

# Only ship the migration CLI and bootstrap dependencies, without Next or build tools.
FROM deps AS tools
RUN node -e 'const pkg=require("./package.json"); const all={...pkg.dependencies,...pkg.devDependencies}; pkg.dependencies=Object.fromEntries(["prisma","@prisma/client","bcryptjs","server-only","tsx","zod"].map(k=>[k,all[k]])); delete pkg.devDependencies; require("fs").writeFileSync("package.json",JSON.stringify(pkg))' \
    && npm prune --offline --ignore-scripts --no-fund --no-audit

FROM base AS migrate
COPY --from=tools /app/node_modules ./node_modules
COPY --from=deps /app/node_modules/.prisma/client ./node_modules/.prisma/client
COPY prisma/schema.prisma ./prisma/
COPY prisma/migrations ./prisma/migrations
COPY src/lib/admin/setup-token.ts ./src/lib/admin/
COPY src/lib/settings/registry.ts src/lib/settings/keys.ts ./src/lib/settings/
COPY docker/bootstrap.ts ./docker/
ENV NODE_ENV=production
USER node
CMD ["sh", "-ec", "./node_modules/.bin/prisma migrate deploy && exec node --conditions=react-server --import tsx docker/bootstrap.ts"]

FROM base AS app
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=deps --chown=node:node /app/node_modules/.prisma/client ./node_modules/.prisma/client
USER node
EXPOSE 3000
CMD ["node","server.js"]
