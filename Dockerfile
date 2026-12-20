FROM node:24-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH HUSKY=0
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml ./

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM base AS production-deps
# --ignore-scripts: `prepare` needs dev tools, and bcrypt ships prebuilt binaries.
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY scripts ./scripts
COPY src/database/migrations ./src/database/migrations
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
