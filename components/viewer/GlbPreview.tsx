"use client";
// A small 3D look at one .glb file (rotate with the mouse / finger), with an optional "use this view as the
// picture" button that hands back a PNG of what is on screen.
import { Component, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Canvas } from "@react-three/fiber";
import { Bounds, Center, ContactShadows, OrbitControls, useGLTF } from "@react-three/drei";
import { directLink, fetchFile } from "@/lib/net/fetchFile";

function Model({ url }: { url: string }) {
  const { scene } = useGLTF(url);
  return <Center><primitive object={scene} /></Center>;
}

/** A model that does not load (the file storage is down) leaves a message in the box, not a broken page. */
class ModelError extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onError(); }
  render() { return this.state.failed ? null : this.props.children; }
}

/** A link straight to the file storage is downloaded first (it falls back to the portal by itself), any other is used as it is. */
function useLocalCopy(url: string) {
  const [got, setGot] = useState<{ url: string; src?: string; error?: string } | null>(null);
  useEffect(() => {
    if (!directLink(url)) return;
    const ac = new AbortController();
    let blob: string | null = null;
    fetchFile(url, { cache: true, signal: ac.signal })
      .then((b) => { if (!ac.signal.aborted) setGot({ url, src: (blob = URL.createObjectURL(new Blob([b], { type: "model/gltf-binary" }))) }); })
      .catch((e: Error) => { if (!ac.signal.aborted) setGot({ url, error: e.message }); });
    return () => { ac.abort(); if (blob) URL.revokeObjectURL(blob); };
  }, [url]);
  if (!directLink(url)) return { src: url, error: null };
  return got?.url === url ? { src: got.src ?? null, error: got.error ?? null } : { src: null, error: null };
}

export function GlbPreview({ url, title, onClose, onPicture }: { url: string; title: string; onClose: () => void; onPicture?: (png: string) => void | Promise<void> }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const { src, error } = useLocalCopy(url);
  const [failed, setFailed] = useState(false);
  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-50 flex items-center justify-center bg-ink/60 p-3" onClick={onClose}>
      <div className="w-full max-w-3xl overflow-hidden rounded-2xl bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-2.5">
          <b className="min-w-0 flex-1 truncate text-sm">{title}</b>
          {onPicture && (
            <button type="button" className="btn bg-brand-600 px-3 py-1.5 text-xs text-white" onClick={() => { const c = canvas.current; if (c) void onPicture(c.toDataURL("image/png")); }}>
              📷 Use this view as the picture
            </button>
          )}
          <button type="button" className="btn bg-slate-100 px-3 py-1.5 text-xs" onClick={onClose}>Close</button>
        </div>
        <div className="aspect-[3/2] w-full bg-gradient-to-b from-sky-50 to-slate-100">
          <Canvas camera={{ position: [6, 5, 8], fov: 40 }} gl={{ preserveDrawingBuffer: true, antialias: true }} onCreated={(s) => { canvas.current = s.gl.domElement; }}>
            <hemisphereLight args={["#ffffff", "#9aa4b2", 1.1]} />
            <directionalLight position={[5, 10, 6]} intensity={1.2} />
            <Suspense fallback={null}>
              {src && <ModelError key={src} onError={() => { useGLTF.clear(src); setFailed(true); }}><Bounds fit clip observe margin={1.2}><Model url={src} /></Bounds></ModelError>}
              <ContactShadows position={[0, -0.01, 0]} opacity={0.35} scale={30} blur={2} far={10} />
            </Suspense>
            <OrbitControls makeDefault />
          </Canvas>
        </div>
        <p className="px-4 py-2 text-xs text-muted">{error ? `The model could not be loaded: ${error}` : failed ? "The model could not be loaded. Close this and try again in a minute." : "Drag to turn · scroll or pinch to zoom."}</p>
      </div>
    </div>
  );
}
