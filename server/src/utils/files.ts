import type { UploadedAudioFile } from '../backends/types.js';

/** 把内存中的上传文件包装成 fetch 可提交的 File；断言用于满足 undici 的 BlobPart 类型要求，避免复制大文件 */
export function toFile(file: UploadedAudioFile): File {
  const bytes = new Uint8Array(
    file.buffer.buffer,
    file.buffer.byteOffset,
    file.buffer.byteLength,
  ) as Uint8Array<ArrayBuffer>;
  return new File([bytes], file.originalName, { type: file.mimeType });
}
