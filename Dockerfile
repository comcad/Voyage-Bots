# voyage-bots: the bot service and its page
FROM node:22-slim

WORKDIR /app
# one package: the Claude API's SDK, for the bots' language model (the rest is Node's own modules)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY . .
RUN mkdir -p /app/data && chown -R 1000:1000 /app/data
USER 1000:1000

# The page listens on 3012 by default (VOYAGE_BOTS_PORT)
EXPOSE 3012
CMD ["node", "src/main.mjs"]
