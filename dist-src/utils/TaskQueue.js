"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.scanTaskQueue = exports.lightTaskQueue = exports.heavyTaskQueue = void 0;
class TaskQueue {
    constructor() {
        this.queue = [];
        this.running = false;
        this.addedTaskCount = 0;
    }
    async add(task) {
        this.addedTaskCount++;
        console.log("add task to queue, count: ", this.addedTaskCount);
        return new Promise((resolve, reject) => {
            this.queue.push({ task, resolve, reject });
            if (!this.running) {
                this.runNext();
            }
        });
    }
    async runNext() {
        if (this.queue.length === 0) {
            this.running = false;
            return;
        }
        this.running = true;
        const { task, resolve, reject } = this.queue.shift();
        try {
            const result = await task();
            resolve(result);
        }
        catch (error) {
            reject(error);
        }
        finally {
            this.runNext();
        }
    }
    getLength() {
        return this.queue.length;
    }
    isRunning() {
        return this.running;
    }
    clear() {
        this.queue = [];
    }
}
exports.heavyTaskQueue = new TaskQueue();
exports.lightTaskQueue = new TaskQueue();
exports.scanTaskQueue = new TaskQueue();
