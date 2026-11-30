# Minnebok har ingen avhengigheter og ikke noe byggetrinn: bildet er bare Node og kildekoden.
#
#   docker build -t minnebok .
#   docker run -p 8787:8787 -v minnebok-data:/data --env-file .env minnebok
#
# Databasen og bildene ligger i /data. Uten et varig volum der forsvinner alt når
# beholderen byttes ut.

FROM node:24-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATA_DIR=/data

WORKDIR /app
COPY package.json ./
COPY server ./server
COPY shared ./shared
COPY web ./web

RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

CMD ["node", "--disable-warning=ExperimentalWarning", "server/main.js"]
