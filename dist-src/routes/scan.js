"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const router = express_1.default.Router();
const config_1 = require("../config");
const workScanQueue_1 = require("../filesystem/workScanQueue");
const scanScope_1 = require("../filesystem/scanScope");
const db_1 = require("../database/db");
function isAdmin(req) {
    return !config_1.config.auth || req.user.name === 'admin';
}
router.get('/work-queue', (req, res) => {
    if (!isAdmin(req)) {
        res.status(403).send({ error: '只有 admin 账号能查看扫描队列状态.' });
        return;
    }
    res.send((0, workScanQueue_1.getWorkScanQueueStatus)());
});
router.post('/work-queue', async (req, res) => {
    if (!isAdmin(req)) {
        res.status(403).send({ error: '只有 admin 账号能启动扫描.' });
        return;
    }
    const body = req.body;
    try {
        res.send(await (0, workScanQueue_1.enqueueAllWorksForScan)((0, scanScope_1.parseScanScopePayload)(body)));
    }
    catch (err) {
        console.error('启动作品文件扫描失败：', err);
        res.status(500).send({ error: `启动作品文件扫描失败：${err.message}` });
    }
});
router.post('/work-queue/cancel', (req, res) => {
    if (!isAdmin(req)) {
        res.status(403).send({ error: '只有 admin 账号能取消扫描.' });
        return;
    }
    res.send((0, workScanQueue_1.cancelBulkWorkScan)());
});
router.get('/orphan-works', async (req, res) => {
    if (!isAdmin(req)) {
        res.status(403).send({ error: '只有 admin 账号能查看作品统计.' });
        return;
    }
    try {
        const configuredRootFolders = (config_1.config.rootFolders || []).map((rf) => rf.name);
        const rows = await (0, db_1.knex)('t_work')
            .select('root_folder as rootFolder')
            .count({ count: 'id' })
            .whereNotIn('root_folder', configuredRootFolders)
            .groupBy('root_folder');
        const libraries = rows
            .map((row) => ({ name: String(row.rootFolder || ''), count: Number(row.count) || 0 }))
            .sort((a, b) => b.count - a.count);
        const total = libraries.reduce((sum, item) => sum + item.count, 0);
        res.send({ total, libraries });
    }
    catch (err) {
        res.status(500).send({ error: `统计已失效媒体库的作品失败：${err.message}` });
    }
});
exports.default = router;
