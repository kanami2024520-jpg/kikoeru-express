"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WAVEFORM_HEADER_BYTES = exports.WAVEFORM_VERSION = exports.WAVEFORM_MAGIC_STR = void 0;
exports.encodeAudioWaveform = encodeAudioWaveform;
exports.decodeAudioWaveform = decodeAudioWaveform;
exports.isEncodedAudioWaveform = isEncodedAudioWaveform;
exports.WAVEFORM_MAGIC_STR = 'KWAV';
exports.WAVEFORM_VERSION = 4;
exports.WAVEFORM_HEADER_BYTES = 40;
const FLAG_PEAKS = 0x01;
const FLAG_RMS = 0x02;
const FLAG_POSNEG = 0x04;
const QUANT_BITS = 8;
const DEFAULT_DB_FLOOR = -100;
const DEFAULT_DB_CEIL = 0;
function encodeAudioWaveform(waveform, options = {}) {
    const dbFloor = options.dbFloor === undefined ? DEFAULT_DB_FLOOR : options.dbFloor;
    const dbCeil = options.dbCeil === undefined ? DEFAULT_DB_CEIL : options.dbCeil;
    const span = dbCeil - dbFloor || 1;
    const buckets = waveform.buckets;
    const channels = waveform.channels;
    const includePosNeg = options.includePosNeg !== false
        && Array.isArray(waveform.posPeaks) && waveform.posPeaks.length === channels;
    const flags = FLAG_PEAKS | FLAG_RMS | (includePosNeg ? FLAG_POSNEG : 0);
    const blocks = includePosNeg ? 4 : 2;
    const header = Buffer.alloc(exports.WAVEFORM_HEADER_BYTES);
    header.write(exports.WAVEFORM_MAGIC_STR, 0, 'ascii');
    header.writeUInt8(exports.WAVEFORM_VERSION, 4);
    header.writeUInt8(flags, 5);
    header.writeUInt8(QUANT_BITS, 6);
    header.writeUInt8(channels, 7);
    header.writeDoubleLE(waveform.durationSec, 8);
    header.writeUInt32LE(waveform.sampleRate >>> 0, 16);
    header.writeUInt32LE(waveform.bucketSizeSamples >>> 0, 20);
    header.writeUInt32LE(buckets >>> 0, 24);
    header.writeFloatLE(dbFloor, 28);
    header.writeFloatLE(dbCeil, 32);
    header.writeUInt32LE(0, 36);
    const data = Buffer.alloc(channels * buckets * blocks);
    const quant = (db) => {
        let n = Math.round(((db - dbFloor) / span) * 255);
        if (n < 0)
            n = 0;
        else if (n > 255)
            n = 255;
        return n;
    };
    let off = 0;
    for (let c = 0; c < channels; c++)
        for (let i = 0; i < buckets; i++)
            data[off++] = quant(waveform.peaks[c][i]);
    for (let c = 0; c < channels; c++)
        for (let i = 0; i < buckets; i++)
            data[off++] = quant(waveform.rms[c][i]);
    if (includePosNeg) {
        for (let c = 0; c < channels; c++)
            for (let i = 0; i < buckets; i++)
                data[off++] = quant(waveform.posPeaks[c][i]);
        for (let c = 0; c < channels; c++)
            for (let i = 0; i < buckets; i++)
                data[off++] = quant(waveform.negPeaks[c][i]);
    }
    return Buffer.concat([header, data]);
}
function decodeAudioWaveform(buffer) {
    if (buffer.length < exports.WAVEFORM_HEADER_BYTES)
        throw new Error('waveform buffer too small');
    if (buffer.toString('ascii', 0, 4) !== exports.WAVEFORM_MAGIC_STR)
        throw new Error('bad waveform magic');
    const version = buffer.readUInt8(4);
    if (version !== exports.WAVEFORM_VERSION)
        throw new Error('unsupported waveform version: ' + version);
    const flags = buffer.readUInt8(5);
    const channels = buffer.readUInt8(7) || 1;
    const durationSec = buffer.readDoubleLE(8);
    const sampleRate = buffer.readUInt32LE(16);
    const bucketSizeSamples = buffer.readUInt32LE(20);
    const buckets = buffer.readUInt32LE(24);
    const dbFloor = buffer.readFloatLE(28);
    const dbCeil = buffer.readFloatLE(32);
    const bucketDurationSec = sampleRate > 0 ? bucketSizeSamples / sampleRate : 0;
    const span = dbCeil - dbFloor;
    const dequant = (q) => dbFloor + (q / 255) * span;
    let offset = exports.WAVEFORM_HEADER_BYTES;
    const readBlocks = () => {
        const out = [];
        for (let c = 0; c < channels; c++) {
            const arr = [];
            for (let i = 0; i < buckets; i++)
                arr.push(dequant(buffer[offset + i]));
            offset += buckets;
            out.push(arr);
        }
        return out;
    };
    const peaks = (flags & FLAG_PEAKS) ? readBlocks() : [];
    const rms = (flags & FLAG_RMS) ? readBlocks() : [];
    const posPeaks = (flags & FLAG_POSNEG) ? readBlocks() : [];
    const negPeaks = (flags & FLAG_POSNEG) ? readBlocks() : [];
    return {
        durationSec, sampleRate, channels, buckets, bucketDurationSec, bucketSizeSamples,
        peaks, rms, posPeaks, negPeaks,
    };
}
function isEncodedAudioWaveform(buffer) {
    return buffer.length >= exports.WAVEFORM_HEADER_BYTES && buffer.toString('ascii', 0, 4) === exports.WAVEFORM_MAGIC_STR;
}
