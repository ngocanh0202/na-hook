"use strict";
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const reverse = require("../src/games/reverse1999/reverse1999");
const table = ["language_en", [["language_1","Start"],["language_2",""]]];
const cipher = crypto.createCipheriv("aes-256-cbc", Buffer.from("@_#*&Reverse2806                "), Buffer.from("!_#@2022_Skyfly)"));
const input = Buffer.concat([Buffer.alloc(48, 7), cipher.update(JSON.stringify(table)), cipher.final()]);
const rows = [{locator:"/language_1",key:"Start",value:"Bắt đầu"}];
const result = reverse.patchLanguage(input, "language_en", rows);
assert.equal(result.applied, 1);
assert.deepEqual(result.data.subarray(0,48),input.subarray(0,48));
assert.deepEqual(reverse.decodeLanguage(result.data,"language_en")[1], [["language_1","Bắt đầu"],["language_2",""]]);
assert.equal(reverse.patchLanguage(result.data,"language_en",rows).applied,0);
assert.throws(()=>reverse.patchLanguage(input,"language_fr",rows));

