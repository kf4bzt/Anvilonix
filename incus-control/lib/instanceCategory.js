// A container running an OCI/Docker image is still Incus type 'container' —
// distinguished only by config['image.type'] === 'oci'.
export function instanceCategory(inst) {
  if (inst && inst.type === 'virtual-machine') return 'vm';
  const config = (inst && inst.config) || {};
  if (config['image.type'] === 'oci') return 'oci';
  return 'container';
}
