import type { CameraView } from 'expo-camera';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

/**
 * Takes a photo and shrinks it to ~1024px wide before sending to Gemini.
 * Smaller photos upload faster and use less of the free quota, while shelf
 * text stays readable.
 */
export async function snapForAI(camera: CameraView, width = 1024): Promise<string | null> {
  const photo = await camera.takePictureAsync({ quality: 0.7, shutterSound: false });
  if (!photo?.uri) return null;
  const ref = await ImageManipulator.manipulate(photo.uri).resize({ width }).renderAsync();
  const out = await ref.saveAsync({ format: SaveFormat.JPEG, compress: 0.6, base64: true });
  return out.base64 ?? null;
}
