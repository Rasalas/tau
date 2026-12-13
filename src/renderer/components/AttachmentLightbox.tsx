import { ArrowDownToLine, ChevronLeft, ChevronRight, Copy, Play, Maximize, Minus, Plus, X } from "lucide-react";
import { useCallback, useRef, useState, type KeyboardEvent, type TouchEvent } from "react";
import { createPortal } from "react-dom";
import { usePlatform } from "../platform-context";
import { useClientEnvironment } from "../client-environment";
import { useWorkspaceFileHistory } from "../touch/use-workspace-file-history";
import type { AttachmentImage } from "./MessageImages";
import { Dialog } from "./ui/Dialog";
import "./attachment-lightbox.css";

const FIT = { scale: 1, x: 50, y: 50, dx: 0, dy: 0 };

function scaled(zoom: typeof FIT, factor: number) {
  const scale = Math.min(6, zoom.scale * factor);
  return scale <= 1 ? FIT : { ...zoom, scale };
}

/** Every image of a message or a draft, one at a time, always on a dark ground; focus returns where it was. */
export function AttachmentLightbox({ images, index: start, origin, onClose }: {
  images: readonly AttachmentImage[];
  index: number;
  /** Where the images come from, e.g. "from your message". */
  origin?: string;
  onClose(): void;
}) {
  const platform = usePlatform();
  const { profile } = useClientEnvironment();
  const close = useWorkspaceFileHistory("image-preview", onClose, profile === "compact");
  const [index, setIndex] = useState(start);
  const [zoom, setZoom] = useState(FIT);
  const [size, setSize] = useState<string>();
  const [swipe, setSwipe] = useState(0);
  const gesture = useRef<{ x: number; y: number; px: number; py: number } | undefined>(undefined);
  const lastTap = useRef(0);
  const fit = () => setZoom(FIT);
  const scaleBy = (factor: number) => setZoom((current) => scaled(current, factor));
  const pinch = useRef<{ distance: number; scale: number } | undefined>(undefined);
  const image = images[index];
  // React's wheel listener is passive. Cancel the browser's page zoom only
  // over the displayed image. A new slide starts its own gesture sequence.
  const zoomTarget = useCallback((element: HTMLImageElement | null) => {
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey) event.preventDefault();
      if (!event.deltaY) return;
      const factor = event.ctrlKey ? Math.exp(Math.max(-0.25, Math.min(0.25, -event.deltaY / 100))) : event.deltaY < 0 ? 1.15 : 1 / 1.15;
      const box = element.getBoundingClientRect();
      const x = box.width ? ((event.clientX - box.left) / box.width) * 100 : 50;
      const y = box.height ? ((event.clientY - box.top) / box.height) * 100 : 50;
      setZoom((current) => scaled(current.scale === 1 ? { ...current, x, y } : current, factor));
    };
    // Safari reports cumulative scale. Touch screens already use the two
    // contact points below, so they must not apply the gesture a second time.
    let previous = 1;
    const gestureZoom = (event: Event) => {
      event.preventDefault();
      if (event.type !== "gesturechange") { previous = 1; return; }
      const scale = (event as Event & { scale?: number }).scale;
      if (!scale || !Number.isFinite(scale) || scale < 0) return;
      const factor = scale / previous;
      previous = scale;
      if (!pinch.current) setZoom((current) => scaled(current, factor));
    };
    const events = ["gesturestart", "gesturechange", "gestureend"];
    element.addEventListener("wheel", wheel, { passive: false });
    for (const name of events) element.addEventListener(name, gestureZoom, { passive: false });
    return () => {
      element.removeEventListener("wheel", wheel);
      for (const name of events) element.removeEventListener(name, gestureZoom);
    };
  }, []);
  if (!image) return null;
  const video = image.kind === "video";
  const count = images.length;
  const name = image.label ?? image.alt;
  const go = (to: number) => {
    pinch.current = undefined;
    setIndex((to + count) % count);
    fit();
    setSwipe(0);
    setSize(undefined);
  };
  const touchDistance = (event: TouchEvent) => {
    const [a, b] = Array.from(event.touches);
    return a && b ? Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) : undefined;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.target as HTMLElement).tagName === "VIDEO") return;
    const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!step || count < 2) return;
    event.preventDefault();
    go(index + step);
  };
  const nav = count > 1;

  return createPortal(
    <Dialog historyManaged label={image.label ?? (video ? "Video preview" : "Image preview")} className="attachment-lightbox" onClose={close}>
      <div className="lightbox-body" onKeyDown={onKeyDown}>
        <header className="lightbox-head">
          <strong>{name}</strong>
          <span>{[nav ? `${String(index + 1)} of ${String(count)}` : "", size, origin].filter(Boolean).join(" · ")}</span>
          {!video ? <div className="lightbox-zoom-controls">
            <button type="button" className="lightbox-action" aria-label="Zoom out" title="Zoom out" disabled={zoom.scale <= 1} onClick={() => scaleBy(1 / 1.25)}><Minus size={16} /></button>
            <span className="lightbox-zoom-value">{Math.round(zoom.scale * 100)}%</span>
            <button type="button" className="lightbox-action" aria-label="Zoom in" title="Zoom in" disabled={zoom.scale >= 6} onClick={() => scaleBy(1.25)}><Plus size={16} /></button>
          </div> : null}
          {!video && platform.clipboard.writeImage ? (
            <button type="button" className="lightbox-action lightbox-copy" aria-label="Copy image" title="Copy image" onClick={() => void platform.clipboard.writeImage?.(image.src)}><Copy size={16} /></button>
          ) : null}
          <a className="lightbox-action" aria-label="Save media" title="Save media" href={image.src} download={name}><ArrowDownToLine size={16} /></a>
          {zoom.scale > 1 ? <button type="button" className="lightbox-action" aria-label="Fit" title="Fit to window" onClick={fit}><Maximize size={16} /></button> : null}
          <button type="button" className="lightbox-close" aria-label="Close preview" autoFocus onClick={close}><X size={20} /></button>
        </header>
        <div className="lightbox-stage" onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
          {video ? <video key={image.key} src={image.src} controls playsInline preload="metadata" aria-label={image.alt} /> : <img
            key={image.key}
            src={image.src}
            alt={image.alt}
            draggable={false}
            style={{ ...(zoom.scale > 1 ? { transform: `${zoom.dx || zoom.dy ? `translate(${zoom.dx}px, ${zoom.dy}px) ` : ""}scale(${zoom.scale})`, transformOrigin: `${zoom.x}% ${zoom.y}%`, cursor: "grab" } : swipe ? { transform: `translateY(${swipe}px)`, opacity: Math.max(.25, 1 - swipe / 400) } : {}) }}
            onDoubleClick={() => { if (profile === "compact") return; if (zoom.scale > 1) fit(); else setZoom({ ...FIT, scale: 2.5 }); }}
            onPointerDown={(event) => {
              if (event.pointerType !== "mouse" || zoom.scale <= 1) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              gesture.current = { x: event.clientX, y: event.clientY, px: zoom.dx, py: zoom.dy };
            }}
            onPointerMove={(event) => {
              if (event.pointerType !== "mouse" || !gesture.current || !event.buttons) return;
              setZoom({ ...zoom, dx: gesture.current.px + event.clientX - gesture.current.x, dy: gesture.current.py + event.clientY - gesture.current.y });
            }}
            onPointerUp={(event) => { if (event.pointerType === "mouse") gesture.current = undefined; }}
            onLoad={(event) => setSize(`${String(event.currentTarget.naturalWidth)}×${String(event.currentTarget.naturalHeight)}`)}
            ref={zoomTarget}
            onTouchStart={(event) => {
              const distance = touchDistance(event);
              if (distance) { pinch.current = { distance, scale: zoom.scale }; gesture.current = undefined; }
              else if (event.touches[0]) { const touch = event.touches[0]; gesture.current = { x: touch.clientX, y: touch.clientY, px: zoom.dx, py: zoom.dy }; }
            }}
            onTouchMove={(event) => {
              const distance = touchDistance(event);
              if (!distance || !pinch.current) {
                const touch = event.touches[0], began = gesture.current;
                if (touch && began) {
                  if (zoom.scale > 1) setZoom({ ...zoom, dx: began.px + touch.clientX - began.x, dy: began.py + touch.clientY - began.y });
                  else setSwipe(Math.max(0, touch.clientY - began.y));
                }
                return;
              }
              const scale = Math.min(6, Math.max(1, pinch.current.scale * distance / pinch.current.distance));
              setZoom({ ...FIT, scale });
            }}
            onTouchEnd={(event) => {
              const touch = event.changedTouches[0], began = gesture.current;
              if (touch && began && !pinch.current) {
                const dx = touch.clientX - began.x, dy = touch.clientY - began.y;
                if (zoom.scale === 1 && dy > 90 && dy > Math.abs(dx)) close();
                else if (zoom.scale === 1 && Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) && nav) go(index + (dx < 0 ? 1 : -1));
                else if (Math.abs(dx) < 12 && Math.abs(dy) < 12) {
                  const now = Date.now();
                  if (now - lastTap.current < 300) { if (zoom.scale > 1) fit(); else setZoom({ ...FIT, scale: 2.5 }); lastTap.current = 0; }
                  else lastTap.current = now;
                }
              }
              gesture.current = undefined; pinch.current = undefined; setSwipe(0);
            }}
            onTouchCancel={() => { pinch.current = undefined; gesture.current = undefined; setSwipe(0); }}
          />}
          {nav ? <>
            <button type="button" className="lightbox-nav" aria-label="Previous media" onClick={() => go(index - 1)}><ChevronLeft size={18} /></button>
            <button type="button" className="lightbox-nav next" aria-label="Next media" onClick={() => go(index + 1)}><ChevronRight size={18} /></button>
          </> : null}
        </div>
        <footer className="lightbox-foot">
          {nav ? images.map((entry, position) => (
            <button key={entry.key} type="button" className="lightbox-thumb" aria-label={`${entry.kind === "video" ? "Video" : "Image"} ${String(position + 1)}`} aria-current={position === index || undefined} onClick={() => go(position)}>
              {entry.kind === "video" ? <Play size={18} /> : <img src={entry.src} alt="" />}
            </button>
          )) : null}
          <span>{video ? (profile === "compact" ? "Tap outside to close" : "⎋ close") : profile === "compact" ? "Double-tap to zoom · swipe down to close" : `${nav ? "← → · " : ""}scroll to zoom · ⎋ close`}</span>
        </footer>
      </div>
    </Dialog>,
    document.body,
  );
}
