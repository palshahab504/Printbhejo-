import React, { useEffect, useMemo, useRef, useState } from "react";
import { PDFDocument, degrees } from "pdf-lib";
import { X, RotateCw, Crop, Printer, RotateCcw, Sun, Contrast, Palette } from "lucide-react";

const isPdf = file => file.fileType === "application/pdf" || file.fileName?.toLowerCase().endsWith(".pdf");

export default function ReceivedFileEditor({ file, onClose, onError }) {
  const pdf = isPdf(file);
  const [rotation, setRotation] = useState(0);
  const [crop, setCrop] = useState({ x: 0, y: 0, w: 100, h: 100 });
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [mono, setMono] = useState(false);
  const [paper, setPaper] = useState("A4");
  const [orientation, setOrientation] = useState("portrait");
  
  const [preparedUrl, setPreparedUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [cropDrag, setCropDrag] = useState(null);
  const cropPointerRef = useRef(null);
  const sourceUrl = useMemo(() => URL.createObjectURL(file.blob), [file.blob]);
  useEffect(() => () => URL.revokeObjectURL(sourceUrl), [sourceUrl]);
  useEffect(() => () => { if (preparedUrl) URL.revokeObjectURL(preparedUrl); }, [preparedUrl]);

  const setCropValue = (key, value) => setCrop(old => {
    const next = { ...old, [key]: Number(value) };
    if (key === "x") next.w = Math.min(next.w, 100 - next.x);
    if (key === "y") next.h = Math.min(next.h, 100 - next.y);
    if (key === "w") next.w = Math.max(5, Math.min(100 - next.x, next.w));
    if (key === "h") next.h = Math.max(5, Math.min(100 - next.y, next.h));
    return next;
  });

  function beginCropPointer(e) {
    if (pdf) return;
    e.preventDefault();
    e.stopPropagation();
    const bounds = e.currentTarget.parentElement.getBoundingClientRect();
    const handle = e.target.closest("[data-crop-handle]")?.dataset.cropHandle || "move";
    cropPointerRef.current = { pointerId: e.pointerId, handle, startX: e.clientX, startY: e.clientY, bounds, initial: { ...crop } };
    e.currentTarget.setPointerCapture(e.pointerId);
    setCropDrag(handle);
  }
  function moveCropPointer(e) {
    const drag = cropPointerRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = (e.clientX - drag.startX) / drag.bounds.width * 100;
    const dy = (e.clientY - drag.startY) / drag.bounds.height * 100;
    const c = drag.initial;
    let { x, y, w, h } = c;
    if (drag.handle === "move") {
      x = Math.max(0, Math.min(100 - w, c.x + dx));
      y = Math.max(0, Math.min(100 - h, c.y + dy));
    } else {
      if (drag.handle.includes("w")) { const right = c.x + c.w; x = Math.max(0, Math.min(right - 8, c.x + dx)); w = right - x; }
      if (drag.handle.includes("e")) w = Math.max(8, Math.min(100 - c.x, c.w + dx));
      if (drag.handle.includes("n")) { const bottom = c.y + c.h; y = Math.max(0, Math.min(bottom - 8, c.y + dy)); h = bottom - y; }
      if (drag.handle.includes("s")) h = Math.max(8, Math.min(100 - c.y, c.h + dy));
    }
    setCrop({ x, y, w, h });
  }
  function endCropPointer(e) {
    if (cropPointerRef.current?.pointerId !== e.pointerId) return;
    cropPointerRef.current = null;
    setCropDrag(null);
  }

  async function makeImageBlob() {
    const image = new Image();
    image.src = sourceUrl;
    await image.decode();
    const radians = ((rotation % 360) * Math.PI) / 180;
    const sw = Math.max(1, Math.round(image.naturalWidth * crop.w / 100));
    const sh = Math.max(1, Math.round(image.naturalHeight * crop.h / 100));
    const sx = Math.round(image.naturalWidth * crop.x / 100);
    const sy = Math.round(image.naturalHeight * crop.y / 100);
    const angle = ((rotation % 360) * Math.PI) / 180;
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(Math.abs(sw * Math.cos(angle)) + Math.abs(sh * Math.sin(angle)));
    canvas.height = Math.ceil(Math.abs(sw * Math.sin(angle)) + Math.abs(sh * Math.cos(angle)));
    const ctx = canvas.getContext("2d");
    ctx.filter = `brightness(${brightness}%) contrast(${contrast}%) ${mono ? "grayscale(1)" : ""}`;
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(radians);
    ctx.drawImage(image, sx, sy, sw, sh, -sw / 2, -sh / 2, sw, sh);
    return await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Could not prepare image for printing.")), "image/jpeg", 0.96));
  }

  async function makePdfBlob() {
    const bytes = await file.blob.arrayBuffer();
    const doc = await PDFDocument.load(bytes);
    for (const page of doc.getPages()) {
      const { width, height } = page.getSize();
      const x = width * crop.x / 100;
      const w = width * crop.w / 100;
      const h = height * crop.h / 100;
      const y = height * (100 - crop.y - crop.h) / 100;
      page.setCropBox(x, y, w, h);
      if (rotation) page.setRotation(degrees(((page.getRotation().angle + rotation) % 360 + 360) % 360));
    }
    return new Blob([await doc.save()], { type: "application/pdf" });
  }

  async function prepareAndPrint() {
    setBusy(true);
    try {
      const blob = pdf ? await makePdfBlob() : await makeImageBlob();
      const url = URL.createObjectURL(blob);
      setPreparedUrl(old => { if (old) URL.revokeObjectURL(old); return url; });
      const w = window.open("", "_blank");
      if (!w) throw new Error("Print preview open karne ke liye pop-ups allow karein.");
      const size = paper === "A4" ? (orientation === "landscape" ? "A4 landscape" : "A4 portrait") : paper === "Letter" ? (orientation === "landscape" ? "Letter landscape" : "Letter portrait") : "auto";
      const imageFilter = !pdf && mono ? "grayscale(1)" : "none";
      const body = pdf
        ? `<iframe src="${url}" style="width:100%;height:100%;border:0" onload="this.contentWindow.focus();this.contentWindow.print()"></iframe>`
        : `<img src="${url}" style="max-width:100%;max-height:100%;object-fit:contain;filter:${imageFilter}" onload="window.print()">`;
      w.document.write(`<!doctype html><html><head><title>PrintBhejo - ${file.fileName}</title><style>@page{size:${size};margin:8mm}html,body{margin:0;width:100%;height:100%;font-family:Arial}body{display:flex;align-items:center;justify-content:center}img{display:block}iframe{width:100%;height:100%}</style></head><body>${body}</body></html>`);
      w.document.close();
      w.onafterprint = () => { try { w.close(); } catch {} };
    } catch (e) {
      onError?.(e);
    } finally {
      setBusy(false);
    }
  }

  return <div className="received-editor-overlay" role="dialog" aria-modal="true" aria-label="Edit received file">
    <section className="received-editor-panel">
      <header className="received-editor-head"><div><strong>Edit &amp; Print</strong><span>{file.fileName}</span></div><button type="button" onClick={onClose} aria-label="Close editor"><X/></button></header>
      <div className="received-editor-preview">
        {pdf ? <iframe title="PDF preview" src={sourceUrl}/> : <div className="received-crop-wrap">
          <img src={sourceUrl} alt="Received file preview" draggable="false" style={{transform:`rotate(${rotation}deg)`,filter:`brightness(${brightness}%) contrast(${contrast}%) ${mono ? "grayscale(1)" : ""}`}}/>
          <div className={`received-crop-selection ${cropDrag ? "is-dragging" : ""}`} style={{left:`${crop.x}%`,top:`${crop.y}%`,width:`${crop.w}%`,height:`${crop.h}%`}} onPointerDown={beginCropPointer} onPointerMove={moveCropPointer} onPointerUp={endCropPointer} onPointerCancel={endCropPointer}>
            <span className="crop-grid crop-grid-v1"/><span className="crop-grid crop-grid-v2"/><span className="crop-grid crop-grid-h1"/><span className="crop-grid crop-grid-h2"/>
            {["nw","n","ne","e","se","s","sw","w"].map(h=><i key={h} data-crop-handle={h} className={`crop-handle crop-handle-${h}`}/>)}
          </div>
        </div>}
      </div>
      {!pdf && <div className="received-crop-help"><Crop size={15}/> Crop box ko finger/mouse se move karein; corners ya edges drag karke size badlein. <button type="button" onClick={()=>setCrop({x:0,y:0,w:100,h:100})}>Reset crop</button></div>}
      <div className="received-editor-controls">
        {pdf && <><div className="received-editor-control-row"><label>Crop left <b>{crop.x}%</b><input type="range" min="0" max="90" value={crop.x} onChange={e=>setCropValue("x",e.target.value)}/></label><label>Crop top <b>{crop.y}%</b><input type="range" min="0" max="90" value={crop.y} onChange={e=>setCropValue("y",e.target.value)}/></label></div>
        <div className="received-editor-control-row"><label>Crop width <b>{crop.w}%</b><input type="range" min="10" max={100-crop.x} value={crop.w} onChange={e=>setCropValue("w",e.target.value)}/></label><label>Crop height <b>{crop.h}%</b><input type="range" min="10" max={100-crop.y} value={crop.h} onChange={e=>setCropValue("h",e.target.value)}/></label></div></>}
        {!pdf && <><label className="received-editor-range">Brightness <b>{brightness}%</b><input type="range" min="50" max="160" value={brightness} onChange={e=>setBrightness(Number(e.target.value))}/></label><label className="received-editor-range">Contrast <b>{contrast}%</b><input type="range" min="50" max="180" value={contrast} onChange={e=>setContrast(Number(e.target.value))}/></label><label className="received-editor-check"><input type="checkbox" checked={mono} onChange={e=>setMono(e.target.checked)}/> Black &amp; White</label></>}
        <div className="received-editor-control-row"><label>Paper size<select value={paper} onChange={e=>setPaper(e.target.value)}><option>A4</option><option>Letter</option><option>Original</option></select></label><label>Orientation<select value={orientation} onChange={e=>setOrientation(e.target.value)}><option value="portrait">Portrait</option><option value="landscape">Landscape</option></select></label></div>
        <div className="received-editor-control-row"><div className="received-editor-copy-note">Copies: print dialog mein select karein</div><div className="received-editor-buttons"><button type="button" onClick={()=>setRotation(r=>(r+270)%360)}><RotateCcw size={16}/> Rotate left</button><button type="button" onClick={()=>setRotation(r=>(r+90)%360)}><RotateCw size={16}/> Rotate right</button><button type="button" onClick={()=>{setCrop({x:0,y:0,w:100,h:100});setRotation(0);setBrightness(100);setContrast(100);setMono(false)}}>Reset edits</button></div></div>
      </div>
      <footer className="received-editor-footer"><small>Original received file safe rahegi. Print dialog mein printer aur copies confirm karein.</small><button className="primary" type="button" disabled={busy} onClick={prepareAndPrint}><Printer size={17}/>{busy?"Preparing…":"Preview & Print"}</button></footer>
    </section>
  </div>;
}
