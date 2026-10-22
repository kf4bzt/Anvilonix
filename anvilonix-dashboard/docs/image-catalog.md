# Instance wizard catalog recovery — 2026-10-13

Observed: the open wizard had only its image placeholder and an unavailable-catalog warning. Control logged one images/remote fetch failure caused by ETIMEDOUT, followed by a successful fetch. A fresh authenticated create-options read returned 115 remote products. The current Linux Containers simplestreams schema remains compatible with Control's parser; architecture filtering is working.

Dashboard now retries only the remote catalog GET once for transport/server failures, with a 12-second deadline per attempt. Authentication and other client errors are not retried. Persistent failure stays explicit; no local image is silently substituted and validation still rejects unavailable aliases.

The wizard shows compatible-image counts and distinguishes unavailable catalog from no compatible images. Retry image catalog reloads choices without clearing name/resources/storage/profile/network/cloud-init inputs; an existing image selection is retained only if still available and compatible. Outdated warnings are replaced on success. Late responses cannot replace a closed or changed workflow. This does not guarantee external catalog availability or retry instance mutations.

All 81 Dashboard tests pass, including transient recovery, bounded persistent failure and authorization/client-error behavior. The retry implementation preserves form entries and image-source selection; live browser verification is pending fresh sign-in. No guest instances are created for verification.

Image: 192.168.1.174:5000/anvilonix-dashboard:image-catalog-20261013-r1@sha256:bd6f5ed34aa636776375250946ac44bf4859fff0e36a7f38bac183120972ec1f

Post-rollout authenticated verification: 115 remote catalog products, including 98 compatible container choices and 80 VM choices; two local images and no catalog warnings. Deployment Ready. No instance creation submitted.
