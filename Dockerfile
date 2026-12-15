FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/package-lock.json* ./web/
RUN npm ci
COPY . .
RUN npm run build -w web
EXPOSE 8791
RUN npx -y auth@1.7.30 --version >/dev/null 2>&1 || true
CMD sh -c "cd web && npx -y auth@1.7.30 migrate --config ./src/lib/auth.ts -y && cd .. && npm run migrate && npm run start -w web -- -p 8791"
