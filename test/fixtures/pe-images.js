"use strict";

// Metadata-only PE images for parser tests. No executable instructions are present.
function makePeImage(bits = 64) {
  if (bits !== 32 && bits !== 64) throw new Error("expected PE32 or PE32+");

  const image = Buffer.alloc(0x800);
  const pe = 0x80;
  const coff = pe + 4;
  const optional = coff + 20;
  const optionalSize = bits === 64 ? 240 : 224;
  const directories = optional + (bits === 64 ? 112 : 96);
  const section = optional + optionalSize;
  const sectionRaw = 0x200;
  const sectionRva = 0x1000;
  const rva = offset => sectionRva + offset - sectionRaw;

  image.write("MZ", 0, "ascii");
  image.writeUInt32LE(pe, 0x3c);
  image.write("PE\0\0", pe, "ascii");
  image.writeUInt16LE(bits === 64 ? 0x8664 : 0x14c, coff);
  image.writeUInt16LE(1, coff + 2);
  image.writeUInt16LE(optionalSize, coff + 16);
  image.writeUInt16LE(bits === 64 ? 0x20b : 0x10b, optional);
  image.writeUInt32LE(0x1000, optional + 32); // Section alignment
  image.writeUInt32LE(0x200, optional + 36); // File alignment
  image.writeUInt32LE(0x2000, optional + 56); // Image size
  image.writeUInt32LE(sectionRaw, optional + 60); // Headers size
  image.writeUInt16LE(3, optional + 68); // Windows CUI
  image.writeUInt32LE(16, directories - 4);

  image.write(".rdata", section, "ascii");
  image.writeUInt32LE(image.length - sectionRaw, section + 8);
  image.writeUInt32LE(sectionRva, section + 12);
  image.writeUInt32LE(image.length - sectionRaw, section + 16);
  image.writeUInt32LE(sectionRaw, section + 20);

  const exports = 0x220;
  image.writeUInt32LE(rva(exports), directories);
  image.writeUInt32LE(0xa0, directories + 4);
  image.writeUInt32LE(rva(0x280), exports + 12);
  image.writeUInt32LE(7, exports + 16); // Ordinal base
  image.writeUInt32LE(2, exports + 20); // Number of function RVAs
  image.writeUInt32LE(1, exports + 24); // Number of named exports
  image.writeUInt32LE(rva(0x250), exports + 28);
  image.writeUInt32LE(rva(0x258), exports + 32);
  image.writeUInt32LE(rva(0x25c), exports + 36);
  image.writeUInt32LE(rva(0x5f0), 0x250);
  image.writeUInt32LE(rva(0x5f8), 0x254);
  image.writeUInt32LE(rva(0x290), 0x258);
  image.write("fixture.dll", 0x280, "ascii");
  image.write("fixture_export", 0x290, "ascii");

  const imports = 0x300;
  image.writeUInt32LE(rva(imports), directories + 8);
  image.writeUInt32LE(60, directories + 12); // Two descriptors and the null terminator
  image.writeUInt32LE(rva(0x370), imports);
  image.writeUInt32LE(rva(0x3c0), imports + 12);
  image.writeUInt32LE(rva(0x460), imports + 16);
  // The second module has no lookup table and uses FirstThunk as its lookup.
  image.writeUInt32LE(rva(0x3e0), imports + 20 + 12);
  image.writeUInt32LE(rva(0x4a0), imports + 20 + 16);
  image.write("fixture_first.dll", 0x3c0, "ascii");
  image.write("fixture_second.dll", 0x3e0, "ascii");
  image.write("fixture_open", 0x422, "ascii"); // Skip the two-byte hint
  image.write("fixture_second", 0x442, "ascii");

  const thunkSize = bits / 8;
  const ordinalFlag = 1n << BigInt(bits - 1);
  function writeThunk(entry, offset) {
    if (bits === 64) image.writeBigUInt64LE(BigInt(entry), offset);
    else image.writeUInt32LE(Number(entry), offset);
  }

  for (const offset of [0x370, 0x460]) {
    writeThunk(rva(0x420), offset);
    writeThunk(ordinalFlag | 17n, offset + thunkSize);
  }
  writeThunk(rva(0x440), 0x4a0);
  return image;
}

function makeTruncatedPeImage(bits = 64) {
  return makePeImage(bits).subarray(0, 0x30a);
}

module.exports = { makePeImage, makeTruncatedPeImage };
