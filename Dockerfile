FROM node:22-alpine
WORKDIR /app
COPY . .
ENV HOST=0.0.0.0 PORT=4000 DB_PATH=/data/tracker.db
VOLUME /data
EXPOSE 4000
CMD ["node", "server.js"]
