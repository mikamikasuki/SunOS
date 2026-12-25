import sharp from 'sharp';
import { HttpError } from '../http.js';

/** Analysis uses an oriented, metadata-free derivative; the local original stays intact. */
export async function photoAnalysisCopy(original: Buffer, mime: string): Promise<string> {
  try {
    const image = sharp(original, { limitInputPixels: false }).rotate().keepIccProfile();
    const encoded = mime === 'image/jpeg' ? image.jpeg({ quality: 100, chromaSubsampling: '4:4:4' }) : mime === 'image/webp' ? image.webp({ lossless: true }) : image.png();
    return (await encoded.toBuffer()).toString('base64');
  } catch {
    throw new HttpError(400, 'PHOTO_DECODE_FAILED', '照片无法读取，请重新选择JPEG、PNG或WebP图片；尚未发送给模型');
  }
}
