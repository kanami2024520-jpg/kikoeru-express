"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const router = express_1.default.Router();
const express_validator_1 = require("express-validator");
const config_1 = require("../config");
const db_1 = require("../database/db");
const normalize_1 = __importDefault(require("./utils/normalize"));
const validate_1 = require("./utils/validate");
const PAGE_SIZE = config_1.config.pageSize || 12;
router.get('/', (0, express_validator_1.query)('page').optional({ nullable: true }).isInt(), (0, express_validator_1.query)('sort').optional({ nullable: true }).isIn(['desc', 'asc']), async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const currentPage = parseInt(req.query.page) || 1;
    const sort = req.query.sort || 'desc';
    const offset = (currentPage - 1) * PAGE_SIZE;
    const username = config_1.config.auth ? req.user.name : 'admin';
    try {
        const { works, totalCount } = await (0, db_1.getPlayHistroy)({
            username: username,
            limit: PAGE_SIZE,
            offset: offset,
            sortOption: sort,
        });
        (0, normalize_1.default)(works, { dateOnly: true });
        res.send({
            works,
            pagination: {
                currentPage,
                pageSize: PAGE_SIZE,
                totalCount,
            }
        });
    }
    catch (err) {
        res.status(500).send({ error: '查询过程中出错' });
        console.error(err);
    }
});
router.put('/', (0, express_validator_1.body)('work_id').isInt(), (0, express_validator_1.body)('state').isObject(), (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    let username = config_1.config.auth ? req.user.name : 'admin';
    (0, db_1.updatePlayHistroy)(username, Number(req.body.work_id), JSON.stringify(req.body.state))
        .then(() => {
        res.send({ message: '更新历史成功' });
    }).catch((err) => {
        res.status(500).send({ error: '更新播放历史失败，服务器错误' });
        console.error(err);
    });
});
router.delete('/', (0, express_validator_1.body)('work_id').isInt(), async (req, res, next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    let username = config_1.config.auth ? req.user.name : 'admin';
    try {
        await (0, db_1.deletePlayHistroy)(username, req.body.work_id);
        res.send({ message: '删除历史记录成功' });
    }
    catch (err) {
        console.error(err);
        next(err);
    }
});
exports.default = router;
