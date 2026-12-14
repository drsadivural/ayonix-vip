/**
 * Store each enrolment face as a photo of the person, and register its face
 * template linked to that photo.
 *
 * Linked, a template is deleted with its photo, so the person's photos show
 * every face they are recognised from, and removing one stops them being
 * recognised from it. (Only the best face used to be stored; the templates
 * of the others could be neither seen nor removed.)
 *
 * The best face goes last: the newest photo is the person's thumbnail.
 */
export async function storeFacesAsPhotos<F extends { blob: Blob }>(
  faces: F[],
  best: F,
  upload: (file: File, face: F) => Promise<{ id: string }>,
  register: (face: F, photoId: string) => Promise<void>,
): Promise<number> {
  const inOrder = [...faces.filter((f) => f !== best), ...(faces.includes(best) ? [best] : [])];
  let n = 0;
  for (const face of inOrder) {
    n += 1;
    const file = new File([face.blob], `face-${Date.now()}-${n}.jpg`, { type: "image/jpeg" });
    const photo = await upload(file, face);
    await register(face, photo.id);
  }
  return n;
}
