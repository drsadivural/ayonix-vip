# The console, built for a self-hosted server, behind Caddy (compose.yml,
# service `web`). The build is the same for every server: the server's API
# address and public key reach the console at runtime through /env.js
# (see Caddyfile and src/lib/backend.ts).
#
# Built from the repository root:
#   docker build -f deploy/tencent/web.Dockerfile -t ayonix-frs/web:TAG .

FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
ENV VITE_OFFLINE_MODE=false
RUN npm run build

FROM caddy:2.10-alpine
COPY --from=build /app/dist /srv
COPY deploy/tencent/Caddyfile /etc/caddy/Caddyfile
