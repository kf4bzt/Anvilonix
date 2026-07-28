# Incus Control v0.2.0-alpha.23.1

## Test Contract Fix

- Corrected the `/healthz` integration test to match the intentional response contract.
- The endpoint returns both `status` and `service`; the test now validates those fields explicitly instead of requiring an incomplete exact object match.
- No runtime behavior changed.
