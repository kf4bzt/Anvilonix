// Remove cached (auto-pulled) local images that Incus will let go — skip any in use.
// Relies on Incus refusing to delete an in-use image (caught and counted as skipped).
export async function pruneCachedImages(client) {
  const images = await client.listImages();
  let removed = 0;
  let freed = 0;
  let skipped = 0;
  for (const img of (Array.isArray(images) ? images : [])) {
    if (!img.cached) continue;
    try {
      await client.deleteImage(img.fingerprint);
      removed += 1;
      freed += Number(img.size) || 0;
    } catch {
      skipped += 1;
    }
  }
  return { removed, freed, skipped };
}
