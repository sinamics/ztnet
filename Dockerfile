ARG NODEJS_IMAGE=node:24.22.1-bookworm-slim
FROM --platform=$BUILDPLATFORM $NODEJS_IMAGE AS base

# Install dependencies only when needed
FROM base AS deps

# RUN apt update && apt install libc6-compat
WORKDIR /app

# Install Prisma Client - remove if not using Prisma
COPY package.json yarn.lock* package-lock.json* pnpm-lock.yaml* ./
COPY prisma ./

# Install dependencies based on the preferred package manager
RUN \
    if [ -f yarn.lock ]; then yarn --frozen-lockfile; \
    elif [ -f package-lock.json ]; then npm ci; \
    elif [ -f pnpm-lock.yaml ]; then yarn global add pnpm && pnpm i --frozen-lockfile; \
    else echo "Lockfile not found." && exit 1; \
    fi


# Rebuild the source code only when needed
FROM base AS builder

ARG NEXT_PUBLIC_APP_VERSION

WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

RUN SKIP_ENV_VALIDATION=1 npm run build

# Drop files the server does not need
FROM base AS app
ARG TARGETARCH
WORKDIR /app
COPY --from=builder /app/.next/standalone ./
RUN rm -rf src ztnodeid node_modules/@img node_modules/sharp node_modules/@prisma/client/runtime/*.wasm-base64.* && \
    case "${TARGETARCH}" in \
    "amd64") engine=debian-openssl-3.0.x ;; \
    "arm64") engine=linux-arm64-openssl-3.0.x ;; \
    *) echo "Unsupported architecture" && exit 1 ;; \
    esac && \
    find node_modules/.prisma/client -name "libquery_engine-*" ! -name "libquery_engine-${engine}.so.node" -delete

# Prisma CLI for the migrations, in the version and with the overrides from package.json.
# Runs on the target platform, because the install downloads the engine for it.
FROM $NODEJS_IMAGE AS prisma_cli
WORKDIR /opt/prisma
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates
COPY package.json /tmp/package.json
RUN node -e 'const p = require("/tmp/package.json"); const o = "@prisma/config"; require("fs").writeFileSync("package.json", JSON.stringify({ private: true, dependencies: { prisma: p.devDependencies?.prisma ?? p.dependencies.prisma }, overrides: { [o]: p.overrides[o] } }))' && \
    npm install --no-audit --no-fund && \
    test -n "$(find node_modules/@prisma/engines -name 'schema-engine-*')"

# Copy the ztmkworld binary based on the target platform architecture
FROM base AS ztmkworld_builder
ARG TARGETPLATFORM
WORKDIR /app
COPY ztnodeid/build/linux_amd64/ztmkworld ztmkworld_amd64
COPY ztnodeid/build/linux_arm64/ztmkworld ztmkworld_arm64
RUN \
    case "${TARGETPLATFORM}" in \
    "linux/amd64") cp ztmkworld_amd64 /usr/local/bin/ztmkworld ;; \
    "linux/arm64") cp ztmkworld_arm64 /usr/local/bin/ztmkworld ;; \
    *) echo "Unsupported architecture" && exit 1 ;; \
    esac && \
    chmod +x /usr/local/bin/ztmkworld

# Production image, copy all the files and run next
FROM $NODEJS_IMAGE AS runner
WORKDIR /app

# set the app version as an environment variable. Used in the github action
# used in the init-db.sh script
ARG NEXTAUTH_URL
ARG NEXTAUTH_SECRET

ARG NEXT_PUBLIC_APP_VERSION
ENV NEXT_PUBLIC_APP_VERSION=${NEXT_PUBLIC_APP_VERSION}

ENV NODE_ENV=production

# Disable telemetry during runtime.
ENV NEXT_TELEMETRY_DISABLED=1

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs
# Install PostgreSQL client tools for every supported server major version from
# the official apt.postgresql.org repo, so the built-in backup feature can pick
# a pg_dump that matches the connected server (see issue #957).
RUN apt-get update && apt-get upgrade -y && \
    apt-get install -y --no-install-recommends curl ca-certificates openssl && \
    install -d /usr/share/postgresql-common/pgdg && \
    curl --fail -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc && \
    echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt $(. /etc/os-release && echo "$VERSION_CODENAME")-pgdg main" > /etc/apt/sources.list.d/pgdg.list && \
    apt-get update && \
    apt-get install -y --no-install-recommends postgresql-client-15 postgresql-client-16 postgresql-client-17 postgresql-client-18 && \
    apt-get purge -y --auto-remove curl && \
    apt-get clean && rm -rf /var/lib/apt/lists/* /tmp/* /var/tmp/*
# The server does not use a package manager
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn* /opt/yarn-*
COPY --from=prisma_cli /opt/prisma /opt/prisma
RUN ln -s /opt/prisma/node_modules/.bin/prisma /usr/local/bin/prisma
RUN mkdir -p /var/lib/zerotier-one && chown -R nextjs:nodejs /var/lib/zerotier-one

COPY --from=builder /app/next.config.mjs ./
COPY --from=builder /app/public ./public
COPY --from=builder /app/package.json ./package.json

# Automatically leverage output traces to reduce image size
# https://nextjs.org/docs/advanced-features/output-file-tracing
COPY --from=app --chown=nextjs:nodejs /app ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/prisma ./prisma
COPY --from=builder --chown=nextjs:nodejs /app/init-db.sh ./init-db.sh
COPY --from=ztmkworld_builder /usr/local/bin/ztmkworld /usr/local/bin/ztmkworld

# prepeare .env file for the init-db.sh script
RUN touch .env && chown nextjs:nodejs .env

RUN chmod u+x init-db.sh

# USER nextjs

EXPOSE 3000

ENV PORT=3000

ENTRYPOINT ["/app/init-db.sh"]
CMD ["node", "server.js"]