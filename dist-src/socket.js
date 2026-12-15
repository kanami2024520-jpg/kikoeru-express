"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.initSocket = initSocket;
const config_1 = require("./config");
const path_1 = __importDefault(require("path"));
const socket_io_1 = __importDefault(require("socket.io"));
const socketio_jwt_auth_1 = __importDefault(require("socketio-jwt-auth"));
const child_process_1 = __importDefault(require("child_process"));
const scanScope_1 = require("./filesystem/scanScope");
const workScanQueue_1 = require("./filesystem/workScanQueue");
function initSocket(server) {
    const io = (0, socket_io_1.default)(server);
    if (config_1.config.auth) {
        io.use(socketio_jwt_auth_1.default.authenticate({
            secret: config_1.config.jwtsecret
        }, (payload, done) => {
            const user = {
                name: payload.name,
                group: payload.group
            };
            if (user.name === 'admin') {
                done(null, user);
            }
            else {
                done(null, false, '只有 admin 账号能登录管理后台.');
            }
        }));
    }
    let scanner = null;
    (0, workScanQueue_1.setWorkScanListener)({
        onLog: (log) => io.emit('SCAN_MAIN_LOGS', { mainLogs: [log], append: true }),
        onFinish: (message) => io.emit('SCAN_FINISHED', { message }),
        onError: (message) => io.emit('SCAN_ERROR', { message }),
    });
    io.on('connection', function (socket) {
        socket.emit('success', {
            message: '成功登录管理后台.',
            user: socket.request.user,
            auth: config_1.config.auth
        });
        socket.on('ON_SCANNER_PAGE', () => {
            if (scanner) {
                scanner.send({
                    emit: 'SCAN_INIT_STATE'
                });
            }
            else if ((0, workScanQueue_1.isBulkWorkScanRunning)()) {
                socket.emit('SCAN_INIT_STATE', {
                    tasks: [],
                    failedTasks: [],
                    mainLogs: (0, workScanQueue_1.getWorkScanLogs)(),
                    results: [],
                });
            }
        });
        const forkScanProcess = (moduleName, args = [], rootFolders = [], includeOrphanWorks = false, allRootFolders = false) => {
            if (scanner)
                return;
            scanner = child_process_1.default.fork(path_1.default.join(__dirname, moduleName), args, {
                silent: false,
                env: {
                    ...process.env,
                    [workScanQueue_1.SCAN_CHILD_ENV]: '1',
                    [scanScope_1.SCAN_ROOT_FOLDERS_ENV]: rootFolders.join(','),
                    [scanScope_1.SCAN_INCLUDE_ORPHANS_ENV]: includeOrphanWorks ? '1' : '0',
                    [scanScope_1.SCAN_ALL_ROOT_FOLDERS_ENV]: allRootFolders ? '1' : '0',
                },
            });
            let finished = false;
            scanner.on('message', (m) => {
                if (m.event === workScanQueue_1.WORK_SCAN_NEEDED_EVENT) {
                    const payload = (m.payload || {});
                    (0, workScanQueue_1.enqueueWorkScan)(payload.workIds || [], { reason: (0, workScanQueue_1.normalizeWorkScanReason)(payload.reason) });
                    return;
                }
                if (m.event === 'SCAN_FINISHED') {
                    finished = true;
                }
                if (m.event) {
                    io.emit(m.event, m.payload);
                }
            });
            scanner.on('exit', (code) => {
                scanner = null;
                if (!finished) {
                    if (code) {
                        io.emit('SCAN_ERROR');
                    }
                    else {
                        io.emit('SCAN_FINISHED', { message: '扫描进程已结束' });
                    }
                }
                else if (code) {
                    io.emit('SCAN_ERROR');
                }
            });
        };
        socket.on('PERFORM_SCAN', (payload) => {
            forkScanProcess('./filesystem/scanner.js', [], (0, scanScope_1.parseScanScopePayload)(payload));
        });
        socket.on('PERFORM_UPDATE', (payload) => {
            forkScanProcess('./filesystem/updater.js', ['--refreshAll'], (0, scanScope_1.parseScanScopePayload)(payload));
        });
        socket.on('PERFORM_LYRIC_SCAN', (payload) => {
            (0, workScanQueue_1.enqueueAllWorksForScan)((0, scanScope_1.parseScanScopePayload)(payload))
                .then((result) => {
                if (!result.started) {
                    socket.emit('SCAN_FINISHED', { message: result.message });
                }
            })
                .catch((err) => {
                console.error('启动作品文件扫描失败：', err);
                socket.emit('SCAN_ERROR', { message: `启动作品文件扫描失败：${err.message}` });
            });
        });
        socket.on('PERFORM_COVER_SCAN', (payload) => {
            forkScanProcess('./filesystem/coverScanner.js', [], (0, scanScope_1.parseScanScopePayload)(payload));
        });
        socket.on('PERFORM_CLEANUP', (payload) => {
            forkScanProcess('./filesystem/cleanupScanner.js', [], (0, scanScope_1.parseScanScopePayload)(payload), (0, scanScope_1.parseIncludeOrphanWorks)(payload?.includeOrphanWorks), (0, scanScope_1.parseIncludeOrphanWorks)(payload?.allRootFolders));
        });
        socket.on('KILL_SCAN_PROCESS', () => {
            if ((0, workScanQueue_1.cancelBulkWorkScan)().cancelled)
                return;
            scanner?.send({
                exit: 1
            });
        });
        socket.on('error', (err) => {
            console.error(err);
        });
    });
}
