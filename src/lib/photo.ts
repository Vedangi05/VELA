import type { CameraView } from 'expo-camera';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

export type Snap = {
  /** Saved, upright JPEG on the phone (for on-device reading and photo checks). */
  uri: string;
  /** The same photo as base64, ready to send to Gemini if needed. */
  base64: string;
  width: number;
  height: number;
};

/**
 * Takes a photo and shrinks it to ~1024px wide. Smaller photos read faster on
 * the phone, upload faster and use less of the free AI quota, while shelf text
 * stays readable. The resize also turns the photo upright, which on-device
 * text reading needs.
 */
export async function snapPhoto(camera: CameraView, width = 1024): Promise<Snap | null> {
  const photo = await camera.takePictureAsync({ quality: 0.7, shutterSound: false });
  if (!photo?.uri) return null;
  const ref = await ImageManipulator.manipulate(photo.uri).resize({ width }).renderAsync();
  const out = await ref.saveAsync({ format: SaveFormat.JPEG, compress: 0.6, base64: true });
  if (!out.base64) return null;
  return { uri: out.uri, base64: out.base64, width: out.width, height: out.height };
}

/** Takes a photo and returns it as base64 for Gemini (kept for existing callers). */
export async function snapForAI(camera: CameraView, width = 1024): Promise<string | null> {
  return (await snapPhoto(camera, width))?.base64 ?? null;
}
