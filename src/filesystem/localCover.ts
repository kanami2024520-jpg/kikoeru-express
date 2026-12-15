/**
 * 作品内部高清封面图解析与缓存。
 *
 * 优先从作品目录中查找文件名带封面关键字的原图（PNG > JPG/JPEG > WebP/BMP），
 * 找不到时由调用方回退到后端原有的 DLsite 封面。旧版下载封面只有 560x420，
 * 而作品目录内原图通常清晰得多。
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { spawn } from 'child_process';
import { config } from '../config';
import { knex } from '../database/db';
import { idNumberToCode } from './idConverter';

const MAX_SCAN_DEPTH = 4;
const MAX_SCAN_FILES = 5000;
const RESOLVE_TTL_MS = 60_000;
const MAX_COVER_DIMENSION = 2048;

const COVER_KEYWORDS = [
  '封面', 'cover', '表紙', 'パッケージ', 'ジャケット', '主封面', 'メインカバー',
];
const HIGHRES_KEYWORDS = [
  '高画质', '高画質', '高分辨率', '高解像度', '原寸', '无损', '無損', '高清晰',
  'highres', 'high_res', 'hires',
];
const EXCLUDE_KEYWORDS = [
  '差分', 'sample', 'サンプル', '壁纸', '壁紙', '图标', 'アイコン', 'sns',
  '曲目', 'tracklist', '列表', '角色', 'キャラ', '立ち絵', '立绘',
];

const IMAGE_EXTENSIONS: Record<string, number> = {
  '.png': 3,
  '.jpg': 2,
  '.jpeg': 2,
  '.webp': 1,
  '.bmp': 0,
};

interface CoverCandidate {
  filePath: string;
  mtimeMs: number;
  size: number;
  depth: number;
  keywordScore: number;
  extensionRank: number;
}

interface ResolveCacheEntry {
  expiresAt: number;
  candidate: CoverCandidate | null;
  sourceMtimeMs?: number;
  sourceSize?: number;
}

const resolveCache = new Map<number, ResolveCacheEntry>();
const buildPromises = new Map<string, Promise<string | null>>();

function lower(value: string): string {
  return value.toLowerCase();
}

function scoreCandidate(filePath: string, depth: number, size: number, mtimeMs: number): CoverCandidate | null {
  const base = lower(path.basename(filePath));
  const ext = path.extname(base);
  const extensionRank = IMAGE_EXTENSIONS[ext];
  if (extensionRank === undefined) return null;

  const hasCoverKeyword = COVER_KEYWORDS.some((k) => base.includes(lower(k)));
  if (!hasCoverKeyword) return null;
  if (EXCLUDE_KEYWORDS.some((k) => base.includes(lower(k)))) return null;

  let keywordScore = 100;
  if (HIGHRES_KEYWORDS.some((k) => base.includes(lower(k)))) keywordScore += 20;
  if (base.includes(lower('主封面')) || base.includes(lower('main'))) keywordScore += 5;
  // 文件名越接近纯粹的“封面/封面插图”优先级略高。
  if (base.startsWith(lower('封面')) || base.startsWith(lower('cover'))) keywordScore += 5;

  return { filePath, mtimeMs, size, depth, keywordScore, extensionRank };
}

function compareCandidates(a: CoverCandidate, b: CoverCandidate): number {
  if (a.extensionRank !== b.extensionRank) return b.extensionRank - a.extensionRank;
  if (a.keywordScore !== b.keywordScore) return b.keywordScore - a.keywordScore;
  if (a.depth !== b.depth) return a.depth - b.depth;
  if (a.size !== b.size) return b.size - a.size;
  return a.filePath.localeCompare(b.filePath);
}

function scanWorkFolder(workDir: string): CoverCandidate | null {
  let scanned = 0;
  let best: CoverCandidate | null = null;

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
      if (entry.name.startsWith('.')) continue;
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
      if (!stat.isFile() || stat.size <= 0) continue;
      const candidate = scoreCandidate(fullPath, depth, stat.size, stat.mtimeMs);
      if (candidate != null && (best == null || compareCandidates(candidate, best) < 0)) {
        best = candidate;
      }
    }
  };

  walk(workDir, 0);
  return best;
}

async function resolveCandidate(workId: number): Promise<CoverCandidate | null> {
  const cached = resolveCache.get(workId);
  const now = Date.now();
  if (cached != null && cached.expiresAt > now) {
    if (cached.candidate == null) return null;
    try {
      const stat = fs.statSync(cached.candidate.filePath);
      if (stat.isFile() && stat.mtimeMs === cached.sourceMtimeMs && stat.size === cached.sourceSize) {
        return cached.candidate;
      }
    } catch {
      // 文件被移动/删除，重新扫描。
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
    resolveCache.set(workId, { expiresAt: now + RESOLVE_TTL_MS, candidate: null });
    return null;
  }
  const rootFolder = config.rootFolders.find((rf) => rf.name === work.root_folder);
  const rootFolderPath = rootFolder != null && 'path' in rootFolder
    ? (rootFolder as { path?: string }).path
    : undefined;
  if (!rootFolderPath) {
    resolveCache.set(workId, { expiresAt: now + RESOLVE_TTL_MS, candidate: null });
    return null;
  }
  const rootPath = path.resolve(rootFolderPath);
  const workDir = path.resolve(rootPath, work.dir);
  if (workDir !== rootPath && !workDir.startsWith(rootPath + path.sep)) {
    resolveCache.set(workId, { expiresAt: now + RESOLVE_TTL_MS, candidate: null });
    return null;
  }
  let isDir = false;
  try {
    isDir = fs.statSync(workDir).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    resolveCache.set(workId, { expiresAt: now + RESOLVE_TTL_MS, candidate: null });
    return null;
  }

  const candidate = scanWorkFolder(workDir);
  resolveCache.set(workId, {
    expiresAt: now + RESOLVE_TTL_MS,
    candidate,
    sourceMtimeMs: candidate?.mtimeMs,
    sourceSize: candidate?.size,
  });
  return candidate;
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
        console.warn(`[localCover] 生成高清缓存封面失败 ${rjcode}:`, err);
        return null;
      }
      // 清理同一作品旧版本缓存。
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
    const candidate = await resolveCandidate(workId);
    if (candidate == null) return null;
    const cached = await buildOrReuseCachedCover(workId, candidate);
    if (cached != null) return cached;
    // ffmpeg 不可用时尽量回退到原始内部图片（可能较大但清晰）。
    if (fs.existsSync(candidate.filePath)) return candidate.filePath;
    return null;
  } catch (err) {
    console.warn(`[localCover] 解析作品 ${workId} 封面失败:`, err);
    return null;
  }
}
