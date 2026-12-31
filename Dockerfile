FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci --no-fund --no-audit
COPY src src
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/dist dist
COPY migrations migrations
COPY ops/entry.cjs ops/grants.sql ./
USER node
STOPSIGNAL SIGTERM
ENTRYPOINT ["node","entry.cjs"]
CMD ["index"]
HEALTHCHECK --interval=15s --timeout=8s --retries=4 CMD ["node","-e","fetch('http://127.0.0.1:3000/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS client
WORKDIR /app
COPY frontend/package*.json ./
RUN npm ci --no-fund --no-audit
COPY frontend/ ./
RUN npm run build

FROM nginxinc/nginx-unprivileged:stable-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03 AS web
COPY --from=client /app/dist /usr/share/nginx/html
COPY ops/nginx.conf /etc/nginx/nginx.conf
USER 101
ENTRYPOINT ["nginx","-g","daemon off;"]
HEALTHCHECK --interval=15s --timeout=5s CMD wget -q --no-check-certificate --spider https://127.0.0.1:8443/ || exit 1
