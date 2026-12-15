FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/package-lock.json* ./web/
RUN npm ci
COPY . .
RUN npm run build -w web
EXPOSE 8791
CMD sh -c "npm run migrate && npm run start -w web -- -p 8791"
