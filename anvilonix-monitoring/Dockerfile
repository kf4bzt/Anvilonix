FROM node:22-alpine
WORKDIR /app
COPY --chown=node:node package.json server.js lib.js demo.js ./
COPY --chown=node:node public ./public
USER node
ENV HOST=0.0.0.0 PORT=8090
EXPOSE 8090
CMD ["node", "server.js"]
