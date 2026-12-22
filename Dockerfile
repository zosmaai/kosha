FROM node:26-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/package-lock.json* ./web/
RUN npm ci
COPY . .
RUN npm run build -w web
EXPOSE 8791
RUN npx -y auth@1.7.30 --version >/dev/null 2>&1 || true
CMD ["sh", "-c", "mkdir -p /data && if [ -z \"$BETTER_AUTH_SECRET\" ]; then [ -f /data/bettersa ] || head -c 32 /dev/urandom | base64 > /data/bettersa; export BETTER_AUTH_SECRET=$(cat /data/bettersa); fi; cd web && npx -y auth@1.7.30 migrate --config ./src/lib/auth.ts -y && cd .. && npm run migrate && npm run start -w web -- -p 8791"]
