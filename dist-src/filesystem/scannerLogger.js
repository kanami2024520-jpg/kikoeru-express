"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SCAN_LOG_LIMITS = void 0;
exports.createScannerLogger = createScannerLogger;
exports.SCAN_LOG_LIMITS = {
    mainLogs: 1000,
    results: 1000,
    failedTasks: 200,
    taskLogs: 100,
};
const MAX_STATE_MAIN_LOGS = exports.SCAN_LOG_LIMITS.mainLogs;
const MAX_STATE_RESULTS = exports.SCAN_LOG_LIMITS.results;
const MAX_STATE_FAILED_TASKS = exports.SCAN_LOG_LIMITS.failedTasks;
const MAX_TASK_LOGS = exports.SCAN_LOG_LIMITS.taskLogs;
function pushCapped(list, item, max) {
    list.push(item);
    if (list.length > max)
        list.splice(0, list.length - max);
}
function snapshotTask(task) {
    return {
        rjcode: task.rjcode,
        result: task.result,
        logs: task.logs.map((entry) => ({ level: entry.level, message: entry.message })),
    };
}
function createScannerLogger(send) {
    const tasks = [];
    const failedTasks = [];
    const mainLogs = [];
    const results = [];
    const LOG = {
        finish(message) {
            console.log(` * ${message}`);
            send?.({
                event: 'SCAN_FINISHED',
                payload: { message },
            });
        },
        main: {
            __internal__(level, message) {
                console[level]('main log', message);
                const entry = { level, message };
                pushCapped(mainLogs, entry, MAX_STATE_MAIN_LOGS);
                send?.({ event: 'SCAN_MAIN_LOGS', payload: { mainLogs: [entry], append: true } });
            },
            log(msg) {
                this.__internal__('info', msg);
            },
            debug(msg) {
                this.__internal__('debug', msg);
            },
            info(msg) {
                this.__internal__('info', msg);
            },
            error(msg) {
                this.__internal__('error', msg);
            },
            warn(msg) {
                this.__internal__('warn', msg);
            },
        },
        result: {
            add(rjcode, result, count) {
                const entry = { rjcode, result, count };
                pushCapped(results, entry, MAX_STATE_RESULTS);
                send?.({
                    event: 'SCAN_RESULTS',
                    payload: { results: [entry], append: true },
                });
            },
        },
        task: {
            add(taskId) {
                console.log(`LOG.task.add '${taskId}'`);
                console.assert(typeof (taskId) === 'string' && (taskId.length === 8 || taskId.length === 10));
                const task = { rjcode: taskId, result: null, logs: [] };
                tasks.push(task);
                send?.({ event: 'SCAN_TASKS', payload: { tasks: [snapshotTask(task)], append: true } });
            },
            remove(taskId, result) {
                console.log(`LOG.task.remove '${taskId}'`);
                const index = tasks.findIndex((task) => task.rjcode === taskId);
                if (index === -1) {
                    return;
                }
                const removedTask = tasks[index];
                removedTask.result = result;
                tasks.splice(index, 1);
                send?.({ event: 'SCAN_TASKS', payload: { tasks: [], removed: [taskId] } });
                if (removedTask.result === 'failed') {
                    const snapshot = snapshotTask(removedTask);
                    pushCapped(failedTasks, snapshot, MAX_STATE_FAILED_TASKS);
                    send?.({ event: 'SCAN_FAILED_TASKS', payload: { failedTasks: [snapshot], append: true } });
                }
            },
            __internal_task__(taskId, level, msg) {
                console.assert(typeof (taskId) === 'string' && (taskId.length === 8 || taskId.length === 10));
                console[level](`task[${taskId}] log`, msg);
                const task = tasks.find((task) => task.rjcode === taskId);
                if (task) {
                    pushCapped(task.logs, { level, message: msg }, MAX_TASK_LOGS);
                    send?.({ event: 'SCAN_TASKS', payload: { tasks: [snapshotTask(task)], append: true } });
                }
            },
            log(taskId, msg) {
                this.__internal_task__(taskId, 'info', msg);
            },
            debug(taskId, msg) {
                this.__internal_task__(taskId, 'debug', msg);
            },
            info(taskId, msg) {
                this.__internal_task__(taskId, 'info', msg);
            },
            error(taskId, msg) {
                this.__internal_task__(taskId, 'error', msg);
            },
            warn(taskId, msg) {
                this.__internal_task__(taskId, 'warn', msg);
            },
        },
    };
    return { LOG, state: { tasks, failedTasks, mainLogs, results } };
}
