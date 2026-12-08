# Debian rather than Alpine: @libsql/client ships a glibc native build, and npm ci picks it here
# instead of reusing the Windows node_modules.
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# the standalone build needs no Python. It lands where config.js looks for a bundled copy, owned by the
# app user, so the update button in the settings can replace it. Node is already here, yt-dlp is told to
# use it for the YouTube JavaScript challenges instead of looking for Deno.
RUN curl -fsSL -o /app/yt-dlp https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux \
  && chmod +x /app/yt-dlp \
  && printf -- '--js-runtimes node\n' > /etc/yt-dlp.conf

COPY . .
RUN mkdir -p /app/data && chown -R node:node /app
USER node

# data/ holds the database, the audio and the covers: mount a volume there or everything goes with the container.
VOLUME /app/data
ENV ZIQ_HOST=0.0.0.0 PORT=3100
EXPOSE 3100
CMD ["node", "server.js"]
