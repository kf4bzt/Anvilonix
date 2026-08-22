# Incus Control — thin Node image; talks to Incus over the network via mTLS.
FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Jarvis server-side voice: Kokoro-82M via kokoro-onnx
# (https://github.com/thewh1teagle/kokoro-onnx, MIT wrapper around
# Apache-2.0 model weights) is a Python package, not a standalone binary —
# installed into its own venv so it doesn't interfere with the base image's
# system Python. The model + voice pack are downloaded at build time so the
# running container needs no runtime network access to synthesize speech.
#
# git: shelled out to by lib/gitopsFetch.js to clone a GitOps source repo per
# reconcile tick — real git rather than a pure-JS reimplementation, for
# correct auth/protocol handling.
#
# int8 (quantized) model weights, not the 310MB fp32 release — ~109MB, so
# loading it into onnxruntime alongside Node in the same pod's memory limit
# doesn't risk an OOM kill mid-synthesis. Quality loss vs. fp32 is minor per
# Kokoro's own docs; this is a supported quality tier, not a fallback hack.
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv git curl \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/kokoro-venv \
    && /opt/kokoro-venv/bin/pip install --no-cache-dir kokoro-onnx soundfile \
    && mkdir -p /app/kokoro-model \
    && curl -fL -o /app/kokoro-model/kokoro-v1.0.int8.onnx https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/kokoro-v1.0.int8.onnx \
    && curl -fL -o /app/kokoro-model/voices-v1.0.bin https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/voices-v1.0.bin \
    && apt-get purge -y curl

COPY . .
ENV CONFIG_PATH=/app/config.json
ENV KOKORO_PYTHON=/opt/kokoro-venv/bin/python3
ENV KOKORO_MODEL=/app/kokoro-model/kokoro-v1.0.int8.onnx
ENV KOKORO_VOICES=/app/kokoro-model/voices-v1.0.bin
EXPOSE 8080

# Explicit, fixed UID/GID (not the base image's built-in `node` user) so the
# k8s manifest's securityContext.runAsUser/fsGroup can reference a known,
# self-defined value rather than an assumption about the base image.
RUN groupadd --gid 10001 appuser \
    && useradd --uid 10001 --gid appuser --no-create-home --shell /usr/sbin/nologin appuser
USER appuser

CMD ["node", "server.js"]
