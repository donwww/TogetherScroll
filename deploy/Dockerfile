FROM node:22-alpine
WORKDIR /app
COPY server/package.json server/index.js server/signaling.js ./
COPY server/node_modules/ws ./node_modules/ws
USER node
CMD ["node","index.js"]
