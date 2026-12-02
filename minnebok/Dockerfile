# Minnebok har ingen avhengigheter og ikke noe byggetrinn: bildet er bare Node og kildekoden.
#
#   docker build -t minnebok .
#   docker run -p 8787:8787 -v minnebok-data:/data --env-file .env minnebok
#
# Databasen og bildene ligger i /data. Uten et varig volum der forsvinner alt når
# beholderen byttes ut.
#
# Beholderen starter som root, men bare et øyeblikk: tjeneren gir /data til brukeren i
# RUN_AS og bytter til den før den åpner databasen eller lytter (server/run-as.js). Slik
# virker volumet både når verten setter det inn som root og som en vanlig bruker. Startes
# beholderen med --user, kjører den som den brukeren fra første stund.

FROM node:24-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATA_DIR=/data \
    RUN_AS=node

WORKDIR /app
# Koden tilhører root og kan bare leses av tjeneren, ikke endres.
COPY package.json ./
COPY server ./server
COPY shared ./shared
COPY web ./web

# Ingen VOLUME-linje: volumet gis når beholderen startes (-v, eller [mounts] i fly.toml).
# En VOLUME-linje ville fått fly launch til å skrive om [mounts] i fly.toml.
RUN mkdir -p /data && chown node:node /data
EXPOSE 8787
# Tjeneren avslutter pent på SIGTERM og er ute innen 5 sekunder (server/main.js).
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

CMD ["node", "--disable-warning=ExperimentalWarning", "server/main.js"]
