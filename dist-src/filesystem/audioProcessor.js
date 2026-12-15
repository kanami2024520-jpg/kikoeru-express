"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sourceInputOptions = sourceInputOptions;
exports.genTranscodeTaskIdentifier = genTranscodeTaskIdentifier;
exports.timemarkToSeconds = timemarkToSeconds;
exports.convertAudioToM4a = convertAudioToM4a;
exports.calculateLUFS = calculateLUFS;
exports.parseEbur128Summary = parseEbur128Summary;
exports.calculateLUFSReadOnly = calculateLUFSReadOnly;
exports.uniformSample = uniformSample;
exports.getAudioPeaks = getAudioPeaks;
const fluent_ffmpeg_1 = __importDefault(require("fluent-ffmpeg"));
const sourceUserAgent_1 = require("./backend/sourceUserAgent");
const utils_1 = require("./utils");
const lodash_1 = require("lodash");
function sourceInputOptions(source) {
    const options = [];
    if (/^https?:\/\//i.test(source)) {
        options.push('-reconnect', '1', '-reconnect_on_network_error', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5');
    }
    const userAgent = (0, sourceUserAgent_1.getSourceUserAgent)(source);
    if (userAgent)
        options.push('-user_agent', userAgent);
    return options;
}
function ffmpegRead(source) {
    const command = (0, fluent_ffmpeg_1.default)(source);
    const options = sourceInputOptions(source);
    if (options.length > 0)
        command.inputOptions(options);
    return command;
}
function genTranscodeTaskIdentifier(workId, hashIndex, targetBitRate) {
    return `${workId}_${hashIndex}_${targetBitRate}`;
}
function timemarkToSeconds(timemark) {
    const parts = String(timemark).split(':');
    if (parts.length !== 3)
        return NaN;
    const [h, m, s] = parts.map(Number);
    if ([h, m, s].some((v) => isNaN(v)))
        return NaN;
    return h * 3600 + m * 60 + s;
}
async function convertAudioToM4a(inputFile, outputFile, bitRate = 128, onProgress = lodash_1.noop) {
    const sourceDurationSec = await (0, utils_1.getAudioFileDuration)(inputFile);
    console.log(` transcode source duration = ${sourceDurationSec}s`);
    return new Promise((resolve, reject) => {
        console.log(`transcode(bitRate:${bitRate}kb/s) start`);
        console.log(` input: `, inputFile);
        console.log(` temp output: `, outputFile);
        const inputOptions = sourceInputOptions(inputFile);
        if (inputOptions.length > 0) {
            console.log(` input options: `, inputOptions.join(' '));
        }
        const command = (0, fluent_ffmpeg_1.default)(inputFile);
        if (inputOptions.length > 0) {
            command.inputOptions(inputOptions);
        }
        command
            .audioCodec("aac")
            .format('ipod')
            .audioBitrate(bitRate)
            .noVideo()
            .output(outputFile)
            .outputOptions([
            "-movflags frag_keyframe+empty_moov",
        ])
            .on('end', () => {
            console.log('transcode finished');
            resolve();
        })
            .on('progress', (progress) => {
            console.log(` transcoding progress: ${JSON.stringify(progress)}`);
            if (onProgress) {
                const seconds = timemarkToSeconds(progress.timemark);
                const percent = (sourceDurationSec > 0 && Number.isFinite(seconds) && seconds >= 0)
                    ? Math.min(100, (seconds / sourceDurationSec) * 100)
                    : undefined;
                onProgress({ ...progress, percent });
            }
        })
            .on('error', (err) => {
            console.error(`转换失败: ${err.message}`);
            reject(err);
        })
            .run();
    });
}
async function calculateLUFS(inputPath) {
    return new Promise((resolve, reject) => {
        const command = ffmpegRead(inputPath)
            .audioFilters('loudnorm=print_format=json')
            .format("null")
            .output('-');
        let stderr = '';
        command.on('stderr', (line) => {
            console.log(line);
            stderr += line;
        });
        command.on('end', () => {
            try {
                const jsonStart = stderr.indexOf('{');
                const jsonEnd = stderr.lastIndexOf('}') + 1;
                const jsonString = stderr.slice(jsonStart, jsonEnd);
                const result = JSON.parse(jsonString);
                resolve(result);
            }
            catch (e) {
                reject(new Error(`解析失败: ${e.message}\n原始输出: ${stderr}`));
            }
        });
        command.on('error', reject);
        command.run();
    });
}
function parseEbur128Summary(stderr) {
    const numFmt = (raw) => {
        if (raw === undefined)
            return '';
        const v = parseFloat(raw);
        return Number.isFinite(v) ? v.toFixed(2) : '';
    };
    const grab = (re) => {
        const m = stderr.match(re);
        return m ? m[1] : undefined;
    };
    let section = '';
    let samplePeak;
    let truePeak;
    for (const line of stderr.split('\n')) {
        const t = line.trim();
        if (t === 'Sample peak:') {
            section = 'sample';
            continue;
        }
        if (t === 'True peak:') {
            section = 'true';
            continue;
        }
        const pm = /^Peak:\s+(-?\d+(?:\.\d+)?|-inf|inf|nan)\s+dBFS/.exec(t);
        if (pm) {
            if (section === 'sample')
                samplePeak = pm[1];
            else if (section === 'true')
                truePeak = pm[1];
        }
    }
    const I = grab(/(?:^|\n)\s*I:\s+(-?\d+(?:\.\d+)?)\s+LUFS/);
    if (I === undefined) {
        throw new Error('ebur128 输出里找不到 Integrated loudness (I:)');
    }
    const threshold = grab(/(?:^|\n)\s*Threshold:\s+(-?\d+(?:\.\d+)?)\s+LUFS/);
    const lra = grab(/(?:^|\n)\s*LRA:\s+(-?\d+(?:\.\d+)?)\s+LU/);
    return {
        input_i: numFmt(I),
        input_tp: numFmt(truePeak ?? samplePeak),
        input_lra: numFmt(lra),
        input_thresh: numFmt(threshold),
        output_i: '', output_tp: '', output_lra: '', output_thresh: '',
        normalization_type: '', target_offset: '',
    };
}
function runEbur128(inputPath, peakMode, durationSec, onProgress) {
    return new Promise((resolve, reject) => {
        const command = ffmpegRead(inputPath)
            .audioFilters('ebur128=peak=' + peakMode)
            .format("null")
            .output('-');
        let lastReportAt = 0;
        if (onProgress) {
            command.on('progress', (progress) => {
                const dur = durationSec;
                if (!(typeof dur === 'number' && dur > 0))
                    return;
                const seconds = timemarkToSeconds(progress.timemark);
                if (!Number.isFinite(seconds) || seconds < 0)
                    return;
                const now = Date.now();
                if (now - lastReportAt < 250)
                    return;
                lastReportAt = now;
                onProgress(Math.min(99, Math.floor((seconds / dur) * 100)));
            });
        }
        const STDERR_KEEP_BYTES = 512 * 1024;
        let stderr = '';
        command.on('stderr', (line) => {
            stderr += line + '\n';
            if (stderr.length > STDERR_KEEP_BYTES * 2)
                stderr = stderr.slice(-STDERR_KEEP_BYTES);
        });
        command.on('end', () => {
            try {
                const result = parseEbur128Summary(stderr);
                resolve(result);
            }
            catch (e) {
                reject(new Error(`解析失败: ${e.message}\n原始输出: ${stderr}`));
            }
        });
        command.on('error', reject);
        command.run();
    });
}
const EBUR128_TRUE_PEAK_UNSUPPORTED = /reinitializing filters|inject frame into filter network|Failed to configure output pad/i;
async function calculateLUFSReadOnly(inputPath, options = {}) {
    const { onProgress } = options;
    let durationSec = options.durationSec;
    if (onProgress && !(typeof durationSec === 'number' && durationSec > 0)) {
        const probed = await (0, utils_1.getAudioFileDuration)(inputPath);
        durationSec = Number.isFinite(probed) && probed > 0 ? probed : undefined;
    }
    try {
        return await runEbur128(inputPath, 'sample+true', durationSec, onProgress);
    }
    catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!EBUR128_TRUE_PEAK_UNSUPPORTED.test(msg))
            throw e;
        console.warn('ebur128 true peak 不可用，回退 peak=sample：' + msg.split('\n')[0]);
        return await runEbur128(inputPath, 'sample', durationSec, onProgress);
    }
}
function uniformSample(arr, m) {
    if (m >= arr.length)
        return [...arr];
    const step = (arr.length - 1) / (m - 1);
    return Array.from({ length: m }, (_, i) => {
        const index = Math.round(i * step);
        return arr[index];
    });
}
async function getAudioPeaks(inputPath, frameInterval = 20) {
    return new Promise((resolve, reject) => {
        const ptsTimeRegex = /frame:\d+\s*pts:\d+\s*pts_time:([\d.]+)/;
        const peakLeveRegex = /lavfi.astats.Overall.Peak_level=([-\d.inf]+)/;
        const command = ffmpegRead(inputPath)
            .complexFilter([
            {
                filter: 'astats',
                options: { metadata: 1, reset: 1 },
                outputs: 'astats'
            },
            {
                filter: 'aselect',
                options: { expr: `not(mod(n,${frameInterval}))` },
                inputs: 'astats',
                outputs: 'aselect'
            },
            {
                filter: 'ametadata',
                options: { mode: 'print', key: 'lavfi.astats.Overall.Peak_level' },
                inputs: 'aselect'
            }
        ])
            .outputOptions('-f', 'null')
            .output('-');
        const datas = [];
        command.on('stderr', (line) => {
            if (!line.includes("Parsed_ametadata")) {
                return;
            }
            let match;
            if ((match = ptsTimeRegex.exec(line)) !== null) {
                datas.push({
                    ptsTime: parseFloat(match[1]),
                    peakLevel: null,
                });
            }
            if ((match = peakLeveRegex.exec(line)) !== null && datas.length > 0) {
                const last = datas[datas.length - 1];
                const level = parseFloat(match[1]);
                if (isFinite(level)) {
                    last.peakLevel = level;
                }
                else {
                    datas.pop();
                }
            }
        });
        command.on('end', () => {
            if (datas.length <= 0) {
                reject(new Error('解析电平水平失败'));
                return;
            }
            let retDatas = datas.filter(e => (isFinite(e.ptsTime) && isFinite(e.peakLevel)));
            const maxSamples = 200;
            if (retDatas.length > maxSamples) {
                retDatas = uniformSample(retDatas, maxSamples);
            }
            resolve(retDatas);
        });
        command.on('error', reject);
        command.run();
    });
}
