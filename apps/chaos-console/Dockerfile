# syntax=docker/dockerfile:1

# --- Stage 1: Builder (Vite React SPA) ---
FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src

RUN npm run build

# --- Stage 2: Runtime (lightweight nginx serving static SPA) ---
FROM nginx:1.27-alpine AS runtime

ENV CHAOS_CONSOLE_PORT=5175 \
    VITE_SIMULATOR_URL=http://localhost:8000 \
    NGINX_ENVSUBST_FILTER=CHAOS_CONSOLE_PORT

COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY docker-entrypoint-config.sh /docker-entrypoint.d/40-runtime-config.sh
RUN sed -i 's/\r$//' /etc/nginx/templates/default.conf.template /docker-entrypoint.d/40-runtime-config.sh && \
    chmod +x /docker-entrypoint.d/40-runtime-config.sh

COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 5175
