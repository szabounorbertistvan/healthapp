/** Every progress photo of one person lives under this Cloudinary folder. */
export function progressFolder(userId: string): string {
  return `voinic/progress/${userId}`;
}

/**
 * Whether a stored progress-photo id belongs to this person. The row's
 * storage_path is what this server signs a viewing link for and what "delete"
 * destroys, so a row naming someone else's folder must never be saved, shown
 * or acted on (progress_photos_own_folder says the same in the database).
 */
export function isOwnProgressPhoto(userId: string, publicId: unknown): publicId is string {
  if (!userId || typeof publicId !== "string") return false;
  const folder = `${progressFolder(userId)}/`;
  return publicId.startsWith(folder) && /^[A-Za-z0-9_-]+$/.test(publicId.slice(folder.length));
}
