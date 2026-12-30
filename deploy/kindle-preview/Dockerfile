ARG API_IMAGE
FROM mcr.microsoft.com/playwright@sha256:eff16c30e6f3f4af0a03fa4b706120d5e9b0891c344a27d64559aff5900a4a27 AS renderer
WORKDIR /app
COPY package.json package-lock.json ./
RUN node -e 'const fs=require("node:fs"),l=require("./package-lock.json"),p=l.packages,v=p["node_modules/playwright"].version,d={dependencies:{playwright:v}};fs.writeFileSync("package.json",JSON.stringify({type:"module",...d}));fs.writeFileSync("package-lock.json",JSON.stringify({lockfileVersion:3,packages:{"":d,...Object.fromEntries(["playwright","playwright-core"].map(n=>["node_modules/"+n,{...p["node_modules/"+n],dev:false}]))}}))' \
 && npm ci --ignore-scripts --no-audit --no-fund --omit=optional && npm cache clean --force
COPY src ./src
COPY server/kindle ./server/kindle
COPY deploy/kindle-preview/renderer.js ./deploy/kindle-preview/renderer.js
USER pwuser
CMD ["node","deploy/kindle-preview/renderer.js"]

FROM ${API_IMAGE} AS web
COPY src ./src
COPY server/kindle ./server/kindle
COPY deploy/kindle-preview/web.js deploy/kindle-preview/egress.js ./deploy/kindle-preview/
USER node
CMD ["node","deploy/kindle-preview/web.js"]
