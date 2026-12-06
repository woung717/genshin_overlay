// vitest가 node:sqlite URL을 자체 resolution으로 처리하는 문제 회피용 shim.
module.exports = require('node:sqlite');
