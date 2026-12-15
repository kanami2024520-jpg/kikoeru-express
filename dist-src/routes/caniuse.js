"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const router = express_1.default.Router();
const express_validator_1 = require("express-validator");
const validate_1 = require("./utils/validate");
const SUPPORTED_CAPABILITIES = new Set([
    'waveform',
    'total_duration_order',
    'loudnorm_version_2',
    'transcode_version_2',
    'scan_log_delta',
    'playlists',
    'work_files',
]);
router.get('/', (0, express_validator_1.query)('apiName').exists(), (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const raw = req.query.apiName;
    const names = [];
    const collect = (value) => {
        if (value === undefined || value === null)
            return;
        for (const piece of String(value).split(',')) {
            const name = piece.trim();
            if (name)
                names.push(name);
        }
    };
    if (Array.isArray(raw))
        raw.forEach(collect);
    else
        collect(raw);
    const seen = new Set();
    const results = [];
    for (const name of names) {
        const key = name.toLowerCase();
        if (seen.has(key))
            continue;
        seen.add(key);
        results.push({ apiName: name, supported: SUPPORTED_CAPABILITIES.has(key) });
    }
    if (results.length === 0) {
        res.status(400).send({ error: 'apiName 不能为空' });
        return;
    }
    res.send({ results });
});
exports.default = router;
