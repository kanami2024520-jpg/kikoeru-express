"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const routes_1 = __importDefault(require("./routes"));
const express_jwt_1 = __importDefault(require("express-jwt"));
const config_1 = require("./config");
const utils_1 = require("./auth/utils");
function getToken(req) {
    if (req.headers.authorization && req.headers.authorization.split(' ')[0] === 'Bearer') {
        return req.headers.authorization.split(' ')[1];
    }
    else if (req.query && req.query.token) {
        return req.query.token;
    }
    return null;
}
function configApiToApp(app) {
    if (config_1.config.auth) {
        app.use('/api', (0, express_jwt_1.default)({ secret: config_1.config.jwtsecret, audience: utils_1.audience, issuer: utils_1.issuer, getToken, algorithms: ['HS256'] }).unless({ path: ['/api/auth/me', '/api/health'] }));
    }
    app.use('/api', routes_1.default);
}
;
exports.default = configApiToApp;
