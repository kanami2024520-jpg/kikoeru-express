"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const express_validator_1 = require("express-validator");
const express_jwt_1 = __importDefault(require("express-jwt"));
const utils_1 = require("../auth/utils");
const db_1 = require("../database/db");
const config_1 = require("../config");
const router = express_1.default.Router();
router.post('/me', [
    (0, express_validator_1.check)('name')
        .isLength({ min: 5 })
        .withMessage('用户名长度至少为 5'),
    (0, express_validator_1.check)('password')
        .isLength({ min: 5 })
        .withMessage('密码长度至少为 5')
], (req, res) => {
    const errors = (0, express_validator_1.validationResult)(req);
    if (!errors.isEmpty()) {
        return res.status(422).send({ errors: errors.array() });
    }
    const name = req.body.name;
    const password = req.body.password;
    (0, db_1.knex)('t_user')
        .where('name', '=', name)
        .andWhere('password', '=', (0, utils_1.md5)(password))
        .first()
        .then((user) => {
        if (!user) {
            res.set("WWW-Authenticate", "Bearer realm=\"Authorization Required\"");
            res.status(401).send({ error: '用户名或密码错误.' });
        }
        else {
            const token = (0, utils_1.signToken)(user);
            res.send({ token });
        }
    })
        .catch((err) => {
        console.error(err);
        res.status(500).send({ error: '服务器错误' });
    });
});
if (config_1.config.auth) {
    router.get('/me', (0, express_jwt_1.default)({ secret: config_1.config.jwtsecret, algorithms: ['HS256'] }));
}
router.get('/me', (req, res) => {
    const auth = config_1.config.auth;
    let user;
    if (config_1.config.auth) {
        user = { name: req.user.name, group: req.user.group };
    }
    else {
        user = { name: 'admin', group: 'administrator' };
    }
    res.send({ user, auth });
});
exports.default = router;
