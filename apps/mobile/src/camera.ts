// Proof-of-delivery photo capture. IMPLEMENTED, NOT DEVICE-VERIFIED (needs a real camera).
// The photo is sent through the existing authorized endpoint POST /api/deliveries/:id/proof; the server sniffs the image
// type, enforces the size limit and decides whether this rider may upload for this delivery right now.
import * as ImagePicker from 'expo-image-picker';

const MAX_BYTES = 1_900_000; // server limit is 2 MB of decoded image

export type CaptureResult = { ok: true; dataUrl: string } | { ok: false; reason: 'permission' | 'cancelled' | 'too-large' };

export async function captureProofPhoto(): Promise<CaptureResult> {
  const perm = await ImagePicker.requestCameraPermissionsAsync();
  if (!perm.granted) return { ok: false, reason: 'permission' };
  for (const quality of [0.5, 0.3, 0.15]) {
    const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality, base64: true, allowsEditing: false, exif: false });
    if (r.canceled || !r.assets?.[0]?.base64) return { ok: false, reason: 'cancelled' };
    const b64 = r.assets[0].base64!;
    if (Math.floor((b64.length * 3) / 4) <= MAX_BYTES) return { ok: true, dataUrl: `data:image/jpeg;base64,${b64}` };
    // too large at this quality: retake at a lower quality
  }
  return { ok: false, reason: 'too-large' };
}
