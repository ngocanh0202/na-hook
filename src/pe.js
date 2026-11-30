"use strict";
const fs=require("fs");
const SUBSYSTEMS={1:"Native",2:"Windows GUI",3:"Windows CUI",7:"POSIX CUI"};

const MAX_TABLE_ENTRIES = 65536;
const MAX_IMPORT_MODULES = 4096;
const MAX_PE_STRING_BYTES = 4096;

function emptyHeader(size = null) {
  return { is_pe: false, bits: null, subsystem: null, size, machine: null };
}

function withPeFile(file, fn) {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const read = (offset, length) => {
      if (offset < 0 || length < 0 || offset > size || length > size - offset) {
        throw new Error("truncated PE file");
      }
      const buf = Buffer.allocUnsafe(length);
      if (fs.readSync(fd, buf, 0, length, offset) !== length) throw new Error("truncated PE file");
      return buf;
    };
    return fn(read, size);
  } finally {
    fs.closeSync(fd);
  }
}

function readHeader(read, size) {
  const header = emptyHeader(size);
  if (size < 64) return { header };
  const dos = read(0, 64);
  if (dos.toString("ascii", 0, 2) !== "MZ") return { header };
  const peOffset = dos.readUInt32LE(0x3c);
  if (peOffset < 64 || peOffset > size - 24) return { header };
  const coff = read(peOffset, 24);
  if (coff.toString("latin1", 0, 4) !== "PE\0\0") return { header };

  const machine = coff.readUInt16LE(4);
  const optionalSize = coff.readUInt16LE(20);
  const optionalOffset = peOffset + 24;
  const optional = read(optionalOffset, Math.min(optionalSize, size - optionalOffset));
  const magic = optional.length < 2 ? null : optional.readUInt16LE();
  header.is_pe = true;
  header.machine = "0x" + machine.toString(16);
  if (machine === 0x8664) header.bits = 64;
  else if (machine === 0x14c) header.bits = 32;
  if ((magic === 0x10b || magic === 0x20b) && optional.length >= 70) {
    const subsystem = optional.readUInt16LE(68);
    header.subsystem = SUBSYSTEMS[subsystem] || String(subsystem);
  }
  return { header, optional, magic, sectionTable: optionalOffset + optionalSize, sectionCount: coff.readUInt16LE(6) };
}

function readPeInfo(file) {
  try {
    return withPeFile(file, (read, size) => readHeader(read, size).header);
  } catch (error) {
    return { ...emptyHeader(), error: error.message };
  }
}

function extractStrings(buf,minlen=4,encodings=["ascii","utf16"]){
  const out=[];
  if(encodings.includes("ascii")){
    let start=-1;
    for(let i=0;i<=buf.length;i++){
      const b=i<buf.length?buf[i]:0;
      const ok=b>=0x20&&b<=0x7e;
      if(ok){ if(start<0)start=i; }
      else { if(start>=0){ if(i-start>=minlen) out.push(buf.toString("latin1",start,i)); start=-1; } }
    }
  }
  if(encodings.includes("utf16")){
    let start=-1;
    for(let i=0;i+1<buf.length;i+=2){
      const lo=buf[i],hi=buf[i+1];
      const ok=hi===0&&lo>=0x20&&lo<=0x7e;
      if(ok){ if(start<0)start=i; }
      else { if(start>=0){ if((i-start)/2>=minlen) out.push(buf.toString("utf16le",start,i)); start=-1; } }
    }
  }
  return out;
}

function fileStrings(file,minlen=4,maxbytes=64*1024*1024){
  const fd=fs.openSync(file,"r");
  const len=Math.min(maxbytes, fs.fstatSync(fd).size);
  const buf=Buffer.alloc(len);
  fs.readSync(fd,buf,0,len,0);
  try{fs.closeSync(fd);}catch(e){}
  return extractStrings(buf,minlen);
}

function peLayout(read, size, image) {
  if (!image.header.is_pe) throw new Error("not a PE file");
  if (image.magic !== 0x10b && image.magic !== 0x20b) throw new Error("invalid PE optional header");
  const is64 = image.magic === 0x20b;
  const directoryOffset = is64 ? 112 : 96;
  const { optional } = image;
  if (optional.length < directoryOffset) throw new Error("truncated PE optional header");
  const directoryCount = optional.readUInt32LE(directoryOffset - 4);
  const headerSize = optional.readUInt32LE(60);
  const sections = read(image.sectionTable, image.sectionCount * 40);

  function region(rva) {
    if (!rva || rva > 0xffffffff) throw new Error("invalid PE RVA");
    if (rva < headerSize) return { offset: rva, available: Math.min(size, headerSize) - rva };
    for (let entry = 0; entry < sections.length; entry += 40) {
      const delta = rva - sections.readUInt32LE(entry + 12);
      const rawSize = sections.readUInt32LE(entry + 16);
      if (delta < 0 || delta >= rawSize) continue;
      const offset = sections.readUInt32LE(entry + 20) + delta;
      return { offset, available: Math.min(rawSize - delta, size - offset) };
    }
    throw new Error("PE RVA is not backed by file data");
  }

  function readRva(rva, length) {
    if (!length) return Buffer.alloc(0);
    const { offset, available } = region(rva);
    if (length > available) throw new Error("truncated PE table");
    return read(offset, length);
  }

  function readPrefix(rva, maximum) {
    const { offset, available } = region(rva);
    return read(offset, Math.min(available, maximum));
  }

  function cString(rva, maximum = MAX_PE_STRING_BYTES) {
    const bytes = readPrefix(rva, Math.min(maximum, MAX_PE_STRING_BYTES));
    const end = bytes.indexOf(0);
    if (end < 0) throw new Error("unterminated PE name");
    return bytes.toString("latin1", 0, end);
  }

  function directory(index) {
    if (index >= directoryCount) return null;
    const offset = directoryOffset + index * 8;
    if (offset + 8 > optional.length) throw new Error("truncated PE data directory");
    const rva = optional.readUInt32LE(offset);
    const length = optional.readUInt32LE(offset + 4);
    if (!rva && !length) return null;
    if (!rva || !length || rva + length > 2 ** 32) throw new Error("invalid PE data directory");
    return { rva, length };
  }

  return { is64, readRva, readPrefix, cString, directory };
}

function importSymbols(layout, rva, symbols, limit) {
  const width = layout.is64 ? 8 : 4;
  const ordinalFlag = layout.is64 ? 1n << 63n : 1n << 31n;
  const thunks = layout.readPrefix(rva, (limit + 1) * width);
  for (let offset = 0; offset + width <= thunks.length; offset += width) {
    const value = layout.is64 ? thunks.readBigUInt64LE(offset) : BigInt(thunks.readUInt32LE(offset));
    if (!value) return;
    if (symbols.length >= limit) throw new Error("PE import symbol limit reached");
    if (value & ordinalFlag) symbols.push({ ordinal: Number(value & 0xffffn) });
    else {
      // Import-by-name entries point to a two-byte hint followed by the symbol name.
      if (value > 0xfffffffdn) throw new Error("invalid PE import name RVA");
      const nameRva = Number(value);
      layout.readRva(nameRva, 2);
      symbols.push({ name: layout.cString(nameRva + 2) });
    }
  }
  throw new Error("unterminated PE import lookup table");
}

function inspectImports(layout) {
  const result = { status: "empty", modules: [] };
  try {
    const dir = layout.directory(1);
    if (!dir) return result;
    const width = 20;
    const descriptors = layout.readPrefix(dir.rva, Math.min(dir.length, (MAX_IMPORT_MODULES + 1) * width));
    let symbolBudget = MAX_TABLE_ENTRIES;
    for (let offset = 0; offset + width <= descriptors.length; offset += width) {
      const lookup = descriptors.readUInt32LE(offset);
      const nameRva = descriptors.readUInt32LE(offset + 12);
      const firstThunk = descriptors.readUInt32LE(offset + 16);
      if (!(lookup || nameRva || firstThunk || descriptors.readUInt32LE(offset + 4) || descriptors.readUInt32LE(offset + 8))) {
        result.status = result.modules.length ? "parsed" : "empty";
        return result;
      }
      if (result.modules.length >= MAX_IMPORT_MODULES) throw new Error("PE import module limit reached");
      const entry = { name: layout.cString(nameRva), symbols: [] };
      result.modules.push(entry);
      importSymbols(layout, lookup || firstThunk, entry.symbols, symbolBudget);
      symbolBudget -= entry.symbols.length;
    }
    throw new Error("truncated or unterminated PE import directory");
  } catch (error) {
    return { ...result, status: result.modules.length ? "partial" : "unavailable", error: error.message };
  }
}

function inspectExports(layout) {
  const result = { status: "empty", dll: null, entries: [], noname: [] };
  try {
    const dir = layout.directory(0);
    if (!dir) return result;
    if (dir.length < 40) throw new Error("truncated PE export directory");
    const table = layout.readRva(dir.rva, 40);
    result.dll = layout.cString(table.readUInt32LE(12));
    const base = table.readUInt32LE(16);
    const functionCount = table.readUInt32LE(20);
    const nameCount = table.readUInt32LE(24);
    if (functionCount > MAX_TABLE_ENTRIES || nameCount > MAX_TABLE_ENTRIES) throw new Error("PE export entry limit reached");
    const functions = layout.readRva(table.readUInt32LE(28), functionCount * 4);
    const names = layout.readRva(table.readUInt32LE(32), nameCount * 4);
    const ordinals = layout.readRva(table.readUInt32LE(36), nameCount * 2);
    const named = new Set();
    for (let i = 0; i < nameCount; i++) {
      const index = ordinals.readUInt16LE(i * 2);
      if (index >= functionCount) throw new Error("invalid PE export ordinal index");
      const name = layout.cString(names.readUInt32LE(i * 4));
      const functionRva = functions.readUInt32LE(index * 4);
      const end = dir.rva + dir.length;
      const forwarder = functionRva >= dir.rva && functionRva < end ? layout.cString(functionRva, end - functionRva) : null;
      result.entries.push({ name, ordinal: base + index, forwarder });
      named.add(index);
    }
    for (let i = 0; i < functionCount; i++) {
      if (!named.has(i) && functions.readUInt32LE(i * 4)) result.noname.push(base + i);
    }
    result.status = result.entries.length || result.noname.length ? "parsed" : "empty";
    return result;
  } catch (error) {
    return { ...result, status: result.dll ? "partial" : "unavailable", error: error.message };
  }
}

function inspectPe(file) {
  let header = emptyHeader();
  try {
    return withPeFile(file, (read, size) => {
      const image = readHeader(read, size);
      header = image.header;
      const layout = peLayout(read, size, image);
      return { header, imports: inspectImports(layout), exports: inspectExports(layout) };
    });
  } catch (error) {
    const unavailable = { status: "unavailable", error: error.message };
    return {
      header,
      imports: { ...unavailable, modules: [] },
      exports: { ...unavailable, dll: null, entries: [], noname: [] },
    };
  }
}

async function getImports(file) {
  try {
    return withPeFile(file, (read, size) => {
      const result = inspectImports(peLayout(read, size, readHeader(read, size)));
      const names = [...new Set(result.modules.map(module => module.name))];
      return [result.status === "unavailable" ? null : names, result.error || null];
    });
  } catch (error) {
    return [null, error.message];
  }
}

function getExports(file) {
  return withPeFile(file, (read, size) => {
    const image = readHeader(read, size);
    const result = inspectExports(peLayout(read, size, image));
    if (result.error) throw new Error(result.error);
    const bits = image.header.machine === "0xaa64" ? 64 : image.header.bits;
    return { dll: result.dll, bits, exports: result.entries, noname: result.noname };
  });
}

module.exports={readPeInfo,inspectPe,extractStrings,fileStrings,getImports,getExports,SUBSYSTEMS};
