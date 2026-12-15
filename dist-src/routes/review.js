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
router.get('/', (0, express_validator_1.query)('page').optional({ nullable: true }).isInt(), (0, express_validator_1.query)('sort').optional({ nullable: true }).isIn(['desc', 'asc']), (0, express_validator_1.query)('seed').optional({ nullable: true }).isInt(), (0, express_validator_1.query)('filter').optional({ nullable: true }).isIn(['marked', 'listening', 'listened', 'replay', 'postponed']), async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const currentPage = parseInt(req.query.page) || 1;
    const order = req.query.order || 'release';
    const sort = req.query.sort || 'desc';
    const offset = (currentPage - 1) * PAGE_SIZE;
    const username = config_1.config.auth ? req.user.name : 'admin';
    const filter = req.query.filter;
    try {
        const { works, totalCount } = await (0, db_1.getWorksWithReviews)({ username: username, limit: PAGE_SIZE, offset: offset, orderBy: order, sortOption: sort, filter });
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
router.put('/', (0, express_validator_1.body)('work_id').isInt(), (0, express_validator_1.body)('rating').optional({ nullable: true }).isInt(), (0, express_validator_1.body)('progress').optional({ nullable: true }).isIn(['marked', 'listening', 'listened', 'replay', 'postponed']), (0, express_validator_1.body)('starOnly').optional({ nullable: true }).isBoolean(), (0, express_validator_1.body)('progressOnly').optional({ nullable: true }).isBoolean(), (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    let username = config_1.config.auth ? req.user.name : 'admin';
    let starOnly = true;
    let progressOnly = false;
    if (req.query.starOnly === 'false') {
        starOnly = false;
    }
    if (req.query.progressOnly === 'true') {
        progressOnly = true;
    }
    (0, db_1.updateUserReview)(username, req.body.work_id, req.body.rating, req.body.review_text, req.body.progress, starOnly, progressOnly)
        .then(() => {
        if (progressOnly) {
            res.send({ message: '更新进度成功' });
        }
        else {
            res.send({ message: '评价成功' });
        }
    }).catch((err) => {
        res.status(500).send({ error: '评价失败，服务器错误' });
        console.error(err);
    });
});
router.delete('/', (0, express_validator_1.query)('work_id').isInt(), (req, res, next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    let username = config_1.config.auth ? req.user.name : 'admin';
    (0, db_1.deleteUserReview)(username, Number(req.query.work_id))
        .then(() => {
        res.send({ message: '删除标记成功' });
    }).catch((err) => next(err));
});
exports.default = router;
