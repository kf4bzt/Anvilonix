FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY app.js server.js ./
COPY lib ./lib
COPY public ./public
RUN groupadd -g 10001 appuser && useradd -u 10001 -g appuser --no-create-home appuser && chmod -R a+rX /app && mkdir /data && chown 10001:10001 /data
USER 10001:10001
EXPOSE 8083
CMD ["node", "server.js"]
