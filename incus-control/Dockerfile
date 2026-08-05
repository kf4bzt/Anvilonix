# Incus Control — thin Node image; talks to Incus over the network via mTLS.
FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Jarvis server-side voice: Piper TTS (https://github.com/OHF-Voice/piper1-gpl,
# GPL-3.0) is a Python package, not a standalone binary — installed into its
# own venv so it doesn't interfere with the base image's system Python. One
# voice model (en_GB-alan-medium) is downloaded at build time so the running
# container needs no runtime network access to synthesize speech.
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/piper-venv \
    && /opt/piper-venv/bin/pip install --no-cache-dir piper-tts \
    && mkdir -p /app/piper-voices \
    && cd /app/piper-voices \
    && /opt/piper-venv/bin/python3 -m piper.download_voices en_GB-alan-medium

COPY . .
ENV CONFIG_PATH=/app/config.json
ENV PIPER_PYTHON=/opt/piper-venv/bin/python3
ENV PIPER_MODEL=/app/piper-voices/en_GB-alan-medium.onnx
EXPOSE 8080
CMD ["node", "server.js"]
