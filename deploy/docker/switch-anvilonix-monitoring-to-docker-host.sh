#!/usr/bin/env bash
# Make docker-host's anvilonix-monitoring the only copy. Run wherever kubectl
# reaches the cluster, after import-anvilonix-monitoring.sh:
#
#   deploy/docker/switch-anvilonix-monitoring-to-docker-host.sh
#
# It turns off ArgoCD auto-sync, scales the K3s deployment to 0, and points
# the K3s Service at docker-host, so 192.168.1.178:8090 and in-cluster
# clients (anvilonix-dashboard's MONITORING_URL) keep working. To roll back:
#   kubectl -n anvilonix-monitoring delete endpointslice anvilonix-monitoring-docker-host
#   kubectl -n anvilonix-monitoring patch svc anvilonix-monitoring -p '{"spec":{"selector":{"app":"anvilonix-monitoring"}}}'
#   kubectl -n anvilonix-monitoring scale deploy/anvilonix-monitoring --replicas=1
set -euo pipefail

NS=anvilonix-monitoring
DOCKER_HOST_IP="${DOCKER_HOST_IP:-192.168.1.223}"

curl -fsS -m 5 "http://$DOCKER_HOST_IP:8090/healthz" >/dev/null \
  || { echo "anvilonix-monitoring is not answering on $DOCKER_HOST_IP:8090; run the import first" >&2; exit 1; }

echo "Turning off ArgoCD auto-sync..."
kubectl -n argocd patch applications.argoproj.io anvilonix-monitoring --type merge \
  -p '{"spec":{"syncPolicy":{"automated":{"enabled":false}}}}'

echo "Scaling the K3s deployment to 0..."
kubectl -n "$NS" scale deploy/anvilonix-monitoring --replicas=0
kubectl -n "$NS" wait --for=delete pod -l app=anvilonix-monitoring --timeout=120s

echo "Pointing the Service at docker-host..."
kubectl -n "$NS" patch svc anvilonix-monitoring --type json -p '[{"op":"remove","path":"/spec/selector"}]'
kubectl -n "$NS" apply -f - <<EOF
apiVersion: discovery.k8s.io/v1
kind: EndpointSlice
metadata:
  name: anvilonix-monitoring-docker-host
  labels:
    kubernetes.io/service-name: anvilonix-monitoring
    endpointslice.kubernetes.io/managed-by: homelab-migration
  annotations:
    homelab/purpose: anvilonix-monitoring moved to docker-host ($DOCKER_HOST_IP) on $(date +%F); this keeps 192.168.1.178:8090 and in-cluster clients working
addressType: IPv4
endpoints:
- addresses: ["$DOCKER_HOST_IP"]
  conditions: {ready: true}
ports:
- {name: http, port: 8090, protocol: TCP}
EOF

sleep 3
curl -fsS -m 5 http://192.168.1.178:8090/healthz >/dev/null \
  && echo "192.168.1.178:8090 now answers from docker-host." \
  || echo "192.168.1.178:8090 is not answering yet; check the EndpointSlice" >&2
