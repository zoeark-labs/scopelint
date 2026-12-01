const fs = require('fs');
const path = require('path');

/**
 * Atomically persist JSON (object) or pre-serialized JSON/JSONL text.
 * Avoids truncated/corrupt files when parallel hooks rewrite the same path.
 */
function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const payload = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  const base = path.basename(filePath);
  const tmpPath = path.join(dir, `${base}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpPath, payload);
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      /* fail-open */
    }
    throw err;
  }
}

module.exports = { writeJsonAtomic };