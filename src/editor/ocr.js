"use strict";

function region(a,b,w,h,width,height) {
  const scale=(n,size,max)=>Math.round(Math.max(0,Math.min(size,n))*max/size);
  const x=scale(a[0],w,width), y=scale(a[1],h,height);
  const r=scale(b[0],w,width), s=scale(b[1],h,height);
  return [Math.min(x,r),Math.min(y,s),Math.abs(x-r),Math.abs(y-s)];
}

function capture(io) {
  let stopped=false, stream, worker, timer, busy=false, previous;
  const release=s=>s?.getTracks().forEach(t=>t.stop());
  function stop() {
    if(stopped) return;
    stopped=true;
    clearInterval(timer);
    release(stream);
    worker?.terminate();
    io.closed?.();
  }
  function fail(err) {
    if(stopped) return;
    stop();
    io.fail(err);
  }
  async function tick() {
    if(stopped || busy) return;
    busy=true;
    try {
      const {pixels,image}=io.frame();
      if(previous && pixels.every((v,i)=>v===previous[i])) return;
      previous=pixels;
      const result=await worker.recognize(image);
      if(!stopped) io.push(result.data.text);
    } catch(err) { fail(err); }
    finally { busy=false; }
  }
  return {
    stop,
    async open() {
      try {
        stream=await io.share();
        if(stopped) return release(stream);
        const track=stream.getVideoTracks()[0];
        if(track.getSettings().displaySurface!=="window") throw Error("Chỉ chọn một cửa sổ game.");
        track.onended=stop;
        await io.preview(stream,stop);
      } catch(err) { fail(err); }
    },
    async start() {
      try {
        worker=await io.worker(fail);
        if(stopped) return worker.terminate();
        timer=io.schedule(tick);
      } catch(err) { fail(err); }
    }
  };
}

if(typeof module!=="undefined") module.exports={capture,region};
else (() => {
  const $=id=>document.getElementById(id);
  $("live-sources").insertAdjacentHTML("beforeend", `
    <div class="toolbar">
      <button id="ocr-share" type="button">Chọn cửa sổ game</button>
      <button id="ocr-start" type="button" disabled>Bắt đầu OCR</button>
      <button id="ocr-stop" type="button" disabled>Dừng</button>
      <span role="status" id="ocr-status">Nhận dạng ngay trên máy. Chỉ chia sẻ cửa sổ game.</span>
    </div>
    <canvas hidden id="ocr-preview" style="max-width:100%;max-height:45vh;touch-action:none;cursor:crosshair"></canvas>`);
  const share=$("ocr-share"),start=$("ocr-start"),stop=$("ocr-stop"),status=$("ocr-status");
  const preview=$("ocr-preview"),ctx=preview.getContext("2d");
  const crop=document.createElement("canvas"),out=crop.getContext("2d",{willReadFrequently:true});
  let current;
  const close=()=>current?.stop();
  stop.onclick=close;
  $("live").addEventListener("live-stop",close);
  window.addEventListener("pagehide",close);
  share.onclick=()=>{
    const video=document.createElement("video");
    video.muted=true;
    let anchor,box;
    share.disabled=true;
    stop.disabled=false;
    status.textContent="Hãy chọn cửa sổ game trong hộp thoại chia sẻ.";
    const session=current=capture({
      share:()=>navigator.mediaDevices.getDisplayMedia({video:{displaySurface:"window"},audio:false}),
      async preview(stream,end) {
        video.srcObject=stream;
        await video.play();
        if(current!==session) return;
        preview.width=video.videoWidth;
        preview.height=video.videoHeight;
        video.onresize=()=>{
          if(video.videoWidth!==preview.width || video.videoHeight!==preview.height) end();
        };
        preview.hidden=false;
        const redraw=()=>ctx.drawImage(video,0,0);
        redraw();
        status.textContent="Kéo chuột khoanh vùng thoại rồi bấm Bắt đầu OCR.";
        preview.onpointerdown=e=>{
          preview.setPointerCapture(e.pointerId);
          anchor=[e.offsetX,e.offsetY];
          box=null;
          start.disabled=true;
          redraw();
        };
        preview.onpointermove=e=>{
          if(!anchor) return;
          box=region(anchor,[e.offsetX,e.offsetY],preview.clientWidth,preview.clientHeight,preview.width,preview.height);
          redraw();
          ctx.strokeStyle="#00b894";
          ctx.lineWidth=4;
          ctx.strokeRect(...box);
        };
        preview.onpointerup=e=>{
          preview.onpointermove(e);
          anchor=null;
          start.disabled=!box || box[2]<4 || box[3]<4;
        };
      },
      async worker(fail) {
        const base=location.origin+"/ocr/";
        return Tesseract.createWorker(["vie","eng"],1,{
          workerPath:base+"worker.min.js",workerBlobURL:false,
          corePath:base+"tesseract-core-lstm.wasm.js",langPath:base.slice(0,-1),
          cacheMethod:"none",errorHandler:fail
        });
      },
      schedule(tick) {
        status.textContent="Đang đọc vùng thoại mỗi giây.";
        return setInterval(tick,1000);
      },
      frame() {
        if(video.videoWidth!==preview.width || video.videoHeight!==preview.height) throw Error("Kích thước cửa sổ đã đổi.");
        out.drawImage(video,...box,0,0,crop.width,crop.height);
        return {pixels:out.getImageData(0,0,crop.width,crop.height).data,image:crop};
      },
      push:text=>window.naLive.push(text),
      closed() {
        current=null;
        video.onresize=null;
        video.srcObject=null;
        preview.hidden=true;
        preview.width=crop.width=0;
        preview.onpointerdown=preview.onpointermove=preview.onpointerup=start.onclick=null;
        share.disabled=false;
        start.disabled=stop.disabled=true;
        status.textContent="Đã dừng chia sẻ. Chọn lại cửa sổ để tiếp tục.";
      },
      fail(err) {
        status.textContent=(err?.message || "Không mở được OCR.")+" Bạn có thể nhập lời thoại để tìm.";
      }
    });
    start.onclick=()=>{
      start.disabled=true;
      preview.hidden=true;
      crop.width=box[2];
      crop.height=box[3];
      status.textContent="Đang tải bộ nhận dạng cục bộ…";
      session.start();
    };
    session.open();
  };
})();
