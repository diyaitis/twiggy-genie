FROM node:22-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY public ./public
COPY src ./src
COPY data/catalogue.json ./data/catalogue.json
RUN mkdir /app/.state && chown node:node /app/.state
USER node
ENV NODE_ENV=production BIND_ADDRESS=0.0.0.0 PORT=3000
EXPOSE 3000
VOLUME ["/app/.state"]
CMD ["node", "src/server.js"]
