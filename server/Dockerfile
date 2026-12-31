# Build from the root of the repository: docker build -f server/Dockerfile -t cinedex-server .
FROM node:26-alpine
WORKDIR /app
# Shared with the app: the data model and the totals of a diary.
COPY js/schema.js js/totals.js js/
COPY server/ server/
RUN echo '{"type":"module"}' > package.json && mkdir /data && chown node:node /data
ENV NODE_ENV=production NODE_NO_WARNINGS=1 DATA_DIR=/data PORT=8080
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server/index.js"]
