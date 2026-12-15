"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const express_validator_1 = require("express-validator");
const router = express_1.default.Router();
const validate_1 = require("./utils/validate");
const axios_1 = __importDefault(require("axios"));
const config_1 = require("../config");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = require("crypto");
const utils_1 = require("../filesystem/utils");
const idConverter_1 = require("../filesystem/idConverter");
const downloader_1 = __importDefault(require("./utils/downloader"));
const url_1 = require("./utils/url");
const onGoingTask = new Map();
const mapCodeToTask = new Map();
async function traverseTree(treeArr, root, operator) {
    for (const node of treeArr) {
        const pathToNode = path_1.default.join(root, node.title);
        await operator(node, pathToNode);
        if (node.type === "folder" && node.children) {
            await traverseTree(node.children, pathToNode, operator);
        }
    }
}
async function getWorkMeta(config, dlCode) {
    try {
        const query = config.metaApi.replace("{code_for_the_work}", dlCode);
        const workMetaUrl = `${config.host}${query}`;
        console.log("meta url: ", workMetaUrl);
        const response = await axios_1.default.get(workMetaUrl, {
            responseType: "json",
        });
        return response.data;
    }
    catch (e) {
        console.error("first try get meta failed, try use id instead: ", e);
    }
    if (config.metaApi.includes("workInfo")) {
        const query = config.metaApi
            .replace("workInfo", "work")
            .replace("{code_for_the_work}", String((0, idConverter_1.codeToIdNumber)(dlCode)));
        const workMetaUrl = `${config.host}${query}`;
        console.log("another meta url: ", workMetaUrl);
        const response = await axios_1.default.get(workMetaUrl, {
            responseType: "json",
        });
        return response.data;
    }
}
async function getWorkTracks(config, id) {
    const query = config.trackApi.replace("{code_for_the_work}", id);
    const workTracksUrl = `${config.host}${query}`;
    console.log("tracks url: ", workTracksUrl);
    const response = await axios_1.default.get(workTracksUrl, {
        responseType: "json",
    });
    return response.data;
}
async function downloadFileWithThrottle(url, outputPath, tempDir, taskInfo, onProgress) {
    const downloader = new downloader_1.default({
        tempDir: tempDir,
        maxRetries: 6,
        retryDelay: 60000,
        taskInfo,
    });
    downloader.on('progress', (data) => {
        onProgress(data);
        if (data.percentage) {
            console.log(`进度: ${data.percentage.toFixed(1)}%`);
        }
    });
    downloader.on('retry', (data) => {
        console.log(`第 ${data.attempt} 次重试...`);
    });
    downloader.on('complete', (data) => {
        console.log(`下载完成: ${data.outputPath}`);
    });
    downloader.on('error', (data) => {
        console.error(`下载错误: ${data.error.message}`);
    });
    try {
        await downloader.download(url, outputPath);
    }
    catch (error) {
        console.error('最终下载失败:', error.message);
    }
    downloader.cleanup();
}
function countAllNode(tracks) {
    let count = 0;
    for (const track of tracks) {
        if (track.type === "folder" && track.children) {
            count += countAllNode(track.children);
        }
        count++;
    }
    return count;
}
async function realDownloadTask(taskInfo) {
    console.log("real file operations, start");
    const { writeFolderPath, treeTracks } = taskInfo;
    const tempWriteDir = path_1.default.join(writeFolderPath, "temp_downloading_kikoeru");
    try {
        fs_1.default.mkdirSync(writeFolderPath, { recursive: true });
        fs_1.default.mkdirSync(tempWriteDir, { recursive: true });
        const totalNodeCount = countAllNode(treeTracks);
        let processedNodeCount = 0;
        await traverseTree(treeTracks, "", async (node, relativePath) => {
            if (taskInfo.stop) {
                throw new Error("traverseTree quit by stop event");
            }
            console.log(`type[${node.type}]: ${relativePath}`);
            processedNodeCount++;
            const fileCountProgress = `${node.title} [${processedNodeCount}/${totalNodeCount}files]`;
            const writeToPath = (0, url_1.sanitizeFileNameForWindows)(path_1.default.join(writeFolderPath, relativePath));
            if (fs_1.default.existsSync(writeToPath)) {
                const msg = `already exists, skip file: ${writeToPath}`;
                taskInfo.status = msg;
                console.log(msg);
                return;
            }
            if (node.type === "folder") {
                fs_1.default.mkdirSync(writeToPath, { recursive: true });
            }
            else {
                let downloadUrl = node.mediaDownloadUrl || '';
                if (!downloadUrl.startsWith("http")) {
                    downloadUrl = `${taskInfo.host}${downloadUrl}`;
                }
                console.log("    downloadUrl: ", downloadUrl);
                await downloadFileWithThrottle(downloadUrl, writeToPath, tempWriteDir, taskInfo, (progress) => {
                    taskInfo.status = `${fileCountProgress} [${(0, utils_1.formatBytes)(progress.downloaded || 0, 1)}/${(0, utils_1.formatBytes)(progress.total || 0, 1)}]`;
                });
                taskInfo.status = `${fileCountProgress} finished one file`;
            }
        });
    }
    catch (e) {
        console.error("sync task throw: ", e);
        taskInfo.status = "sync task throw: " + e.message;
        taskInfo.error = true;
    }
    finally {
        try {
            fs_1.default.rmSync(tempWriteDir, { recursive: true, force: true });
        }
        catch (e) {
            console.error("delete temp write dir failed: ", e);
        }
    }
    taskInfo.finished = true;
    if (taskInfo.stop || taskInfo.error) {
        return;
    }
    console.log("simulate file operations, end");
    taskInfo.status = "finished";
}
router.get('/', (0, express_validator_1.query)('host').isString(), (0, express_validator_1.query)('metaApi').isString(), (0, express_validator_1.query)('trackApi').isString(), (0, express_validator_1.query)('filter').isString(), async function (req, res) {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const host = req.query.host;
    const metaApi = req.query.metaApi;
    const trackApi = req.query.trackApi;
    const filter = req.query.filter;
    if (!(host && metaApi && trackApi && filter)) {
        res.status(500).send({ success: false, error: "parameter should not be empty" });
        return;
    }
    const config = {
        host,
        metaApi,
        trackApi,
    };
    try {
        const meta = await getWorkMeta(config, filter);
        if (!meta.id) {
            console.error("cannot get work meta id, info is: ", JSON.stringify(meta));
            res.status(500).send({ success: false, error: "get work meta failed: ", meta });
            return;
        }
        const tracks = await getWorkTracks(config, String(meta.id));
        if (Array.isArray(tracks)) {
            res.send({
                success: true,
                tracks,
            });
        }
        else {
            res.status(500).send({ success: false, error: "get tracks failed, result is not array" });
        }
    }
    catch (e) {
        console.error(e);
        res.status(500).send({ success: false, error: "get sync info failed" });
    }
});
router.post('/', (0, express_validator_1.body)('host').isString(), (0, express_validator_1.body)('code').isString(), (0, express_validator_1.body)('rootFolderName').isString(), (0, express_validator_1.body)('overwrite').isBoolean(), (0, express_validator_1.body)('treeTracks').isArray(), async function (req, res) {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const host = req.body.host;
    const code = req.body.code;
    const rootFolderName = req.body.rootFolderName;
    const overwrite = req.body.overwrite;
    const treeTracks = req.body.treeTracks;
    const targetRootFolder = config_1.config.rootFolders.find(x => x.name === rootFolderName);
    if (!targetRootFolder) {
        res.status(500).send({ success: false, error: "root folder not found: " + rootFolderName });
        return;
    }
    if (targetRootFolder.type === 'openlist') {
        res.status(501).send({ success: false, error: `远程媒体库不支持同步写入: ${rootFolderName}` });
        return;
    }
    const rootFolderPath = targetRootFolder.path;
    if (!fs_1.default.existsSync(rootFolderPath) || !fs_1.default.statSync(rootFolderPath).isDirectory()) {
        res.status(500).send({ success: false, error: "root folder path not exists: " + rootFolderPath });
        return;
    }
    const writeFolderPath = path_1.default.join(rootFolderPath, code);
    if (!(host && treeTracks && code && treeTracks.length > 0)) {
        res.status(500).send({ success: false, error: "parameter should not be empty" });
        return;
    }
    if (mapCodeToTask.has(code) && !mapCodeToTask.get(code).finished) {
        if (!overwrite) {
            res.status(500).send({ success: false, error: `same code task is not finished yet: ${code}` });
            return;
        }
        mapCodeToTask.get(code).stop = true;
    }
    const taskId = (0, crypto_1.randomUUID)();
    const taskInfo = {
        id: taskId,
        code,
        host,
        overwrite,
        rootFolderName,
        writeFolderPath,
        treeTracks,
        finished: false,
        error: false,
        stop: false,
        status: "started",
    };
    onGoingTask.set(taskId, taskInfo);
    mapCodeToTask.set(code, taskInfo);
    res.send({
        success: true,
        taskId: crypto_1.randomUUID,
    });
    realDownloadTask(taskInfo);
});
router.get("/task", (0, express_validator_1.query)("id").optional({ nullable: true }).isString(), async function (req, res) {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const id = req.query.id || null;
    if (id) {
        if (!onGoingTask.has(id)) {
            res.status(404).send({ success: false, error: "task not found" });
            return;
        }
        else {
            const taskInfo = onGoingTask.get(id);
            res.send({
                success: true,
                info: [taskInfo],
            });
            return;
        }
    }
    else {
        res.send({
            success: true,
            info: Array.from(onGoingTask.values()),
        });
        return;
    }
});
router.delete("/task", (0, express_validator_1.query)("id").isString(), async function (req, res) {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const id = req.query.id;
    if (!(id && onGoingTask.has(id))) {
        res.status(404).send({ success: false, error: `invalide task id: ${id}` });
        return;
    }
    const taskInfo = onGoingTask.get(id);
    if (!(taskInfo.stop || taskInfo.finished)) {
        res.status(500).send({ success: false, error: `task is not stopped or not finished yet, must stop first, then delete: ${id}` });
        return;
    }
    const code = taskInfo.code;
    mapCodeToTask.delete(code);
    onGoingTask.delete(id);
    taskInfo.stop = true;
    res.send({ success: true });
});
router.post("/task/stop", (0, express_validator_1.query)("id").isString(), async function (req, res) {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const id = req.query.id;
    if (!(id && onGoingTask.has(id))) {
        res.status(404).send({ success: false, error: `invalide task id: ${id}` });
        return;
    }
    const taskInfo = onGoingTask.get(id);
    taskInfo.stop = true;
    res.send({ success: true });
});
router.post("/task/restart", (0, express_validator_1.query)("id").isString(), async function (req, res) {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const id = req.query.id;
    if (!(id && onGoingTask.has(id))) {
        res.status(404).send({ success: false, error: `invalide task id: ${id}` });
        return;
    }
    const taskInfo = onGoingTask.get(id);
    res.send({ success: true });
    taskInfo.stop = false;
    taskInfo.finished = false;
    taskInfo.error = false;
    taskInfo.status = "waiting for restart";
    realDownloadTask(taskInfo);
});
exports.default = router;
