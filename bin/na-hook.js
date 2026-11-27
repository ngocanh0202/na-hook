#!/usr/bin/env node
"use strict";
const { main } = require("../src/cli.js");
const args = process.argv.slice(2);
process.exitCode = main(args);