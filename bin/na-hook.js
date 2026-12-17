#!/usr/bin/env node
"use strict";
const { main } = require("../src/cli/cli.js");
const args = process.argv.slice(2);
Promise.resolve(main(args)).then(code => { process.exitCode = code || 0; }).catch(e => { console.error(e); process.exitCode = 1; });