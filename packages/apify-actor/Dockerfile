# syntax=docker/dockerfile:1.7
# Build with the engine workspace as Docker context. Extraction uses Readability,
# DOMPurify, and JSDOM; Markdown conversion uses Turndown.

FROM apify/actor-node-playwright-chrome:24@sha256:a02a385b219d4ba439588a73e826ae537195bf4447297d913ec993415757f761 AS builder

USER root
ENV NODE_ENV=development
WORKDIR /repo

# Copy workspace + package manifests for layer-cache efficiency.
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json .npmrc ./
COPY packages/schema/package.json packages/schema/
COPY packages/conversion/package.json packages/conversion/
COPY packages/extraction/package.json packages/extraction/
COPY packages/crawler/package.json packages/crawler/
COPY packages/standalone/package.json packages/standalone/
COPY packages/apify-actor/package.json packages/apify-actor/

RUN corepack enable && pnpm install --frozen-lockfile

# Copy sources needed for the build.
COPY tsconfig.json ./
# The standalone build copies all three engine legal inputs into its dist.
COPY NOTICE LICENSE THIRD-PARTY-NOTICES.txt ./
COPY packages/schema/ packages/schema/
COPY packages/conversion/ packages/conversion/
COPY packages/extraction/ packages/extraction/
COPY packages/crawler/ packages/crawler/
COPY packages/standalone/ packages/standalone/
COPY packages/apify-actor/ packages/apify-actor/
COPY packages/standalone-python/scripts/prepare_runtime.mjs /prepare-runtime.mjs

# Refresh injected workspace copies after each dependency build so consumers
# receive the new dist files as well as the initially installed manifests.
RUN pnpm --filter @contextractor/schema build \
    && pnpm --filter @contextractor/conversion build \
    && pnpm install --offline --frozen-lockfile \
    && pnpm --filter @contextractor/extraction build \
    && pnpm install --offline --frozen-lockfile \
    && pnpm --filter @contextractor/crawler build \
    && pnpm install --offline --frozen-lockfile \
    && pnpm --filter contextractor build \
    && pnpm --filter @contextractor/apify build \
    && pnpm --filter @contextractor/apify --prod deploy /deploy \
    && node /prepare-runtime.mjs prepare /deploy \
    && node /prepare-runtime.mjs check /deploy \
    && node -e "const fs=require('fs');const p='/deploy/package.json';const pkg=JSON.parse(fs.readFileSync(p,'utf8'));pkg.type='module';fs.writeFileSync(p,JSON.stringify(pkg,null,2)+String.fromCharCode(10))"

FROM apify/actor-node-playwright-chrome:24@sha256:a02a385b219d4ba439588a73e826ae537195bf4447297d913ec993415757f761

WORKDIR /usr/src/app

COPY --chown=myuser:myuser --from=builder /deploy ./
# Preserve project terms, supplemental attribution and MPL source availability.
COPY --chown=myuser:myuser NOTICE LICENSE THIRD-PARTY-NOTICES.txt ./

# The browser revision must match the deployed Playwright, rather than the
# moving base image's browser set. Firefox is a supported crawler selection.
USER root
RUN PLAYWRIGHT_SKIP_BROWSER_GC=1 node node_modules/playwright/cli.js install firefox
USER myuser

CMD ["node", "dist/main.js"]
