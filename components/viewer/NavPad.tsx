"use client";
// On-screen camera pad: hold an arrow to move the view, rotate, zoom, reset; switch whether one
// finger / left mouse drag rotates or moves the view.
import { useRef, useState } from "react";
import type { ViewApi } from "./Scene3D";

/**
 * `tight`: a small 3D view (a phone 320 wide, or a short one): the arrows would lie under the box at the bottom, so
 * they start folded away. `narrow`: beside the "Heat map" button there is room for signs only.
 */
export function NavPad({ api, dragMode, setDragMode, measuring, setMeasuring, full, onFull, tight, narrow }: {
  tight?: boolean;
  narrow?: boolean;
  full?: boolean;
  onFull?: () => void;
  api: ViewApi | null;
  dragMode: "rotate" | "move";
  setDragMode: (m: "rotate" | "move") => void;
  measuring: boolean;
  setMeasuring: (on: boolean) => void;
}) {
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stop = () => { if (timer.current) clearInterval(timer.current); timer.current = null; };
  const hold = (fn: () => void) => ({
    onPointerDown: (e: React.PointerEvent) => { e.preventDefault(); stop(); fn(); timer.current = setInterval(fn, 110); },
    onPointerUp: stop, onPointerLeave: stop, onPointerCancel: stop,
  });
  const [chosen, setOpen] = useState<boolean | null>(null); // null = not touched
  const open = chosen ?? !tight;
  const B = "glass flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-xl text-sm sm:text-base font-semibold text-ink select-none transition-transform active:scale-95 hover:bg-white disabled:opacity-50";
  const disabled = !api;
  return (
    // z-30 keeps the pad above measurement labels drawn on the model
    <div className={`absolute right-2 top-16 flex flex-col items-end gap-1 ${tight ? "z-[31]" : "z-30"} ${full ? "max-sm:top-[124px]" : ""}`} style={{ touchAction: "none" }}>
      <div className="flex gap-1">
        <button className={`${B} w-auto sm:w-auto whitespace-nowrap px-3 text-[11px]`} aria-expanded={open} title={open ? "Hide controls" : "Show controls"} onClick={() => setOpen(!open)}>{open ? "✕" : "🎮"}</button>
        <button className={`${B} w-auto sm:w-auto whitespace-nowrap px-3 text-[11px]`} disabled={disabled} title="What one-finger drag does" aria-label={dragMode === "rotate" ? "One finger rotates" : "One finger moves"}
          onClick={() => setDragMode(dragMode === "rotate" ? "move" : "rotate")}>
          {dragMode === "rotate" ? "↻" : "✥"}{!narrow && (dragMode === "rotate" ? " Rotate" : " Move")}
        </button>
        <button className={`${B} ${measuring ? "!bg-alert-500 !text-white" : ""}`} title="Measure a distance or height" onClick={() => setMeasuring(!measuring)}>📏</button>
        {onFull && <button className={B} title={full ? "Exit full screen" : "Full screen"} onClick={onFull}>{full ? "⤡" : "⛶"}</button>}
      </div>
      {open && <div className="grid grid-cols-3 gap-1" aria-label="Move the view">
        <button className={B} disabled={disabled} title="Rotate left" {...hold(() => api?.rotate(-6))}>⟲</button>
        <button className={B} disabled={disabled} title="Move up" {...hold(() => api?.pan(0, 1))}>▲</button>
        <button className={B} disabled={disabled} title="Rotate right" {...hold(() => api?.rotate(6))}>⟳</button>
        <button className={B} disabled={disabled} title="Move left" {...hold(() => api?.pan(-1, 0))}>◀</button>
        <button className={`${B} text-xs`} disabled={disabled} title="Reset view" onClick={() => api?.reset()}>⌂</button>
        <button className={B} disabled={disabled} title="Move right" {...hold(() => api?.pan(1, 0))}>▶</button>
        <button className={B} disabled={disabled} title="Zoom out" {...hold(() => api?.zoom(1.12))}>−</button>
        <button className={B} disabled={disabled} title="Move down" {...hold(() => api?.pan(0, -1))}>▼</button>
        <button className={B} disabled={disabled} title="Zoom in" {...hold(() => api?.zoom(0.89))}>+</button>
      </div>}
    </div>
  );
}
