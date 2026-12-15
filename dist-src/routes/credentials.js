"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const router = express_1.default.Router();
const express_validator_1 = require("express-validator");
const utils_1 = require("../auth/utils");
const config_1 = require("../config");
const db_1 = require("../database/db");
router.post('/user', [
    (0, express_validator_1.check)('name')
        .isLength({ min: 5 })
        .withMessage('用户名长度至少为 5'),
    (0, express_validator_1.check)('password')
        .isLength({ min: 5 })
        .withMessage('密码长度至少为 5'),
    (0, express_validator_1.check)('group')
        .custom(value => {
        if (value !== 'user' && value !== 'guest') {
            throw new Error(`用户组名称必须为 ['user', 'guest'] 的一个.`);
        }
        return true;
    })
], (req, res, next) => {
    const errors = (0, express_validator_1.validationResult)(req);
    if (!errors.isEmpty()) {
        return res.status(422).send({ errors: errors.array() });
    }
    const user = {
        name: req.body.name,
        password: req.body.password,
        group: req.body.group
    };
    if (!config_1.config.auth || req.user.name === 'admin') {
        (0, db_1.createUser)({
            name: user.name,
            password: (0, utils_1.md5)(user.password),
            group: user.group
        })
            .then(() => res.send({ message: `用户 ${user.name} 创建成功.` }))
            .catch((err) => {
            if (err.message.indexOf('已存在') !== -1) {
                res.status(403).send({ error: err.message });
            }
            else {
                next(err);
            }
        });
    }
    else {
        res.status(403).send({ error: '只有 admin 账号能创建新用户.' });
    }
});
router.put('/user', [
    (0, express_validator_1.check)('name')
        .isLength({ min: 5 })
        .withMessage('用户名长度至少为 5'),
    (0, express_validator_1.check)('newPassword')
        .isLength({ min: 5 })
        .withMessage('密码长度至少为 5')
], (req, res, next) => {
    const errors = (0, express_validator_1.validationResult)(req);
    if (!errors.isEmpty()) {
        return res.status(422).json({ errors: errors.array() });
    }
    const user = {
        name: req.body.name
    };
    const newPassword = (0, utils_1.md5)(req.body.newPassword);
    if (!config_1.config.auth || req.user.name === 'admin' || req.user.name === user.name) {
        (0, db_1.updateUserPassword)(user, newPassword)
            .then(() => res.send({ message: '密码修改成功.' }))
            .catch((err) => {
            if (err.message.indexOf('用户名错误.') !== -1) {
                res.status(403).send({ error: '用户名错误.' });
            }
            else {
                next(err);
            }
        });
    }
    else {
        res.status(403).send({ error: '只能修改自己账号的密码.' });
    }
});
router.delete('/user', (req, res, next) => {
    const users = req.body.users;
    if (!config_1.config.auth || req.user.name === 'admin') {
        if (!users.find((user) => user.name === 'admin')) {
            (0, db_1.deleteUser)(users)
                .then(() => {
                res.send({ message: '删除成功.' });
            })
                .catch((err) => {
                next(err);
            });
        }
        else {
            res.status(403).send({ error: '不能删除内置的管理员账号.' });
        }
    }
    else {
        res.status(403).send({ error: '只有 admin 账号能删除用户.' });
    }
});
router.get('/users', (req, res, next) => {
    if (!config_1.config.auth || req.user.name === 'admin') {
        (0, db_1.knex)('t_user')
            .select('name', 'group')
            .then((users) => {
            res.send({ users });
        })
            .catch((err) => {
            next(err);
        });
    }
    else {
        res.status(403).send({ error: '只有 admin 账号能浏览用户.' });
    }
});
exports.default = router;
