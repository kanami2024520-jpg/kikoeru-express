"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const yargs_1 = __importDefault(require("yargs"));
const helpers_1 = require("yargs/helpers");
const scannerModules_1 = require("./scannerModules");
process.stdout.on('error', () => { });
process.stderr.on('error', () => { });
const argv = (0, yargs_1.default)((0, helpers_1.hideBin)(process.argv))
    .option('id', {
    alias: 'work',
    description: 'Scan covers for a single work id',
    type: 'number',
})
    .argv;
(0, scannerModules_1.performCoverScan)(argv.id)
    .then(() => process.exit(0))
    .catch((err) => { throw err; });
