/**
 * optimizeImages needs createImageBitmap + <canvas>, which Node does not have. The real behaviour is
 * covered in tests/e2e/optimize-images.e2e.test.ts; here the browser image APIs are replaced by small
 * sharp-backed fakes so the PDF-side logic (which stream gets replaced, what stays in the file,
 * which dictionary entries survive) can be checked quickly.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import sharp from 'sharp';
import { optimizeImages } from '@/app/lib/pdf/optimizeImages';
import { toFile, pageTexts } from '../helpers/fixtures';
import { makePhotoPdf, makeSMaskJpegPdf, pageImages, imageStreamsInFile } from './enhance-a.fixtures';

class FakeBitmap {
  constructor(readonly buf: Buffer, readonly width: number, readonly height: number) {}
  close() {}
}

class FakeCanvas {
  width = 0;
  height = 0;
  private src: Buffer | null = null;
  constructor(w?: number, h?: number) {
    if (w) this.width = w;
    if (h) this.height = h;
  }
  getContext() {
    return {
      drawImage: (bmp: FakeBitmap) => { this.src = bmp.buf; },
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4).fill(255), // fully opaque
      }),
    };
  }
  private async encode(type?: string, quality?: number): Promise<Blob> {
    if (!this.src) throw new Error('nothing drawn');
    const pipeline = sharp(this.src).resize(this.width, this.height, { fit: 'fill' });
    const buf =
      type === 'image/png'
        ? await pipeline.png().toBuffer()
        : await pipeline.jpeg({ quality: Math.max(1, Math.round((quality ?? 0.92) * 100)) }).toBuffer();
    return new Blob([buf as unknown as BlobPart], { type: type ?? 'image/png' });
  }
  toBlob(cb: (b: Blob | null) => void, type?: string, quality?: number) {
    this.encode(type, quality).then(cb, () => cb(null));
  }
  convertToBlob(opts: { type?: string; quality?: number } = {}) {
    return this.encode(opts.type, opts.quality);
  }
}

const g = globalThis as any;
const saved: Record<string, unknown> = {};

beforeAll(() => {
  for (const k of ['createImageBitmap', 'document', 'OffscreenCanvas']) saved[k] = g[k];
  g.createImageBitmap = async (blob: Blob) => {
    const buf = Buffer.from(await blob.arrayBuffer());
    const meta = await sharp(buf).metadata(); // rejects for raw pixel data, like the browser does
    return new FakeBitmap(buf, meta.width!, meta.height!);
  };
  g.document = { createElement: () => new FakeCanvas() };
  g.OffscreenCanvas = FakeCanvas;
});

afterAll(() => {
  for (const k of Object.keys(saved)) {
    if (saved[k] === undefined) delete g[k];
    else g[k] = saved[k];
  }
});

describe('optimizeImages (browser image APIs faked with sharp)', () => {
  it('the re-encoded JPEG replaces the page image in place (downscaled to 960x720, file halves)', async () => {
    const input = await makePhotoPdf({ pages: 1, px: [2000, 1500] });
    const out = await optimizeImages(toFile(input, 'a.pdf'), { quality: 0.6, maxResolution: 960 });
    const imgs = (await pageImages(out)).flat();
    expect(imgs).toHaveLength(1);
    expect(`${imgs[0].width}x${imgs[0].height}`).toBe('960x720');
    expect(out.length, `input ${input.length} B -> output ${out.length} B`).toBeLessThan(input.length * 0.5);
    expect(await pageTexts(out)).toEqual(['Photo page 1']);
  });

  it('no orphaned image streams are left in the file (stored == reachable)', async () => {
    const input = await makePhotoPdf({ pages: 1, px: [1000, 750] });
    const out = await optimizeImages(toFile(input, 'a.pdf'), { quality: 0.9, maxResolution: 3000 });
    const reachable = (await pageImages(out)).flat().length;
    const stored = (await imageStreamsInFile(out)).length;
    expect(stored, `stored=${stored} reachable=${reachable}`).toBe(reachable);
  });

  it('the quality option changes the painted image (q0.1 is far smaller than q1.0)', async () => {
    const input = await makePhotoPdf({ pages: 1, px: [1000, 750] });
    const lo = (await pageImages(await optimizeImages(toFile(input, 'a.pdf'), { quality: 0.1, maxResolution: 3000 }))).flat()[0];
    const hi = (await pageImages(await optimizeImages(toFile(input, 'a.pdf'), { quality: 1, maxResolution: 3000 }))).flat()[0];
    expect(lo.bytes, `q0.1 -> ${lo.bytes} B, q1.0 -> ${hi.bytes} B`).toBeLessThan(hi.bytes * 0.6);
  });

  it('keeps /SMask on a soft-masked JPEG (guards the fix: cloning the new stream over the old ref drops it)', async () => {
    const input = await makeSMaskJpegPdf([1400, 1000]);
    const out = await optimizeImages(toFile(input, 'a.pdf'), { quality: 0.7, maxResolution: 960 });
    const imgs = (await pageImages(out)).flat();
    expect(imgs).toHaveLength(1);
    expect(imgs[0].hasSMask).toBe(true);
  });

  it('does not touch a PDF without images', async () => {
    const { makePdf } = await import('../helpers/fixtures');
    const input = await makePdf({ pages: 2 });
    const out = await optimizeImages(toFile(input, 'a.pdf'));
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2']);
  });

  it('rejects zero-byte / non-PDF input', async () => {
    await expect(optimizeImages(toFile(new Uint8Array(0), 'e.pdf'))).rejects.toThrow();
    await expect(optimizeImages(toFile('nope', 'n.pdf'))).rejects.toThrow();
  });
});
