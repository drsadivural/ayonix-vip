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

# Edge devices (AI boxes, NVRs): what the add-device command installs, served
# at /edge/ (Caddyfile): the scripts (deploy/edge), the agent (gateway/) as one
# package, and its face detector, OpenCV's YuNet (MIT licence). version.json
# names the agent in the package: the console offers an update to devices that
# run an older one.
FROM alpine:3.20 AS edge
RUN apk add --no-cache curl
ARG YUNET_URL=https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx
ARG YUNET_SHA256=8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4
COPY deploy/edge/ /edge/
COPY gateway/service /pkg/ayonix-edge/service
COPY gateway/installer /pkg/ayonix-edge/installer
COPY gateway/service_entry.py gateway/build_info.py gateway/requirements.txt gateway/requirements-edge.txt gateway/requirements-engine.txt /pkg/ayonix-edge/
RUN set -e; \
    find /pkg -name '__pycache__' -prune -exec rm -rf {} +; \
    AGENT="$(sed -n 's/^APP_VERSION = "\([0-9][0-9.]*\)".*/\1/p' /pkg/ayonix-edge/build_info.py)"; \
    [ -n "$AGENT" ]; \
    echo "$AGENT" > /pkg/ayonix-edge/installer/VERSION; \
    tar -C /pkg -czf /edge/ayonix-edge.tar.gz ayonix-edge; \
    sha256sum /edge/ayonix-edge.tar.gz | cut -d' ' -f1 > /edge/ayonix-edge.tar.gz.sha256; \
    printf '{"agent":"%s","sha256":"%s"}\n' "$AGENT" "$(cat /edge/ayonix-edge.tar.gz.sha256)" > /edge/version.json; \
    mkdir -p /edge/models; \
    curl -fsSL --retry 3 -o /edge/models/yunet.onnx "$YUNET_URL"; \
    echo "$YUNET_SHA256  /edge/models/yunet.onnx" | sha256sum -c -; \
    echo "$YUNET_SHA256" > /edge/models/yunet.onnx.sha256; \
    chmod -R a+rX /edge

FROM caddy:2.10-alpine
COPY --from=build /app/dist /srv
COPY --from=edge /edge /srv/edge
COPY deploy/tencent/Caddyfile /etc/caddy/Caddyfile
