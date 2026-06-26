# Talos Linux Homelab Cluster — Bare Metal + Proxmox Checklist

**Assumptions:** Talos version is the current stable release as of build time; Proxmox VE 8.x; all 5 nodes live on the same flat LAN/subnet with a DHCP range that does *not* cover the VIP or any node static/reserved IPs. You'll supply your own subnet, VIP, node IPs, and discovered disk/interface names at the points flagged below — nothing here guesses those for you.

---

## Phase 1: Pre-Install Prep (Image, BIOS, VM Creation)

- [ ] Download the latest Talos **metal** ISO/RAW image for the Z400 from Image Factory (https://factory.talos.dev) or the Talos GitHub releases page.
  - [ ] If you need specific extensions (e.g. iscsi-tools; qemu-guest-agent not needed here since this is bare metal), generate a custom schematic via Image Factory rather than using the generic ISO. Note the schematic ID if so — you'll reuse it for upgrades later.
- [ ] Download the **nocloud**/**metal** Talos image variant appropriate for Proxmox VMs (the qemu-guest-agent extension is recommended for Proxmox-managed VMs so Proxmox can report guest IP/status).
- [ ] Flash the Z400 ISO to a USB stick (`dd`, Rufus, Ventoy). **[CRITICAL]** verify you're writing to the correct USB device, not an internal disk.
- [ ] **Z400 BIOS prep:**
  - [ ] Enter BIOS/UEFI, confirm boot mode (UEFI preferred over Legacy/CSM).
  - [ ] Disable Secure Boot unless using a signed Talos image.
  - [ ] Set boot order to prioritize USB for this install pass.
  - [ ] Confirm AHCI mode for the disk controller (not RAID).
  - [ ] Note which internal disk Talos will install to — confirm the actual `/dev/sdX`/`/dev/nvmeXn1` path in Phase 3, don't assume.
- [ ] Boot the Z400 from USB, confirm it reaches Talos maintenance mode.
- [ ] **Create 4 Proxmox VMs (2 per host)** — one CP + one worker per host:
  - [ ] vCPU: 2 cores per CP VM, 2-4 cores per worker VM.
  - [ ] RAM: 4 GB minimum per CP VM (etcd is memory-sensitive), 2-4 GB per worker VM.
  - [ ] Disk: 32-64 GB, **VirtIO SCSI single** controller on `scsi0`.
  - [ ] NIC: **VirtIO (paravirtualized)**, bridged to the same LAN bridge (e.g. `vmbr0`) as the Z400 — all 5 nodes must be L2-adjacent for the ARP-based VIP to work.
  - [ ] Boot/CD: attach the Talos image as boot device, CD-ROM first.
  - [ ] Machine type: q35; BIOS: OVMF (UEFI) + EFI disk, for consistency with the Z400.
  - [ ] Start all 4 VMs, confirm each reaches Talos maintenance mode.
- [ ] **[Environment-specific]** Note your actual LAN subnet and DHCP pool range, so you know what's free for static/VIP use later.

---

## Phase 2: Admin Workstation Tooling

- [ ] Install `talosctl`: `curl -sL https://talos.dev/install | sh`
- [ ] Verify: `talosctl version --client`
- [ ] Install `kubectl` matching (or within one minor version of) Talos's Kubernetes version.
- [ ] Verify: `kubectl version --client`
- [ ] Create a working directory, e.g. `~/talos-homelab/`, for generated configs.

---

## Phase 3: Boot Into Maintenance Mode & Discover Nodes

- [ ] Record the **maintenance-mode IP** of all 5 nodes (console or DHCP lease table). **[Environment-specific]** build the mapping: Z400=…, ProxA-CP=…, ProxA-Worker=…, ProxB-CP=…, ProxB-Worker=….
- [ ] For each node:
  ```
  talosctl get links --insecure -n <node-ip>
  talosctl get addresses --insecure -n <node-ip>
  ```
- [ ] **[Environment-specific, CRITICAL]** Record each node's actual **interface name** — don't assume uniformity between the Z400's bare-metal NIC and the Proxmox VMs' VirtIO NICs.
- [ ] For each node:
  ```
  talosctl get disks --insecure -n <node-ip>
  ```
- [ ] **[Environment-specific, CRITICAL]** Record each node's **install disk path** — confirm per node, don't assume it matches across bare metal vs VMs.
- [ ] Build a table: **role → maintenance IP → interface name → disk path**. This is the most error-prone part of the build — keep it handy through Phases 5-6.

---

## Phase 4: Generate Cluster Machine Config

- [ ] **[Environment-specific]** Choose your VIP (free static IP, same subnet, outside DHCP pool). Confirm free: `ping -c2 <chosen-vip>` should get no response.
- [ ] Generate base config, using the VIP as the cluster endpoint:
  ```
  talosctl gen config homelab https://<VIP>:6443 --output-dir ~/talos-homelab/
  ```
- [ ] Inspect `controlplane.yaml`/`worker.yaml` for expected cluster name/Kubernetes version.
- [ ] **[CRITICAL]** Back up the generated directory (embedded PKI) — losing it pre-bootstrap just means regenerating; losing it post-bootstrap without an etcd backup means you can't re-admin the cluster.

---

## Phase 5: Patch Configs (VIP + Per-Node Differences)

- [ ] Create a VIP patch (likely two variants — Z400 interface name vs Proxmox interface name):
  ```yaml
  machine:
    network:
      interfaces:
        - interface: <discovered-interface-name>
          dhcp: true
          vip:
            ip: <VIP>
  ```
  - [ ] **[Environment-specific]** Decide DHCP-with-reservation per node (simplest for a lab) vs static IPs.
- [ ] Create per-node disk patches, e.g. `patch-disk-z400.yaml`, `patch-disk-proxmox.yaml`:
  ```yaml
  machine:
    install:
      disk: <discovered-disk-path>
  ```
- [ ] Merge into final per-node configs for the 3 CP nodes:
  ```
  talosctl machineconfig patch controlplane.yaml --patch @patch-vip-<variant>.yaml --patch @patch-disk-<variant>.yaml -o cp-z400.yaml
  talosctl machineconfig patch controlplane.yaml --patch @patch-vip-<variant>.yaml --patch @patch-disk-<variant>.yaml -o cp-proxa.yaml
  talosctl machineconfig patch controlplane.yaml --patch @patch-vip-<variant>.yaml --patch @patch-disk-<variant>.yaml -o cp-proxb.yaml
  ```
- [ ] Merge into final configs for the 2 worker nodes (no VIP block on workers):
  ```
  talosctl machineconfig patch worker.yaml --patch @patch-disk-proxmox.yaml -o worker-proxa.yaml
  talosctl machineconfig patch worker.yaml --patch @patch-disk-proxmox.yaml -o worker-proxb.yaml
  ```
- [ ] **[CRITICAL]** Cross-check against your Phase 3 table — applying a bare-metal disk patch to a VM (or vice versa) fails the install or targets the wrong disk.

---

## Phase 6: Apply Configs to Each Node

- [ ] **[CRITICAL]** Apply each file to the correct maintenance IP per your table:
  ```
  talosctl apply-config --insecure -n <z400-ip> --file cp-z400.yaml
  talosctl apply-config --insecure -n <proxa-cp-ip> --file cp-proxa.yaml
  talosctl apply-config --insecure -n <proxa-worker-ip> --file worker-proxa.yaml
  talosctl apply-config --insecure -n <proxb-cp-ip> --file cp-proxb.yaml
  talosctl apply-config --insecure -n <proxb-worker-ip> --file worker-proxb.yaml
  ```
- [ ] Watch each node reboot and apply config (insecure API closes once a real config lands).
- [ ] If a node's IP changes post-reboot, re-discover (`talosctl get addresses --insecure -n <new-ip>`) and reconcile against your table.

---

## Phase 7: Set Context & Bootstrap etcd

- [ ] ```
  export TALOSCONFIG=~/talos-homelab/talosconfig
  talosctl config endpoint <cp-z400-ip> <proxa-cp-ip> <proxb-cp-ip>
  talosctl config node <cp-z400-ip>
  ```
- [ ] **[CRITICAL] Bootstrap etcd exactly once**, on a single CP node:
  ```
  talosctl bootstrap -n <cp-z400-ip>
  ```
  Never re-run bootstrap against another node or after the cluster already exists — it can fork/corrupt etcd state.
- [ ] Watch progress: `talosctl dmesg -n <cp-z400-ip>` or `talosctl get members -n <cp-z400-ip>` until the other 2 CPs join.

---

## Phase 8: Retrieve kubeconfig & Verify Cluster Health

- [ ] ```
  talosctl kubeconfig ~/talos-homelab/ -n <cp-z400-ip>
  export KUBECONFIG=~/talos-homelab/kubeconfig
  ```
- [ ] **[Environment-specific]** Confirm the VIP answers: `ping -c3 <VIP>`, then point talosctl at it going forward: `talosctl config endpoint <VIP>`.
- [ ] ```
  kubectl get nodes -o wide
  ```
  Expect **3 Ready control-plane + 2 Ready worker**. If any `NotReady`, stop and check `kubectl describe node <name>` / `talosctl logs -n <node-ip> kubelet`.
- [ ] ```
  talosctl health -n <cp-z400-ip> --control-plane-nodes <cp-z400-ip>,<proxa-cp-ip>,<proxb-cp-ip> --worker-nodes <proxa-worker-ip>,<proxb-worker-ip>
  ```
- [ ] **[CRITICAL]** Test VIP failover now: power off/reboot whichever node currently holds the VIP, confirm `ping <VIP>` keeps responding and `kubectl get nodes` still works via the VIP — verify it actually works rather than discovering it doesn't during a real outage later.

---

## Phase 9: Confirm CNI & CoreDNS Health

- [ ] ```
  kubectl get pods -n kube-system -o wide | grep -i flannel
  kubectl get pods -n kube-system -l k8s-app=kube-dns
  kubectl get pods -n kube-system
  ```
  No CrashLoopBackOff anywhere.
- [ ] ```
  kubectl run dns-test --rm -it --image=busybox:1.36 --restart=Never -- nslookup kubernetes.default
  ```
  Expect a resolved ClusterIP.

---

## Phase 10: Deploy First App (Smoke Test)

- [ ] `~/talos-homelab/hello-app.yaml`:
  ```yaml
  apiVersion: apps/v1
  kind: Deployment
  metadata:
    name: hello-nginx
  spec:
    replicas: 2
    selector:
      matchLabels:
        app: hello-nginx
    template:
      metadata:
        labels:
          app: hello-nginx
      spec:
        containers:
          - name: nginx
            image: nginx:stable
            ports:
              - containerPort: 80
  ---
  apiVersion: v1
  kind: Service
  metadata:
    name: hello-nginx
  spec:
    type: NodePort
    selector:
      app: hello-nginx
    ports:
      - port: 80
        targetPort: 80
        nodePort: 30080
  ```
- [ ] `kubectl apply -f ~/talos-homelab/hello-app.yaml`
- [ ] ```
  kubectl get pods -o wide -l app=hello-nginx
  kubectl get endpoints hello-nginx
  ```
  Both replicas Running, ideally scheduled on different workers.
- [ ] ```
  curl http://<any-node-ip>:30080
  ```
  Expect the nginx welcome page.
- [ ] Cross-check via port-forward (isolates kube-proxy/NodePort from raw pod networking):
  ```
  kubectl port-forward svc/hello-nginx 8080:80
  curl http://localhost:8080
  ```
- [ ] If both return the nginx page: scheduler, CNI, kube-proxy/Service networking, and CoreDNS are all confirmed working across all 3 failure domains.

---

## Closure

- [ ] Save final per-node configs, patches, `talosconfig`, `kubeconfig` durably — not only on a machine that could die.
- [ ] Persist your node table (role, IP, interface, disk, physical host) — needed for upgrades/troubleshooting/adding nodes later.
- [ ] Document the VIP somewhere outside the cluster itself.
- [ ] Clean up the throwaway `dns-test` pod if it didn't auto-remove.
