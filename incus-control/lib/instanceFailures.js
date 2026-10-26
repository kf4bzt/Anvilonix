// Return curated operational guidance; never forward guest paths or raw daemon errors.
export function instanceFailure(error,phase){
  const message=String(error?.message||''),prefix=phase==='start'?'Instance created, but boot did not confirm. ':phase==='boot'?'Instance boot did not confirm. ':'Instance creation did not confirm. ';
  let detail='Inspect instance inventory and boot output before retrying.';
  if(/secure\s*boot/i.test(message))detail='The image is incompatible with Secure Boot. Choose a compatible image or review its security settings in Control. No security setting was changed.';
  else if(/NVRAM|UEFI.*firmware|firmware.*UEFI/i.test(message))detail='Incus could not prepare the VM UEFI/NVRAM firmware state. Check the host Incus package version and VM state-volume firmware files. Preserve existing firmware state before attempting a repair.';
  else if(/no space left|not enough space|disk.*too small|smaller than.*image/i.test(message))detail='Check the image minimum disk size and free space on the selected storage pool.';
  else if(/not enough memory|cannot allocate memory|out of memory/i.test(message))detail='Check the host memory reserve and the instance memory limit.';
  else if(/KVM|hardware virtualization/i.test(message))detail='Check hardware virtualization support on the selected host.';
  else if(/image.*not found|failed to.*image/i.test(message))detail='Check image availability and connectivity to its catalog.';
  return prefix+detail+' No automatic retry or cleanup was performed.';
}
