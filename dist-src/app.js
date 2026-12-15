#!/usr/bin/env node
"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.makeApp = makeApp;
exports.runServer = runServer;
exports.main = main;
const dotenv_1 = __importDefault(require("dotenv"));
const path_1 = __importDefault(require("path"));
const express_1 = __importDefault(require("express"));
const compression_1 = __importDefault(require("compression"));
const body_parser_1 = __importDefault(require("body-parser"));
const connect_history_api_fallback_1 = __importDefault(require("connect-history-api-fallback"));
const http_1 = require("http");
const config_1 = require("./config");
const socket_1 = require("./socket");
const httpsServer_1 = require("./httpsServer");
const init_1 = require("./database/init");
const registry_1 = require("./filesystem/backend/registry");
const api_1 = __importDefault(require("./api"));
const fileWatcher_1 = require("./filesystem/fileWatcher");
const serve_index_1 = __importDefault(require("serve-index"));
dotenv_1.default.config();
function makeApp() {
    const app = (0, express_1.default)();
    if (process.env.NODE_ENV === 'test' || process.env.CRASH_ON_UNHANDLED) {
        process.on('unhandledRejection', (reason, promise) => {
            console.error(new Date().toJSON(), 'Kikoeru log: Unhandled rejection at ', promise, `reason: ${reason}`);
            console.error('Crashing the process because of NODE_ENV or CRASH_ON_UNHANDLED settings');
            process.exit(1);
        });
    }
    if (config_1.config.behindProxy) {
        app.set('trust proxy', 'loopback');
    }
    if (config_1.config.enableGzip) {
        app.use((0, compression_1.default)());
    }
    app.use(body_parser_1.default.urlencoded({ extended: true }));
    app.use(body_parser_1.default.json({ limit: "5mb" }));
    if (process.env.NODE_ENV === 'development') {
        app.use('/media/stream/VoiceWork', express_1.default.static('VoiceWork'), (0, serve_index_1.default)('VoiceWork', { 'icons': true }));
        app.use('/media/download/VoiceWork', express_1.default.static('VoiceWork'), (0, serve_index_1.default)('VoiceWork', { 'icons': true }));
    }
    app.use((0, connect_history_api_fallback_1.default)({
        rewrites: [
            {
                from: /^\/api\/.*$/,
                to: (context) => context.parsedUrl.path
            }
        ]
    }));
    app.use(express_1.default.static(path_1.default.join(__dirname, './public')));
    (0, api_1.default)(app);
    app.use((err, req, res, _next) => {
        if (err.name === 'UnauthorizedError') {
            res.set("WWW-Authenticate", "Bearer realm=\"Authorization Required\"");
            res.status(401).send({ error: err.message });
        }
        else if (err.name === 'UnsupportedOnRemoteError') {
            res.status(501).send({ error: err.message, remoteReadonly: true });
        }
        else if (err.code === 'SQLITE_ERROR') {
            if (err.message.indexOf('no such table') !== -1) {
                res.status(500).send({ error: '数据库结构尚未建立，请先执行扫描.' });
            }
        }
        else {
            console.error(new Date().toJSON(), 'Kikoeru log:', err);
            if (process.env.NODE_ENV === 'production' || config_1.config.production) {
                res.status(500).send({ error: '服务器错误' });
            }
            else {
                res.status(500).send({ error: err.message || err });
            }
        }
    });
    return app;
}
function runServer(app) {
    const server = (0, http_1.createServer)(app);
    const https = (0, httpsServer_1.createHttpsServer)(app);
    const httpsServer = https.server;
    const httpsSuccess = https.success;
    (0, socket_1.initSocket)(server);
    if (config_1.config.httpsEnabled && httpsServer) {
        (0, socket_1.initSocket)(httpsServer);
    }
    const listenPort = parseInt(process.env.PORT) || config_1.config.listenPort || 6789;
    const localOnly = config_1.config.blockRemoteConnection;
    const listenWithRetry = (retries = 3) => {
        const doListen = () => {
            if (localOnly) {
                server.listen(listenPort, config_1.config.enableIPV6 ? '::1' : '127.0.0.1');
            }
            else {
                server.listen(listenPort, config_1.config.enableIPV6 ? "::" : "0.0.0.0");
            }
        };
        server.once('error', (err) => {
            if (err.code === 'EADDRINUSE' && retries > 0) {
                console.log(`端口 ${listenPort} 被占用，${retries} 次重试...`);
                server.removeAllListeners('listening');
                setTimeout(() => {
                    server.close();
                    listenWithRetry(retries - 1);
                }, 1000);
            }
            else {
                throw err;
            }
        });
        doListen();
    };
    listenWithRetry();
    if (config_1.config.httpsEnabled && httpsSuccess && httpsServer) {
        (0, httpsServer_1.listenHttpsServer)(httpsServer, localOnly);
    }
    server.on('listening', () => {
        console.log('Express server started on port %s at %s', server.address().port, server.address().address);
        if (config_1.config.enableFileWatcher) {
            (0, fileWatcher_1.startWatcher)();
        }
        else {
            console.log('[FileWatcher] 文件监听功能已禁用，如需启用请在设置中开启 enableFileWatcher');
        }
    });
    return server;
}
async function main() {
    const app = makeApp();
    try {
        await (0, init_1.initDatabase)();
    }
    catch (err) {
        console.error(err);
        console.error(err.stack);
    }
    try {
        await (0, registry_1.initProviders)();
    }
    catch (err) {
        console.error('初始化媒体库失败：', err);
    }
    return runServer(app);
}
if (require.main === module) {
    main();
}
