FROM node:20-alpine

RUN apk add --no-cache ffmpeg

WORKDIR /app
COPY server.js /app/server.js

ENV PORT=8090
ENV RTMP_INGEST_PORT=1935
ENV DATA_DIR=/data

EXPOSE 8090

CMD ["node", "server.js"]
