"use strict";
const fs=require("fs");
const SUBSYSTEMS={1:"Native",2:"Windows GUI",3:"Windows CUI",7:"POSIX CUI"};

function readPeInfo(file){
  const info={is_pe:false,bits:null,subsystem:null,size:null,machine:null};
  try{
    info.size=fs.statSync(file).size;
    const fd=fs.openSync(file,"r");
    const head=Buffer.alloc(1024);
    fs.readSync(fd,head,0,1024,0);
    if(head.length<0x40||head.toString("latin1",0,2)!=="MZ"){ try{fs.closeSync(fd);}catch(e){} return info; }
    const e_lfanew=head.readUInt32LE(0x3C);
    let data;
    if(e_lfanew+256<=head.length){ data=head; }
    else{
      const tail=Buffer.alloc(e_lfanew+256);
      fs.readSync(fd,tail,0,e_lfanew+256,e_lfanew);
      data=Buffer.concat([head.slice(0,e_lfanew),tail]);
    }
    try{fs.closeSync(fd);}catch(e){}
    if(data.toString("latin1",e_lfanew,e_lfanew+4)!=="PE\0\0") return info;
    const off=e_lfanew+4;
    const machine=data.readUInt16LE(off);
    info.is_pe=true; info.machine="0x"+machine.toString(16);
    if(machine===0x8664) info.bits=64; else if(machine===0x14c) info.bits=32;
    const opt=off+20, magic=data.readUInt16LE(opt); let sub=null;
    if(magic===0x20b) sub=data.readUInt16LE(opt+0x5c);
    else if(magic===0x10b) sub=data.readUInt16LE(opt+0x2c);
    info.subsystem=sub!=null?(SUBSYSTEMS[sub]||String(sub)):null;
  }catch(e){ info.error=String(e); }
  return info;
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

async function getImports(file){
  let PE;
  try { PE=require("pe-library"); } catch(e){ return [null,"pe-library not installed (npm i pe-library)"]; }
  try{
    // pe-library v2 API: NtExecutable.from(bin) -> getSectionByEntry(ImageDirectoryEntry.Import) -> IMAGE_IMPORT_DESCRIPTOR array
    const b=fs.readFileSync(file);
    const exe=PE.NtExecutable.from(b);
    const sec=exe.getSectionByEntry(PE.Format.ImageDirectoryEntry.Import);
    const names=[];
    if(sec&&sec.data){
      const view=new DataView(sec.data,0,sec.data.byteLength);
      const sections=exe.getAllSections();
      const rvaToName=(rva)=>{
        const s=sections.find(s=>rva>=s.info.virtualAddress&&rva<s.info.virtualAddress+s.info.virtualSize);
        if(!s) return null;
        const off=s.info.pointerToRawData+(rva-s.info.virtualAddress);
        let e=off; while(e<b.length&&b[e]!==0) e++;
        return b.toString("utf8",off,e);
      };
      const count=Math.floor(sec.data.byteLength/16);
      const seen=new Set();
      for(let i=0;i<count;i++){
        const o=i*16;
        const nameRva=view.getUint32(o+12,true);
        const n=rvaToName(nameRva);
        if(n&&n&&!seen.has(n)){ seen.add(n); names.push(n); }
      }
    }
    return [names,null];
  }catch(e){ return [null,String(e)]; }
}


/**
 * Parse the export table of a PE file without external dependencies.
 * Returns { dll, bits, exports:[{name, ordinal, forwarder}], noname:[ordinal] }.
 */
function getExports(file){
  const b=fs.readFileSync(file);
  if(b.length<0x40||b.toString("latin1",0,2)!=="MZ") throw new Error("not a PE file: "+file);
  const lf=b.readUInt32LE(0x3C);
  if(lf+24>b.length||b.toString("latin1",lf,lf+4)!=="PE\0\0") throw new Error("bad PE signature: "+file);
  const coff=lf+4, nsec=b.readUInt16LE(coff+2), optSize=b.readUInt16LE(coff+16), opt=coff+20;
  const magic=b.readUInt16LE(opt), pe32p=magic===0x20b;
  if(magic!==0x10b&&!pe32p) throw new Error("unknown optional header magic 0x"+magic.toString(16));
  const machine=b.readUInt16LE(coff);
  const bits=machine===0x8664||machine===0xAA64?64:(machine===0x14c?32:null);
  const nDirs=b.readUInt32LE(opt+(pe32p?108:92));
  const dd=opt+(pe32p?112:96);
  const res={ dll:null, bits, exports:[], noname:[] };
  if(nDirs<1) return res;
  const expRva=b.readUInt32LE(dd), expSize=b.readUInt32LE(dd+4);
  if(!expRva) return res;
  const secs=[];
  for(let i=0,o=opt+optSize;i<nsec;i++,o+=40){
    secs.push({ va:b.readUInt32LE(o+12), vsize:Math.max(b.readUInt32LE(o+8),b.readUInt32LE(o+16)), raw:b.readUInt32LE(o+20) });
  }
  const off=rva=>{ for(const s of secs){ if(rva>=s.va&&rva<s.va+s.vsize) return rva-s.va+s.raw; } throw new Error("RVA 0x"+rva.toString(16)+" not in any section"); };
  const cstr=rva=>{ const o=off(rva); let e=o; while(e<b.length&&b[e]!==0) e++; return b.toString("latin1",o,e); };
  const ed=off(expRva);
  res.dll=cstr(b.readUInt32LE(ed+12));
  const base=b.readUInt32LE(ed+16), nFn=b.readUInt32LE(ed+20), nNames=b.readUInt32LE(ed+24);
  const aFn=off(b.readUInt32LE(ed+28)), aNames=nNames?off(b.readUInt32LE(ed+32)):0, aOrd=nNames?off(b.readUInt32LE(ed+36)):0;
  const named=new Set();
  for(let i=0;i<nNames;i++){
    const name=cstr(b.readUInt32LE(aNames+i*4));
    const idx=b.readUInt16LE(aOrd+i*2);
    const fr=b.readUInt32LE(aFn+idx*4);
    named.add(idx);
    const fwd=(fr>=expRva&&fr<expRva+expSize)?cstr(fr):null;
    res.exports.push({ name, ordinal:base+idx, forwarder:fwd });
  }
  for(let i=0;i<nFn;i++){ if(!named.has(i)&&b.readUInt32LE(aFn+i*4)) res.noname.push(base+i); }
  return res;
}

module.exports={readPeInfo,extractStrings,fileStrings,getImports,getExports,SUBSYSTEMS};
