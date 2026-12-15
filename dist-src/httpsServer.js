"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createHttpsServer = createHttpsServer;
exports.listenHttpsServer = listenHttpsServer;
const fs_1 = __importDefault(require("fs"));
const https_1 = __importDefault(require("https"));
const config_1 = require("./config");
function createHttpsServer(app) {
    if (!config_1.config.httpsEnabled)
        return { server: null, success: false };
    let server = null;
    let success = false;
    try {
        server = https_1.default.createServer({
            key: fs_1.default.readFileSync(config_1.config.httpsPrivateKey),
            cert: fs_1.default.readFileSync(config_1.config.httpsCert),
        }, app);
        success = true;
    }
    catch (err) {
        console.error('HTTPS服务器启动失败，请检查证书位置以及是否文件可读');
        console.error(err);
    }
    return { server, success };
}
function listenHttpsServer(server, localOnly) {
    if (localOnly) {
        server.listen(config_1.config.httpsPort, 'localhost');
    }
    else {
        server.listen(config_1.config.httpsPort);
    }
    server.on('listening', () => {
        const addr = server.address();
        console.log('Express server started on port %s at %s', addr.port, addr.address);
    });
}
