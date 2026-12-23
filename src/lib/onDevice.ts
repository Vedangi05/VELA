// Runs the on-device checks on one photo: text reading + photo quality, in parallel.

import { readTextOnDevice } from './ocr';
import type { Snap } from './photo';
import { adviceFor, checkPhotoQuality, FEW_LINES, type Quality } from './quality';

export { adviceFor, FEW_LINES };

export type DeviceRead = {
  /** Lines of text read on the phone, or null if on-device reading isn't available. */
  lines: string[] | null;
  quality: Quality | null;
  /**
   * A tip to fix the photo ("too dark", "hold still"), only when the photo is
   * bad AND little text could be read. Null when there's nothing useful to say.
   */
  advice: string | null;
};

export async function readOnDevice(snap: Snap): Promise<DeviceRead> {
  const [lines, quality] = await Promise.all([readTextOnDevice(snap.uri), checkPhotoQuality(snap.uri)]);
  return { lines, quality, advice: adviceFor(lines, quality) };
}
