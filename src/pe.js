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
    const {header}=await PE.parseFile(file,{imports:true});
    const names=[];
    for(const dll of header.imports||[]){
      for(const imp of dll.entries||[]){ if(imp.name) names.push(imp.name); }
    }
    return [names,null];
  }catch(e){ return [null,String(e)]; }
}

module.exports={readPeInfo,extractStrings,fileStrings,getImports,SUBSYSTEMS};
