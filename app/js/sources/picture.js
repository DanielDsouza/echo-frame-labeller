// A picture (PNG, JPEG and the like) opened as a clip of one frame.
//
// It can be labelled and downloaded on its own, and it can sit on a canvas beside videos,
// where it stays the same on every frame. `still` tells a canvas not to count it when
// working out how fast and how long the canvas plays.

// A photo from a phone can be far bigger than any screen or video; past this size on its
// longer side it is made smaller when opened, so that it stays quick to draw.
export const LONGEST_SIDE = 4096;

const PICTURE_NAME = /\.(png|jpe?g|jfif|webp|gif|bmp|avif|heic|heif|tiff?)$/i;

/** Whether a file says, by its type or its name, that it is a picture. */
export function isPictureFile(file) {
  return !!file && (/^image\//.test(file.type || '') || PICTURE_NAME.test(file.name || ''));
}

function advice(message) {
  const err = new Error(message);
  err.isAdvice = true; // the message already says what to do
  return err;
}

function cannotShow(type) {
  if (type === 'HEIC') {
    return advice(
      'This is a HEIC photo, the kind iPhones take, which this browser cannot show. Save or export it as JPEG or PNG, then open that.',
    );
  }
  if (type === 'TIFF') {
    return advice('This is a TIFF picture, which this browser cannot show. Save it as PNG or JPEG, then open that.');
  }
  return advice(
    'This picture could not be read. It may be damaged, or of a kind this browser cannot show. Save it as PNG or JPEG, then open that.',
  );
}

/** Decodes the picture, turned the right way up, and no bigger than LONGEST_SIDE. */
async function decode(file, type) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw cannotShow(type);
  }
  const full = { width: bitmap.width, height: bitmap.height };
  const k = LONGEST_SIDE / Math.max(full.width, full.height);
  if (k >= 1) return { bitmap, full };
  try {
    return {
      bitmap: await createImageBitmap(bitmap, {
        resizeWidth: Math.max(1, Math.round(full.width * k)),
        resizeHeight: Math.max(1, Math.round(full.height * k)),
        resizeQuality: 'high',
      }),
      full,
    };
  } finally {
    bitmap.close();
  }
}

class PictureSource {
  constructor(file, type, bitmap, full) {
    this.file = file;
    this.type = type;
    this.width = bitmap.width;
    this.height = bitmap.height;
    this.frameCount = 1;
    this.fps = 30; // never played; only there so the sums that use it stay sensible
    this.still = true;
    const reduced = full.width !== this.width || full.height !== this.height;
    this.kind = `Picture${type ? `, ${type}` : ''}${reduced ? `, made smaller from ${full.width} × ${full.height}` : ''}`;
    this._bitmap = bitmap;
    this._loading = null;
    this._closed = false;
  }

  /** The picture. It belongs to this source: draw it straight away, and do not close it. */
  getFrame() {
    if (this._closed) return Promise.reject(new Error('The picture was closed'));
    if (this._bitmap) return Promise.resolve(this._bitmap);
    if (!this._loading) {
      // It was dropped from memory while something else was on screen: read the file again.
      this._loading = decode(this.file, this.type).then(
        ({ bitmap }) => {
          this._loading = null;
          if (this._closed) {
            bitmap.close();
            throw new Error('The picture was closed');
          }
          this._bitmap = bitmap;
          return bitmap;
        },
        (err) => {
          this._loading = null;
          throw err;
        },
      );
    }
    return this._loading;
  }

  prefetch() {}

  shareMemory() {}

  /** Free the decoded picture; it is read from the file again when next needed. */
  release() {
    this._bitmap?.close();
    this._bitmap = null;
  }

  close() {
    this._closed = true;
    this.release();
  }
}

/**
 * @param {File} file
 * @param {string} [type] what the file was recognised as: 'PNG', 'JPEG', …
 */
export async function openPicture(file, type = '') {
  const { bitmap, full } = await decode(file, type);
  return new PictureSource(file, type, bitmap, full);
}
