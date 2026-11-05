const MAX_AVATAR_DATA_URL_LENGTH = 100_000;

export const imageFileToAvatarDataUrl = async (file) => {
  if (!file || !file.type?.startsWith('image/')) throw new Error('Choose an image file.');
  if (file.size > 12 * 1024 * 1024) throw new Error('Choose an image smaller than 12 MB.');
  if (typeof createImageBitmap !== 'function') throw new Error('This system cannot process profile images.');

  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const side = 192;
    const cropSize = Math.min(bitmap.width, bitmap.height);
    const sourceX = Math.floor((bitmap.width - cropSize) / 2);
    const sourceY = Math.floor((bitmap.height - cropSize) / 2);
    canvas.width = side;
    canvas.height = side;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not process that image.');
    context.drawImage(bitmap, sourceX, sourceY, cropSize, cropSize, 0, 0, side, side);

    let image = canvas.toDataURL('image/webp', 0.78);
    if (image.length > MAX_AVATAR_DATA_URL_LENGTH) image = canvas.toDataURL('image/jpeg', 0.68);
    if (image.length > MAX_AVATAR_DATA_URL_LENGTH) throw new Error('That image is too detailed. Choose a smaller image.');
    return image;
  } finally {
    bitmap.close?.();
  }
};
