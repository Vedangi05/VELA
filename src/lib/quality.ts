// On-device photo checks: is the picture too dark, too bright (glare) or blurry?
// Vela checks a tiny 160-pixel copy of each photo, which takes a few milliseconds,
// so it can tell the shopper how to fix the picture before trying to read it.

import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { analyzeJpegBase64, QUALITY_WIDTH, type Quality } from './qualityCore';

export * from './qualityCore';

/**
 * Checks a photo on the phone. Returns null if the check itself fails,
 * so callers can simply carry on with reading.
 */
export async function checkPhotoQuality(uri: string): Promise<Quality | null> {
  try {
    const ref = await ImageManipulator.manipulate(uri).resize({ width: QUALITY_WIDTH }).renderAsync();
    const small = await ref.saveAsync({ format: SaveFormat.JPEG, compress: 0.9, base64: true });
    return small.base64 ? analyzeJpegBase64(small.base64) : null;
  } catch {
    return null;
  }
}
