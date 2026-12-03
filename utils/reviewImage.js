// ================================================================
// KAGE Culture — Review photo compression & storage pipeline
// ----------------------------------------------------------------
// Automatically compresses customer-uploaded review photos on the
// server (EXIF-corrected, resized to <= 1200px long edge, WebP
// quality ladder targeting <= 250 KB) and persists them via the
// standard image storage helper (Vercel Blob or local /uploads).
// ================================================================
const { persistImage } = require('./helpers');

const MAX_LONG_EDGE = 1200;
const QUALITY_STEPS = [78, 72, 65, 58];
const MAX_TARGET_BYTES = 250 * 1024;

function loadSharp() {
  try {
    return require('sharp');
  } catch (error) {
    console.warn('⚠️  sharp is not available — review photos are stored as uploaded:', error && error.message ? error.message : error);
    return null;
  }
}

async function encodeWithinBudget(makePipeline, maxBytes) {
  let last = null;
  let quality = QUALITY_STEPS[0];
  for (const q of QUALITY_STEPS) {
    const out = await makePipeline().webp({ quality: q }).toBuffer({ resolveWithObject: true });
    last = out;
    quality = q;
    if (out.data.length <= maxBytes) break;
  }
  return { ...last, quality };
}

async function processReviewImage(buffer) {
  if (!buffer || !buffer.length) return null;
  const sharp = loadSharp();
  if (!sharp) return null;
  try {
    const makePipeline = () => sharp(buffer, { failOn: 'none' })
      .rotate()
      .resize({
        width: MAX_LONG_EDGE,
        height: MAX_LONG_EDGE,
        fit: 'inside',
        withoutEnlargement: true
      });
    const out = await encodeWithinBudget(makePipeline, MAX_TARGET_BYTES);
    return {
      data: out.data,
      width: out.info ? out.info.width : null,
      height: out.info ? out.info.height : null,
      bytes: out.data.length,
      sourceBytes: buffer.length
    };
  } catch (error) {
    console.warn('⚠️  Review photo processing failed (falling back to original):', error && error.message ? error.message : error);
    return null;
  }
}

async function storeReviewImage(file) {
  if (!file || !file.buffer || !file.buffer.length) return null;
  const processed = await processReviewImage(file.buffer);
  if (processed && processed.data) {
    return persistImage(processed.data, 'review.webp');
  }
  return persistImage(file.buffer, file.originalname || 'review.jpg');
}

function parseReviewImages(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(u => typeof u === 'string' && u.trim());
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(u => typeof u === 'string' && u.trim()) : [];
  } catch (e) {
    return [];
  }
}

module.exports = {
  MAX_LONG_EDGE,
  MAX_TARGET_BYTES,
  processReviewImage,
  storeReviewImage,
  parseReviewImages
};
