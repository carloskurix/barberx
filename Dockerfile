# BARBERX — Dockerfile opcional (no lo usa Render con render.yaml;
# sirve para Railway, VPS o para correr la app en un contenedor local).
# Uso: docker build -t barberx . && docker run -p 3000:3000 -e JWT_SECRET=... barberx
# Nota: en Docker la base SQLite también es efímera salvo que se monte
# un volumen en /app/data (docker run -v barberx-data:/app/data).
FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
