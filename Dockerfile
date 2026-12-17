FROM node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS dependencies

WORKDIR /app

COPY package*.json ./

RUN npm ci

FROM dependencies AS migrate

RUN addgroup -g 1001 -S nodejs \
    && adduser -S migrate -u 1001 \
    && mkdir -p /home/migrate \
    && chown migrate:nodejs /home/migrate

COPY --chown=migrate:nodejs prisma/ ./prisma/
COPY --chown=migrate:nodejs prisma.config.ts ./
COPY --chown=migrate:nodejs scripts/provision-application-runtime.cjs scripts/provision-document-worker.cjs scripts/provision-failure.cjs scripts/application-runtime-grants.sql ./scripts/
COPY --chown=migrate:nodejs src/provider-tenancy/application-runtime-grants.json ./src/provider-tenancy/
COPY --chown=migrate:nodejs src/application-documents/worker/document-worker-privileges.sql ./src/application-documents/worker/

ENV HOME=/home/migrate
USER migrate

CMD ["npx", "--no-install", "prisma", "migrate", "deploy"]

FROM dependencies AS builder

COPY prisma/ ./prisma/
COPY prisma.config.ts ./

ARG DATABASE_URL=postgresql://build:build@localhost:5432/build
ENV DATABASE_URL=${DATABASE_URL}

RUN npx prisma generate

COPY . .

RUN npm run build

FROM node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS production

WORKDIR /app

ENV NODE_ENV=production

RUN addgroup -g 1001 -S nodejs \
    && adduser -S nestjs -u 1001

COPY package*.json ./

RUN npm ci --omit=dev --omit=peer --omit=optional \
    && npm cache clean --force

COPY --from=builder --chown=nestjs:nodejs /app/dist ./dist
COPY --chown=nestjs:nodejs scripts/local-runtime/config.cjs \
    scripts/local-runtime/provision.cjs scripts/local-runtime/database.cjs \
    scripts/local-runtime/readiness.cjs scripts/local-runtime/ready-client.cjs \
    scripts/local-runtime/worker.cjs ./scripts/local-runtime/

USER nestjs

EXPOSE 3000

CMD ["node", "dist/main"]
