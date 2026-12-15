"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const scannerModules_1 = require("./scannerModules");
process.stdout.on('error', () => { });
process.stderr.on('error', () => { });
(0, scannerModules_1.performScan)();
