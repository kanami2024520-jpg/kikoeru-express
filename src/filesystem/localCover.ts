/**
 * 作品内部高清封面图解析与缓存。
 *
 * 递归扫描作品目录并按「封面/插画/插图等文件夹 + 文件名封面关键字 + 版本标记 +
 * 扩展名 + 分辨率/体积」打分；优先选择 PNG，其次 JPG/JPEG、WebP、BMP。
 * 找不到合理候选时由调用方回退到时后端原有的 DLsite 封面（通常仅 560x420）。
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { spawn } from 'child_process';
import { config } from '../config';
import { knex } from '../database/db';
import { idNumberToCode } from './idConverter';

const MAX_SCAN_DEPTH = 6;
const MAX_SCAN_FILES = 12000;
const RESOLVE_TTL_MS = 60_000;
const MAX_COVER_DIMENSION = 2048;
const MIN_COVER_BYTES = 12 * 1024;
const MIN_COVER_WIDTH = 500;
const MIN_COVER_HEIGHT = 350;
const MIN_COVER_AREA = 300_000;
const MAX_CANDIDATES_TO_TRY = 4;

const IMAGE_EXTENSIONS: Record<string, number> = {
  '.png': 3,
  '.jpg': 2,
  '.jpeg': 2,
  '.webp': 1,
  '.bmp': 0,
};

const COVER_FILENAME_TOKENS = [
  '封面', 'cover', '表紙', 'パッケージ', 'ジャケット', 'package', 'pake',
  'jacket', '主封面', 'メインカバー', 'maincover', 'main_cover',
];
const ASCII_COVER_TOKENS = ['cover', 'package', 'pake', 'jacket', 'maincover', 'main_cover'];
const HIGHRES_TOKENS = [
  '高画质', '高画質', '高分辨率', '高解像度', '原寸', '无损', '無損', '高清晰',
  'highres', 'high_res', 'hires', 'fullsize', 'full_size', 'full-size',
];
const CLEAN_VERSION_TOKENS = [
  '无logo', '无标志', '無標志', '无標志', 'no_logo', 'no-logo', 'nologo',
  'logo_off', 'logo-off', 'logo off', 'ロゴなし', 'ロゴ無し',
];
const MARKED_VERSION_TOKENS = ['有logo', '有标志', '有標志', 'ロゴあり', 'ロゴ付き'];
const ILLUST_FILENAME_TOKENS = [
  '插图', '插圖', '插画', '插畫', '主视觉', '主視覺', 'キービジュアル',
  'keyvisual', 'key_visual', 'イラスト', 'illustration',
];
const EXCLUDE_FOLDER_TOKENS = [
  '差分', '带台词', '帶台詞', '台词', '台詞', '手机壁纸', '手機壁紙',
  '壁纸', '壁紙', 'sample', 'サンプル', '角色', 'キャラ', '立ち絵', '立绘',
  'sns',
];
const EXCLUDE_FILENAME_TOKENS = [
  '差分', 'sample', 'サンプル', '壁纸', '壁紙', '手机壁纸', '手機壁紙',
  '图标', '图标', 'アイコン', 'sns', '曲目', 'tracklist', '列表',
  '角色', 'キャラ', '立ち絵', '立绘', '带台词', '帶台詞', '台词', '台詞',
  'thumbnail', 'thumb', 'preview', 'サムネイル', 'サムネ',
];
const STRONG_FOLDER_TOKENS = [
  '封面', 'cover', '表紙', 'パッケージ', 'ジャケット', 'package', 'pake', 'jacket',
];
const ILLUST_FOLDER_TOKENS = ['插画', '插图', '插圖', '画像', '图片', '圖片', 'img', 'image', 'illust'];
const EXTRA_FOLDER_TOKENS = ['特典', 'omake', 'ex数据', 'ex資料', '赠品', '贈品'];

interface ImageDimensions {
  width: number;
  height: number;
}

interface CoverCandidate {
  tier: number;
  filePath: string;
  mtimeMs: number;
  size: number;
  depth: number;
  width?: number;
  height?: number;
  keywordScore: number;
  extensionRank: number;
  aspectScore: number;
  area: number;
}

interface ResolveCacheEntry {
  expiresAt: number;
  candidates: CoverCandidate[];
  checkedPath?: string;
  checkedMtimeMs?: number;
  checkedSize?: number;
}

const resolveCache = new Map<number, ResolveCacheEntry>();
const buildPromises = new Map<string, Promise<string | null>>();

function lower(value: string): string {
  return value.toLowerCase();
}

function includesAsciiToken(text: string, token: string): boolean {
  let from = 0;
  while (from <= text.length - token.length) {
    const idx = text.indexOf(token, from);
    if (idx < 0) return false;
    const before = idx === 0 ? '' : text[idx - 1];
    const afterIdx = idx + token.length;
    const after = afterIdx >= text.length ? '' : text[afterIdx];
    const beforeOk = !/[a-z]/.test(before);
    const afterOk = !/[a-z]/.test(after);
    if (beforeOk && afterOk) return true;
    from = idx + 1;
  }
  return false;
}

function containsAnyToken(text: string, tokens: string[], asciiOnly = false): boolean {
  for (const token of tokens) {
    const t = lower(token);
    if (asciiOnly && /^[a-z0-9_ -]+$/.test(t)) {
      if (t.includes('_') || t.includes('-') || t.includes(' ')) {
        if (text.includes(t)) return true;
      } else if (includesAsciiToken(text, t)) {
        return true;
      }
    } else if (text.includes(t)) {
      return true;
    }
  }
  return false;
}

function readFileHead(filePath: string, maxBytes = 512 * 1024): Buffer | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const stat = fs.fstatSync(fd);
    if (stat.size <= 0) return null;
    const length = Math.min(stat.size, maxBytes);
    const buffer = Buffer.alloc(length);
    const bytesRead = fs.readSync(fd, buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } catch {
    return null;
  } finally {
    if (fd != null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function parseJpegDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset++;
      continue;
    }
    let marker = buf[offset + 1];
    while (marker === 0xff && offset + 2 < buf.length) {
      offset++;
      marker = buf[offset + 1];
    }
    offset += 2;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (marker === 0x01) continue;
    if (offset + 2 > buf.length) break;
    const segmentLength = buf.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buf.length) break;
    const isSof = (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segmentLength >= 7 && offset + 7 <= buf.length) {
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      if (width > 0 && height > 0) return { width, height };
    }
    offset += segmentLength;
  }
  return null;
}

function parsePngDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 24) return null;
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function parseBmpDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 26 || buf[0] !== 0x42 || buf[1] !== 0x4d) return null;
  const width = buf.readInt32LE(18);
  const rawHeight = buf.readInt32LE(22);
  const height = Math.abs(rawHeight);
  return width > 0 && height > 0 ? { width, height } : null;
}

function parseWebpDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 30) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return null;
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8X' && buf.length >= 30) {
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
    const b1 = buf[21];
    const b2 = buf[22];
    const b3 = buf[23];
    const b4 = buf[24];
    const width = 1 + (((b2 & 0x3f) << 8) | b1);
    const height = 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6));
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  return null;
}

function readImageDimensions(filePath: string, ext: string): ImageDimensions | null {
  const buf = readFileHead(filePath);
  if (buf == null) return null;
  try {
    if (ext === '.png') return parsePngDimensions(buf);
    if (ext === '.jpg' || ext === '.jpeg') return parseJpegDimensions(buf);
    if (ext === '.webp') return parseWebpDimensions(buf);
    if (ext === '.bmp') return parseBmpDimensions(buf);
  } catch {
    return null;
  }
  return null;
}

function folderScoreForPath(workDir: string, filePath: string): { score: number; strongFolder: boolean } {
  const relDir = path.relative(workDir, path.dirname(filePath));
  if (!relDir || relDir === '.') return { score: 0, strongFolder: false };
  const segments = relDir.split(path.sep).filter(Boolean);
  let score = 0;
  let strongFolder = false;
  for (const segment of segments) {
    const s = lower(segment);
    if (STRONG_FOLDER_TOKENS.some((k) => s.includes(lower(k)))) {
      score += 35;
      strongFolder = true;
    } else if (ILLUST_FOLDER_TOKENS.some((k) => s.includes(lower(k)))) {
      score += 15;
    }
    if (HIGHRES_TOKENS.some((k) => s.includes(lower(k)))) score += 10;
    if (EXTRA_FOLDER_TOKENS.some((k) => s.includes(lower(k)))) score -= 8;
  }
  return { score, strongFolder };
}

function pathHasExcludedFolder(workDir: string, filePath: string): boolean {
  const relDir = path.relative(workDir, path.dirname(filePath));
  if (!relDir || relDir === '.') return false;
  const segments = relDir.split(path.sep);
  return segments.some((segment) => {
    const s = lower(segment);
    return EXCLUDE_FOLDER_TOKENS.some((k) => s.includes(lower(k)));
  });
}

function scoreCandidate(
  workDir: string,
  filePath: string,
  depth: number,
  size: number,
  mtimeMs: number,
): CoverCandidate | null {
  if (pathHasExcludedFolder(workDir, filePath)) return null;
  const base = lower(path.basename(filePath));
  const ext = path.extname(base);
  const extensionRank = IMAGE_EXTENSIONS[ext];
  if (extensionRank === undefined) return null;
  if (EXCLUDE_FILENAME_TOKENS.some((k) => base.includes(lower(k)))) return null;

  const dimensions = readImageDimensions(filePath, ext);
  if (dimensions != null) {
    const { width, height } = dimensions;
    if (width < MIN_COVER_WIDTH || height < MIN_COVER_HEIGHT) return null;
    if (width * height < MIN_COVER_AREA) return null;
    const ratio = width / height;
    if (ratio < 0.5 || ratio > 2.2) return null;
  } else if (size < MIN_COVER_BYTES * 2) {
    return null;
  }
  if (size < MIN_COVER_BYTES) return null;

  const filenameCover = containsAnyToken(base, COVER_FILENAME_TOKENS, true);
  const filenameIllust = containsAnyToken(base, ILLUST_FILENAME_TOKENS, true);
  const folderInfo = folderScoreForPath(workDir, filePath);
  const coverTier = filenameCover || folderInfo.strongFolder;
  const illustTier = !coverTier && filenameIllust;
  if (!coverTier && !illustTier) return null;

  let keywordScore = 0;
  if (coverTier) keywordScore += 100;
  else keywordScore += 40;
  keywordScore += folderInfo.score;
  if (containsAnyToken(base, HIGHRES_TOKENS, true)) keywordScore += 20;
  if (containsAnyToken(base, CLEAN_VERSION_TOKENS, true) || /(^|[._-])off([._-]|$)/.test(base)) {
    keywordScore += 10;
  }
  if (containsAnyToken(base, MARKED_VERSION_TOKENS, true)) keywordScore -= 1;
  if (base.includes(lower('主封面')) || includesAsciiToken(base, 'main')) keywordScore += 5;
  if (base.startsWith(lower('封面')) || base.startsWith(lower('cover'))) keywordScore += 5;
  const stem = base.slice(0, base.length - ext.length);
  if (['封面', 'cover', 'pake', 'package', '表紙', 'パッケージ'].includes(stem)) {
    keywordScore += 10;
  }
  keywordScore -= Math.min(depth, 10);

  let aspectScore = 0;
  let area = size;
  if (dimensions != null) {
    area = dimensions.width * dimensions.height;
    const ratio = dimensions.width / dimensions.height;
    if (ratio >= 1.15 && ratio <= 1.55) aspectScore = 10;
    else if (ratio >= 0.9 && ratio <= 1.8) aspectScore = 5;
  }

  return {
    tier: coverTier ? 2 : 1,
    filePath,
    mtimeMs,
    size,
    depth,
    width: dimensions?.width,
    height: dimensions?.height,
    keywordScore,
    extensionRank,
    aspectScore,
    area,
  };
}

function compareCandidates(a: CoverCandidate, b: CoverCandidate): number {
  if (a.tier !== b.tier) return b.tier - a.tier;
  if (a.keywordScore !== b.keywordScore) return b.keywordScore - a.keywordScore;
  if (a.extensionRank !== b.extensionRank) return b.extensionRank - a.extensionRank;
  if (a.aspectScore !== b.aspectScore) return b.aspectScore - a.aspectScore;
  if (a.area !== b.area) return b.area - a.area;
  if (a.size !== b.size) return b.size - a.size;
  if (a.depth !== b.depth) return a.depth - b.depth;
  return a.filePath.localeCompare(b.filePath);
}

function scanWorkFolder(workDir: string): CoverCandidate[] {
  let scanned = 0;
  const candidates: CoverCandidate[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > MAX_SCAN_DEPTH || scanned >= MAX_SCAN_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (scanned >= MAX_SCAN_FILES) return;
      if (entry.name.startsWith('.') || entry.name === '@eaDir' || entry.name === '__MACOSX') continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      scanned++;
      const ext = path.extname(entry.name).toLowerCase();
      if (IMAGE_EXTENSIONS[ext] === undefined) continue;
      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.size < MIN_COVER_BYTES) continue;
      const candidate = scoreCandidate(workDir, fullPath, depth, stat.size, stat.mtimeMs);
      if (candidate != null) candidates.push(candidate);
    }
  };

  walk(workDir, 0);
  candidates.sort(compareCandidates);
  return candidates;
}

async function resolveCandidates(workId: number): Promise<CoverCandidate[]> {
  const cached = resolveCache.get(workId);
  const now = Date.now();
  if (cached != null && cached.expiresAt > now) {
    if (cached.candidates.length === 0) return [];
    if (cached.checkedPath != null) {
      try {
        const stat = fs.statSync(cached.checkedPath);
        if (stat.isFile() && stat.mtimeMs === cached.checkedMtimeMs && stat.size === cached.checkedSize) {
          return cached.candidates;
        }
      } catch {
        // 文件变化时重扫。
      }
    }
  }

  let work: { root_folder?: string; dir?: string } | undefined;
  try {
    work = await knex('t_work')
      .where({ id: workId })
      .first('root_folder', 'dir') as { root_folder?: string; dir?: string } | undefined;
  } catch {
    work = undefined;
  }
  if (!work || !work.root_folder || !work.dir) {
    resolveCache.set(workId, { expiresAt: now + RESOLVE_TTL_MS, candidates: [] });
    return [];
  }
  const rootFolder = config.rootFolders.find((rf) => rf.name === work.root_folder);
  const rootFolderPath = rootFolder != null && 'path' in rootFolder
    ? (rootFolder as { path?: string }).path
    : undefined;
  if (!rootFolderPath) {
    resolveCache.set(workId, { expiresAt: now + RESOLVE_TTL_MS, candidates: [] });
    return [];
  }
  const rootPath = path.resolve(rootFolderPath);
  const workDir = path.resolve(rootPath, work.dir);
  if (workDir !== rootPath && !workDir.startsWith(rootPath + path.sep)) {
    resolveCache.set(workId, { expiresAt: now + RESOLVE_TTL_MS, candidates: [] });
    return [];
  }
  let isDir = false;
  try {
    isDir = fs.statSync(workDir).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    resolveCache.set(workId, { expiresAt: now + RESOLVE_TTL_MS, candidates: [] });
    return [];
  }

  const candidates = scanWorkFolder(workDir);
  const top = candidates[0];
  resolveCache.set(workId, {
    expiresAt: now + RESOLVE_TTL_MS,
    candidates,
    checkedPath: top?.filePath,
    checkedMtimeMs: top?.mtimeMs,
    checkedSize: top?.size,
  });
  return candidates;
}

function coverCacheDir(): string {
  return path.join(config.coverFolderDir, '.local_cache');
}

function runFfmpeg(input: string, output: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const scaleFilter =
      `scale=w='min(iw,${MAX_COVER_DIMENSION})':h='min(ih,${MAX_COVER_DIMENSION})':force_original_aspect_ratio=decrease`;
    const child = spawn('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', input,
      '-vf', scaleFilter,
      '-frames:v', '1',
      '-q:v', '2',
      output,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      reject(new Error('ffmpeg cover resize timeout'));
    }, 60000);
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with ${code}: ${stderr.trim()}`));
    });
  });
}

async function buildOrReuseCachedCover(workId: number, candidate: CoverCandidate): Promise<string | null> {
  const rjcode = idNumberToCode(workId);
  const dir = coverCacheDir();
  const sourceHash = crypto.createHash('sha1').update(candidate.filePath).digest('hex').slice(0, 10);
  const output = path.join(
    dir,
    `${rjcode}_local_${Math.round(candidate.mtimeMs)}_${candidate.size}_${sourceHash}.jpg`,
  );
  if (fs.existsSync(output)) return output;

  const pending = buildPromises.get(output);
  if (pending != null) return pending;

  const task = (async () => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const temp = `${output}.${process.pid}.${Date.now()}.tmp.jpg`;
      try {
        await runFfmpeg(candidate.filePath, temp);
        if (!fs.existsSync(temp) || fs.statSync(temp).size <= 0) {
          throw new Error('ffmpeg produced empty cover');
        }
        fs.renameSync(temp, output);
      } catch (err) {
        try { fs.rmSync(temp, { force: true }); } catch { /* ignore */ }
        console.warn(`[localCover] 生成高清缓存封面失败 ${rjcode} (${path.basename(candidate.filePath)}):`, err);
        return null;
      }
      try {
        const prefix = `${rjcode}_local_`;
        for (const name of fs.readdirSync(dir)) {
          if (name.startsWith(prefix) && name !== path.basename(output)) {
            try { fs.rmSync(path.join(dir, name), { force: true }); } catch { /* ignore */ }
          }
        }
      } catch { /* ignore */ }
      return output;
    } finally {
      buildPromises.delete(output);
    }
  })();
  buildPromises.set(output, task);
  return task;
}

/**
 * 返回可直接 sendFile 的作品内部高清封面路径；找不到或处理失败时返回 null，
 * 由调用方回退到原有封面文件。
 */
export async function resolveLocalWorkCover(workId: number): Promise<string | null> {
  try {
    const candidates = await resolveCandidates(workId);
    const limit = Math.min(candidates.length, MAX_CANDIDATES_TO_TRY);
    for (let i = 0; i < limit; i++) {
      const cached = await buildOrReuseCachedCover(workId, candidates[i]);
      if (cached != null && fs.existsSync(cached)) return cached;
    }
    return null;
  } catch (err) {
    console.warn(`[localCover] 解析作品 ${workId} 封面失败:`, err);
    return null;
  }
}
