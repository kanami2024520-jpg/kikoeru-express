"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.scrapeWorkMetadataFromHVDB = void 0;
const cheerio_1 = require("cheerio");
const axios_1 = require("./axios");
const utils_1 = require("./utils");
const idConverter_1 = require("../filesystem/idConverter");
function scrapeHvdbHtml(data) {
    const $ = (0, cheerio_1.load)(data);
    const work = { tags: [], vas: [], title: "", circle: { id: "", name: "" }, nsfw: false, id: 0 };
    work.title = $('input#Name').attr('value');
    function getId(text) {
        const reMatch = /\/(\d*)$/.exec(text);
        return reMatch ? reMatch[1] : "";
    }
    const circleElement = $('a.detailCircle');
    const circleName = circleElement.text();
    work.circle = {
        id: getId(circleElement.attr('href')),
        name: circleName.split("/")[0].trim()
    };
    work.nsfw = !$('input[name="SFW"]').attr('checked');
    $('a[href*="TagWorks"]').each((idx, e) => {
        const elem = $(e);
        work.tags.push({
            id: getId(elem.attr('href')),
            name: elem.text(),
        });
    });
    $('a[href*="CVWorks"]').each((idx, e) => {
        const elem = $(e);
        const cvName = elem.text();
        if ((0, utils_1.hasLetter)(cvName))
            return;
        work.vas.push({
            id: (0, utils_1.nameToUUID)(cvName),
            name: cvName,
        });
    });
    return work;
}
const scrapeWorkMetadataFromHVDB = (id) => new Promise((resolve, reject) => {
    const rjcode = (0, idConverter_1.idNumberToCode)(id);
    const url = `https://hvdb.me/Dashboard/WorkDetails/${rjcode}`;
    console.log(`[${rjcode}] 从 HVDB 抓取元数据...`);
    (0, axios_1.retryGet)(url, { retry: {} })
        .then(response => {
        console.log('res HVDB');
        return response.data;
    })
        .then((data) => {
        const work = scrapeHvdbHtml(data);
        work.id = id;
        if (work.tags.length === 0 && work.vas.length === 0) {
            reject(new Error('Couldn\'t parse data from HVDB work page.'));
        }
        else {
            console.log(`[${rjcode}] 成功从 HVDB 抓取元数据...`);
            resolve(work);
        }
    })
        .catch((error) => {
        if (error.response) {
            reject(new Error(`Couldn't request work page HTML (${url}), received: ${error.response.status}.`));
        }
        else if (error.request) {
            reject(error);
            console.log(error.request);
        }
        else {
            console.log('Error', error.message);
            reject(error);
        }
    });
});
exports.scrapeWorkMetadataFromHVDB = scrapeWorkMetadataFromHVDB;
