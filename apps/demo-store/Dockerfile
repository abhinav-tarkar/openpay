FROM node:22-alpine
WORKDIR /app
COPY apps/demo-store/server.mjs apps/demo-store/package.json ./
USER node
EXPOSE 4000
CMD ["node", "server.mjs"]
