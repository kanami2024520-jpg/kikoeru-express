"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const events_1 = require("events");
const axios_1 = __importDefault(require("axios"));
const http_1 = __importDefault(require("http"));
const https_1 = __importDefault(require("https"));
class ResilientDownloader extends events_1.EventEmitter {
    constructor(options = {}) {
        super();
        this.tempDir = options.tempDir || './downloads/temp';
        this.maxRetries = options.maxRetries || 10;
        this.retryDelay = options.retryDelay || 60000;
        this.timeout = options.timeout || 300000;
        this.taskInfo = options.taskInfo;
        if (!this.taskInfo) {
            throw new Error("missiong taskInfo ...");
        }
        if (!fs_1.default.existsSync(this.tempDir)) {
            fs_1.default.mkdirSync(this.tempDir, { recursive: true });
        }
    }
    async download(url, outputPath, tempFileName = null) {
        const tempFile = tempFileName || this._generateTempName(url);
        const tempFilePath = path_1.default.join(this.tempDir, tempFile);
        console.log(`开始下载: ${url}`);
        console.log(`临时文件: ${tempFilePath}`);
        console.log(`输出文件: ${outputPath}`);
        let attempt = 0;
        let lastError = null;
        while (attempt <= this.maxRetries && !this.taskInfo.stop) {
            try {
                attempt++;
                if (attempt > 1) {
                    console.log(`第 ${attempt} 次重试下载...`);
                    this.emit('retry', { attempt, url, tempFilePath });
                }
                await this._downloadWithResume(url, tempFilePath);
                fs_1.default.renameSync(tempFilePath, outputPath);
                console.log(`下载完成: ${outputPath}`);
                this.emit('complete', { url, outputPath, tempFilePath });
                return;
            }
            catch (error) {
                lastError = error;
                console.error(`下载尝试 ${attempt} 失败:`, error.message);
                if (attempt <= this.maxRetries
                    && !this.taskInfo.stop) {
                    console.log(`等待 ${this.retryDelay / 1000} 秒后重试...`);
                    this.emit('error', { error, attempt, url, tempFilePath });
                    await this._wait(this.retryDelay);
                }
            }
        }
        const finalError = new Error(`下载失败，经过 ${this.maxRetries} 次重试后仍无法完成: ${lastError.message}`);
        this.emit('failed', { error: finalError, url, tempFilePath });
        throw finalError;
    }
    async _downloadWithResume(url, tempFilePath) {
        const existingSize = this._getExistingSize(tempFilePath);
        let startByte = existingSize;
        console.log(`当前已下载: ${this._formatBytes(existingSize)}`);
        let supportsRange = true;
        try {
            const headResponse = await axios_1.default.head(url, { timeout: this.timeout });
            supportsRange = headResponse.headers['accept-ranges'] === 'bytes';
        }
        catch (error) {
            console.log('HEAD请求失败，假设服务器支持范围请求: ', error);
        }
        if (!supportsRange && existingSize > 0) {
            console.log('服务器不支持断点续传，重新开始下载');
            fs_1.default.unlinkSync(tempFilePath);
            startByte = 0;
        }
        const writer = fs_1.default.createWriteStream(tempFilePath, {
            flags: startByte > 0 ? 'a' : 'w',
        });
        let downloadedBytes = startByte;
        let totalSize;
        try {
            const headers = {};
            if (supportsRange && startByte > 0) {
                headers['Range'] = `bytes=${startByte}-`;
            }
            const cancelTokenSource = axios_1.default.CancelToken.source();
            const response = await (0, axios_1.default)({
                method: 'GET',
                url: url,
                responseType: 'stream',
                headers: headers,
                timeout: this.timeout,
                httpAgent: new http_1.default.Agent({ keepAlive: true }),
                httpsAgent: new https_1.default.Agent({ keepAlive: true }),
                cancelToken: cancelTokenSource.token,
            });
            const contentRange = response.headers['content-range'];
            if (contentRange) {
                totalSize = parseInt(contentRange.split('/')[1]);
            }
            else {
                totalSize = parseInt(response.headers['content-length']) || -1;
            }
            console.log(`文件总大小: ${totalSize ? this._formatBytes(totalSize) : '未知'}`);
            this.emit('progress', { downloaded: downloadedBytes, total: totalSize });
            return new Promise((resolve, reject) => {
                let lastProgressUpdate = Date.now();
                response.data.on('data', (chunk) => {
                    downloadedBytes += chunk.length;
                    if (this.taskInfo.stop) {
                        cancelTokenSource.cancel('canceled by task stop event');
                        return;
                    }
                    const now = Date.now();
                    if (now - lastProgressUpdate > 250) {
                        const progress = totalSize ? (downloadedBytes / totalSize * 100).toFixed(1) : '未知';
                        console.log(`下载进度: ${this._formatBytes(downloadedBytes)} / ${totalSize ? this._formatBytes(totalSize) : '未知'} (${progress}%)`);
                        this.emit('progress', {
                            downloaded: downloadedBytes,
                            total: totalSize,
                            percentage: totalSize ? (downloadedBytes / totalSize * 100) : null
                        });
                        lastProgressUpdate = now;
                    }
                });
                response.data.on('end', () => {
                    writer.end();
                    console.log('数据流结束');
                });
                writer.on('finish', () => {
                    console.log('文件写入完成');
                    resolve();
                });
                writer.on('error', (err) => {
                    console.error('文件写入错误:', err);
                    reject(new Error(`文件写入失败: ${err.message}`));
                });
                response.data.on('error', (err) => {
                    console.error('数据流错误:', err);
                    reject(new Error(`下载流错误: ${err.message}`));
                });
                response.data.pipe(writer);
            });
        }
        catch (error) {
            writer.destroy();
            throw error;
        }
    }
    _getExistingSize(filePath) {
        try {
            if (fs_1.default.existsSync(filePath)) {
                const stats = fs_1.default.statSync(filePath);
                return stats.size;
            }
        }
        catch (error) {
            console.warn('获取文件大小失败:', error.message);
        }
        return 0;
    }
    _generateTempName(url) {
        const timestamp = Date.now();
        const urlHash = Buffer.from(url).toString('base64').replace(/[^a-zA-Z0-9]/g, '').substring(0, 10);
        return `download_${urlHash}_${timestamp}.tmp`;
    }
    _wait(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
    _formatBytes(bytes) {
        if (bytes === 0)
            return '0 Bytes';
        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    }
    cleanup() {
        try {
            const files = fs_1.default.readdirSync(this.tempDir);
            const now = Date.now();
            const oneDay = 24 * 60 * 60 * 1000;
            files.forEach(file => {
                if (file.endsWith('.tmp')) {
                    const filePath = path_1.default.join(this.tempDir, file);
                    const stats = fs_1.default.statSync(filePath);
                    if (now - stats.mtime.getTime() > oneDay) {
                        fs_1.default.unlinkSync(filePath);
                        console.log(`清理临时文件: ${file}`);
                    }
                }
            });
        }
        catch (error) {
            console.warn('清理临时文件失败:', error.message);
        }
    }
}
exports.default = ResilientDownloader;
