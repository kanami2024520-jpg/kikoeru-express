"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_WAVEFORM_BUCKET_SEC = void 0;
exports.probeSource = probeSource;
exports.mergeAudioWaveform = mergeAudioWaveform;
exports.getAudioWaveform = getAudioWaveform;
const child_process_1 = require("child_process");
const sourceUserAgent_1 = require("./backend/sourceUserAgent");
exports.DEFAULT_WAVEFORM_BUCKET_SEC = 0.05;
const DB_FLOOR = -100;
const MAX_CHANNELS = 8;
function probeSource(inputPath) {
    const userAgent = (0, sourceUserAgent_1.getSourceUserAgent)(inputPath);
    return new Promise((resolve, reject) => {
        const args = [
            '-v', 'error',
            ...(userAgent ? ['-user_agent', userAgent] : []),
            '-select_streams', 'a:0',
            '-show_entries', 'stream=sample_rate,channels',
            '-show_entries', 'format=duration',
            '-of', 'json',
            inputPath,
        ];
        const child = (0, child_process_1.spawn)('ffprobe', args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        let err = '';
        if (child.stdout)
            child.stdout.on('data', (chunk) => { out += chunk.toString(); });
        if (child.stderr)
            child.stderr.on('data', (chunk) => { err += chunk.toString(); });
        child.on('error', reject);
        child.on('close', (code) => {
            if (code !== 0) {
                reject(new Error('ffprobe exited with code ' + code + ': ' + err.trim()));
                return;
            }
            try {
                const parsed = JSON.parse(out);
                const stream = parsed.streams && parsed.streams[0];
                const sampleRate = parseInt(stream && stream.sample_rate, 10);
                const channels = parseInt(stream && stream.channels, 10);
                const durationSec = parseFloat(parsed.format && parsed.format.duration);
                if (!Number.isFinite(sampleRate) || sampleRate <= 0)
                    throw new Error('invalid sample_rate');
                if (!Number.isFinite(channels) || channels <= 0)
                    throw new Error('invalid channels');
                resolve({
                    sampleRate,
                    channels,
                    durationSec: Number.isFinite(durationSec) ? durationSec : 0,
                });
            }
            catch (e) {
                reject(new Error('ffprobe 解析失败: ' + e.message + ' raw=' + out.slice(0, 200)));
            }
        });
    });
}
function toDb(linear) {
    const db = 20 * Math.log10(Math.max(linear, 1e-12));
    return db < DB_FLOOR ? DB_FLOOR : db;
}
function mergeAudioWaveform(waveform, targetBucketSec) {
    const base = waveform.bucketDurationSec;
    if (!(targetBucketSec > base) || base <= 0)
        return waveform;
    const k = Math.max(1, Math.round(targetBucketSec / base));
    if (k <= 1)
        return waveform;
    const baseBuckets = waveform.buckets;
    const targetBuckets = Math.ceil(baseBuckets / k);
    const toLinear = (db) => Math.pow(10, db / 20);
    const mergeMax = (src) => {
        const out = [];
        for (let c = 0; c < waveform.channels; c++) {
            const arr = [];
            for (let t = 0; t < targetBuckets; t++) {
                const s = t * k;
                const e = Math.min(s + k, baseBuckets);
                let m = DB_FLOOR;
                for (let i = s; i < e; i++)
                    if (src[c][i] > m)
                        m = src[c][i];
                arr.push(m);
            }
            out.push(arr);
        }
        return out;
    };
    const mergeRms = (src) => {
        const out = [];
        for (let c = 0; c < waveform.channels; c++) {
            const arr = [];
            for (let t = 0; t < targetBuckets; t++) {
                const s = t * k;
                const e = Math.min(s + k, baseBuckets);
                let sum = 0;
                let n = 0;
                for (let i = s; i < e; i++) {
                    const lin = toLinear(src[c][i]);
                    sum += lin * lin;
                    n++;
                }
                arr.push(toDb(n > 0 ? Math.sqrt(sum / n) : 0));
            }
            out.push(arr);
        }
        return out;
    };
    return {
        durationSec: waveform.durationSec,
        sampleRate: waveform.sampleRate,
        channels: waveform.channels,
        buckets: targetBuckets,
        bucketDurationSec: k * base,
        bucketSizeSamples: k * waveform.bucketSizeSamples,
        peaks: mergeMax(waveform.peaks),
        rms: mergeRms(waveform.rms),
        posPeaks: mergeMax(waveform.posPeaks),
        negPeaks: mergeMax(waveform.negPeaks),
    };
}
async function getAudioWaveform(inputPath, options = {}) {
    const overrideRate = options.sampleRate && options.sampleRate > 0 ? Math.floor(options.sampleRate) : 0;
    const overrideChannels = options.channels && options.channels > 0 ? Math.floor(options.channels) : 0;
    let probed = null;
    if (!overrideRate || !overrideChannels) {
        probed = await probeSource(inputPath);
    }
    const sampleRate = overrideRate || probed.sampleRate;
    let channels = overrideChannels || probed.channels;
    if (channels < 1)
        channels = 1;
    if (channels > MAX_CHANNELS)
        channels = MAX_CHANNELS;
    const expectedFrames = (probed && probed.durationSec > 0) ? Math.round(probed.durationSec * sampleRate) : 0;
    let lastProgressAt = 0;
    const requestedBucketSec = options.bucketDurationSec && options.bucketDurationSec > 0
        ? options.bucketDurationSec
        : exports.DEFAULT_WAVEFORM_BUCKET_SEC;
    const bucketSizeSamples = Math.max(1, Math.round(sampleRate * requestedBucketSec));
    const bucketDurationSec = bucketSizeSamples / sampleRate;
    const frameBytes = channels * 2;
    const options2 = [];
    if (/^https?:\/\//i.test(inputPath)) {
        options2.push('-reconnect', '1', '-reconnect_on_network_error', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5');
    }
    const ua = (0, sourceUserAgent_1.getSourceUserAgent)(inputPath);
    if (ua)
        options2.push('-user_agent', ua);
    return new Promise((resolve, reject) => {
        const args = [
            '-hide_banner', '-nostdin', '-loglevel', 'error',
            ...options2,
            '-i', inputPath,
            '-vn', '-ac', String(channels), '-ar', String(sampleRate), '-f', 's16le', '-',
        ];
        const child = (0, child_process_1.spawn)('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
        const peaks = [];
        const rms = [];
        const posPeaks = [];
        const negPeaks = [];
        const curPeak = [];
        const curSumSq = [];
        const curPos = [];
        const curNeg = [];
        for (let c = 0; c < channels; c++) {
            peaks.push([]);
            rms.push([]);
            posPeaks.push([]);
            negPeaks.push([]);
            curPeak.push(0);
            curSumSq.push(0);
            curPos.push(0);
            curNeg.push(0);
        }
        let curFrames = 0;
        let totalFrames = 0;
        let pending = null;
        let stderr = '';
        let aborted = false;
        let settled = false;
        const flushBucket = () => {
            for (let c = 0; c < channels; c++) {
                peaks[c].push(toDb(curPeak[c]));
                rms[c].push(toDb(curFrames > 0 ? Math.sqrt(curSumSq[c] / curFrames) : 0));
                posPeaks[c].push(toDb(curPos[c]));
                negPeaks[c].push(toDb(curNeg[c]));
                curPeak[c] = 0;
                curSumSq[c] = 0;
                curPos[c] = 0;
                curNeg[c] = 0;
            }
            curFrames = 0;
        };
        const processBuffer = (buf) => {
            const usable = buf.length - (buf.length % frameBytes);
            let samples;
            if (buf.byteOffset % 2 === 0) {
                samples = new Int16Array(buf.buffer, buf.byteOffset, usable >> 1);
            }
            else {
                const copy = new ArrayBuffer(usable);
                new Uint8Array(copy).set(buf.subarray(0, usable));
                samples = new Int16Array(copy);
            }
            const frameCount = usable / frameBytes;
            let k = 0;
            for (let f = 0; f < frameCount; f++) {
                for (let c = 0; c < channels; c++) {
                    const s = samples[k++] / 32768;
                    const a = s < 0 ? -s : s;
                    if (a > curPeak[c])
                        curPeak[c] = a;
                    curSumSq[c] += s * s;
                    if (s > curPos[c])
                        curPos[c] = s;
                    const ns = -s;
                    if (ns > curNeg[c])
                        curNeg[c] = ns;
                }
                curFrames++;
                totalFrames++;
                if (curFrames >= bucketSizeSamples)
                    flushBucket();
            }
            if (options.onProgress && expectedFrames > 0) {
                const now = Date.now();
                if (now - lastProgressAt >= 250) {
                    lastProgressAt = now;
                    options.onProgress(Math.min(99, Math.floor(totalFrames / expectedFrames * 100)));
                }
            }
            pending = usable === buf.length ? null : Buffer.from(buf.subarray(usable));
        };
        if (child.stdout) {
            child.stdout.on('data', (chunk) => {
                if (aborted)
                    return;
                if (pending)
                    processBuffer(Buffer.concat([pending, chunk]));
                else
                    processBuffer(chunk);
            });
        }
        if (child.stderr) {
            child.stderr.on('data', (chunk) => {
                stderr += chunk.toString();
                if (stderr.length > 8192)
                    stderr = stderr.slice(-8192);
            });
        }
        const onAbort = () => { aborted = true; child.kill('SIGKILL'); };
        if (options.signal) {
            if (options.signal.aborted)
                onAbort();
            else
                options.signal.addEventListener('abort', onAbort, { once: true });
        }
        child.on('error', (err) => { if (!settled) {
            settled = true;
            reject(err);
        } });
        child.on('close', (code) => {
            if (settled)
                return;
            settled = true;
            if (aborted) {
                reject(new Error('getAudioWaveform aborted'));
                return;
            }
            if (code !== 0) {
                reject(new Error('ffmpeg exited with code ' + code + ': ' + stderr.trim()));
                return;
            }
            if (curFrames > 0)
                flushBucket();
            if (totalFrames === 0) {
                reject(new Error('ffmpeg 没有解码出任何音频样本'));
                return;
            }
            resolve({
                durationSec: totalFrames / sampleRate,
                sampleRate,
                channels,
                buckets: peaks[0].length,
                bucketDurationSec,
                bucketSizeSamples,
                peaks,
                rms,
                posPeaks,
                negPeaks,
            });
        });
    });
}
