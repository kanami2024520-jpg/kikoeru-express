"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getSourceUserAgent = getSourceUserAgent;
const USER_AGENT_RULES = [
    { host: 'baidupcs.com', userAgent: 'pan.baidu.com' },
    { host: 'pcs.baidu.com', userAgent: 'pan.baidu.com' },
    { host: 'pan.baidu.com', userAgent: 'pan.baidu.com' },
];
function getSourceUserAgent(source) {
    let host;
    try {
        const url = new URL(source);
        if (url.protocol !== 'http:' && url.protocol !== 'https:')
            return null;
        host = url.hostname.toLowerCase();
    }
    catch {
        return null;
    }
    for (const rule of USER_AGENT_RULES) {
        if (host === rule.host || host.endsWith('.' + rule.host)) {
            return rule.userAgent;
        }
    }
    return null;
}
