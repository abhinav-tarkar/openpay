# Builds the API + worker image (same image, different command). Build context: repo root.
FROM node:22-alpine AS build
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/checkout-sdk/package.json apps/checkout-sdk/
RUN npm ci --workspace @openpay/api --workspace @openpay/checkout-sdk --include-workspace-root=false
COPY apps/checkout-sdk apps/checkout-sdk
COPY apps/api apps/api
RUN npm run build -w @openpay/checkout-sdk && npm run build -w @openpay/api

FROM node:22-alpine AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
RUN npm ci --omit=dev --workspace @openpay/api --include-workspace-root=false

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /repo/node_modules ./node_modules
COPY --from=build /repo/apps/api/package.json ./package.json
COPY --from=build /repo/apps/api/dist ./dist
COPY --from=build /repo/apps/api/migrations ./migrations
COPY --from=build /repo/apps/checkout-sdk/dist ./checkout
ENV CHECKOUT_DIST=/app/checkout/
# /shared receives demo credentials from the seed job (read by the demo store).
RUN mkdir -p /shared && chown node:node /shared
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "dist/server.js"]
