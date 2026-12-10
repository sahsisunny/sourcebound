FROM node:22-alpine

WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY apps/api/package.json ./apps/api/package.json

RUN npm install --workspace=@sourcebound/api --include-workspace-root

COPY apps/api ./apps/api

RUN npm run build --workspace=@sourcebound/api

WORKDIR /app/apps/api

EXPOSE 4000

CMD ["node", "dist/index.js"]
