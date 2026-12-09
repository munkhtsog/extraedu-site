FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY courses.json ./
ENV NODE_ENV=production PORT=3000
VOLUME /app/data
EXPOSE 3000
USER node
CMD ["node", "src/server.js"]
