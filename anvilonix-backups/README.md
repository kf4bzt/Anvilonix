# Anvilonix Backups

Backup, snapshot, and restore tool for Incus VMs/containers and Docker
containers — a small self-hosted Node/Express app (see [server.js](server.js)),
deployed to the `talos-lab` Kubernetes cluster via ArgoCD.

## Deploying

There is no CI pipeline. A deploy is three manual steps: build and push the
image, bump the k8s manifest and push to git, then let ArgoCD apply it.

### 1. Build and push the image

```bash
cd anvilonix-backups
docker build -t 192.168.1.156:5000/anvilonix-backups:vN .
docker push 192.168.1.156:5000/anvilonix-backups:vN
```

Replace `vN` with the next version number — check what's already in the
registry with:

```bash
curl -s http://192.168.1.156:5000/v2/anvilonix-backups/tags/list
```

The registry (`192.168.1.156:5000`) is plain HTTP. Docker refuses to push to
it unless it's listed in the daemon's insecure registries — one-time setup
per workstation:

```bash
# /etc/docker/daemon.json
{ "insecure-registries": ["192.168.1.156:5000"] }
```

then `sudo systemctl restart docker`. Your user also needs to be in the
`docker` group (`sudo usermod -aG docker $USER`, then re-login) to run
`docker` without `sudo`.

### 2. Bump the k8s manifest and push

Edit [k8s/anvilonix-backups/deployment.yaml](k8s/anvilonix-backups/deployment.yaml) and bump the version in all
three places (`sed` does all three in one shot):

```bash
sed -i 's/anvilonix-backups:vN-1/anvilonix-backups:vN/g; s/value: "vN-1"/value: "vN"/' \
  ../k8s/anvilonix-backups/deployment.yaml
```

Commit and push to `main`:

```bash
git add k8s/anvilonix-backups/deployment.yaml
git commit -m "Deploy anvilonix-backups vN: <what changed>"
git push origin main
```

**Push the image before pushing the manifest change** — ArgoCD applies the
new tag as soon as it syncs, and if the image isn't in the registry yet the
pod sits in `ImagePullBackOff` until it is.

### 3. ArgoCD applies it automatically

`argocd/applications.yaml`'s `anvilonix-backups` Application watches `main`
at path `k8s/anvilonix-backups` with `automated: {prune: true, selfHeal:
true}` — no manual `kubectl apply` needed. It syncs on its own shortly after
the push lands.

### Verifying a rollout

Cluster access is via Omni's OIDC login (`kubectl oidc-login`, an
[int128/kubelogin](https://github.com/int128/kubelogin) krew plugin) using
`talos-lab-kubeconfig.yaml` in the repo root. One-time setup:

```bash
# install krew: https://krew.sigs.k8s.io/docs/user-guide/setup/install/
export PATH="$HOME/.krew/bin:$PATH"   # add to your shell rc
kubectl krew install oidc-login
```

Then:

```bash
KUBECONFIG=../talos-lab-kubeconfig.yaml kubectl -n anvilonix-backups rollout status deployment/anvilonix-backups
```

This pops a browser tab for Omni's SSO login the first time (or when the
cached token expires).

**Note on hostnames:** Omni's web UI/OIDC login lives at
`omni.timsseclab.com` (port 443, behind a Cloudflare Tunnel). The Kubernetes
API proxy `kubectl` actually talks to is a *separate* internal service on
port 8100, exposed through the same tunnel under its own hostname,
`omnik8s.timsseclab.com` (`kubeconfig`'s `server:` field points here). Both
hostnames need to be single-level subdomains of `timsseclab.com` — the
Cloudflare wildcard cert (`*.timsseclab.com`) only covers one level, so a
hostname like `k8s.omni.timsseclab.com` won't get a valid certificate.

A quick health check that doesn't need cluster access at all:

```bash
curl https://<public-app-URL>/healthz
```

### Rolling back

Every previous image tag stays in the registry, so a rollback is the same
process as a deploy: bump `deployment.yaml` back to the last-known-good `vN`,
commit, push.

## Deploying to an Incus container

For a standalone instance running directly on an Incus host (outside the
k8s/ArgoCD setup above) — native Node.js + systemd inside a Debian container,
no Docker involved. One-time container setup (Node.js install, system user,
`/etc/anvilonix-backups/config.json` + secrets, the systemd unit) isn't
scripted here; do that once by hand when the container is first created.

Once the container exists and the service is enabled, redeploy with:

```bash
deploy/incus-redeploy.sh [container-name]   # defaults to "anvilonix-backups"
```

This packages the current working tree, pushes it into the container,
replaces `/opt/anvilonix-backups` (app code only — config in
`/etc/anvilonix-backups` and data in `/var/lib/anvilonix-backups` are
untouched), reinstalls dependencies, restarts the service, and checks
`/healthz`.

## Local development

```bash
npm install
npm run init    # create the first admin user (interactive prompts)
npm start
npm test
```

See [.env.example](.env.example) / [config.example.json](config.example.json) for required
config (`SESSION_SECRET`, `ANVILONIX_SECRET`).
