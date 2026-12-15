"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const router = express_1.default.Router();
const config_1 = require("../config");
const upgrade_1 = require("../upgrade");
const axios_1 = __importDefault(require("axios"));
const package_json_1 = __importDefault(require("../../package.json"));
const compare_versions_1 = __importDefault(require("compare-versions"));
let lastGitHubCheck = null;
let lastGitHubResponse = {
    latest_stable: null,
    latest_release: null,
    update_available: null
};
router.get('/', (req, res) => {
    const lockReason = '新版解决了旧版扫描时将かの仔和こっこ识别为同一个人的问题，建议进行扫描以自动修复这一问题';
    const throttledResponse = {
        current: package_json_1.default.version,
        ...lastGitHubResponse,
        notifyUser: config_1.config.checkUpdate,
        lockFileExists: upgrade_1.updateLock.isLockFilePresent,
        lockReason: upgrade_1.updateLock.isLockFilePresent ? lockReason : null
    };
    if (lastGitHubCheck === null) {
        lastGitHubCheck = Date.now();
    }
    else {
        const currentTime = Date.now();
        const timeDiff = new Date(currentTime - lastGitHubCheck);
        if (timeDiff.getMinutes() < 5) {
            res.send(throttledResponse);
            return;
        }
    }
    const urlLatestStable = 'https://api.github.com/repos/umonaca/kikoeru-express/releases/latest';
    const urlLatestRelease = 'https://api.github.com/repos/umonaca/kikoeru-express/releases';
    const requestLatestStable = axios_1.default.get(urlLatestStable);
    const requestLatestRelease = axios_1.default.get(urlLatestRelease);
    axios_1.default.all([requestLatestStable, requestLatestRelease])
        .then(axios_1.default.spread((responseStable, responseLatest) => {
        if (responseStable.data && responseLatest.data && responseStable.data.tag_name && responseLatest.data[0].tag_name) {
            const current = package_json_1.default.version;
            const latest_stable = responseStable.data.tag_name;
            const latest_release = responseLatest.data[0].tag_name;
            const newVerAvailable = () => {
                if (config_1.config.checkBetaUpdate) {
                    return compare_versions_1.default.compare(latest_release, current, '>');
                }
                return compare_versions_1.default.compare(latest_stable, current, '>');
            };
            lastGitHubResponse = {
                latest_stable: latest_stable,
                latest_release: latest_release,
                update_available: newVerAvailable()
            };
            res.send({
                current: current,
                latest_stable: latest_stable,
                latest_release: latest_release,
                update_available: newVerAvailable(),
                notifyUser: config_1.config.checkUpdate,
                lockFileExists: upgrade_1.updateLock.isLockFilePresent,
                lockReason: upgrade_1.updateLock.isLockFilePresent ? lockReason : null
            });
        }
        else {
            res.send(throttledResponse);
        }
    }))
        .catch(function () {
        res.send(throttledResponse);
    });
});
exports.default = router;
