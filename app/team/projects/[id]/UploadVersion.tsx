"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { uploadFile, uploadText } from "@/lib/net/uploadFile";

/** Upload a revised SketchUp export as the next version (chunked, like the first upload). */
export function UploadVersion({ projectId, label = "Upload revised model" }: { projectId: string; label?: string }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [notes, setNotes] = useState("");
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    if (!file) return;
    setError(null);
    try {
      const up = await uploadFile(file, (x) => setProgress(uploadText(x)));
      const start = { id: up.uploadId };
      const n = up.chunks;
      setProgress("Saving…");
      const r = await fetch(`/api/team/projects/${projectId}/versions`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ uploadId: start.id, chunks: n, filename: file.name, changeNotes: notes || undefined }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Failed (${r.status})`);
      setFile(null); setNotes(""); setProgress(null);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setProgress(null);
    }
  }

  return (
    <div className="space-y-2">
      <input type="file" accept=".glb,.dae,.zip" className="block w-full text-xs file:mr-2 file:rounded-lg file:border-0 file:bg-brand-50 file:px-3 file:py-1.5 file:font-semibold file:text-brand-700"
        onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      {file && <input className="input text-xs" placeholder="What changed? (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} />}
      <button className="btn-secondary w-full" disabled={!file || !!progress} onClick={send} data-upload-version>{progress ? "Uploading…" : label}</button>
      {progress && <p className="text-xs text-slate-600 num" data-upload-progress>{progress}</p>}
      {error && <p className="text-xs text-red-600">{error}{/^Upload stopped/.test(error) && <> <a href="/team/network" target="_blank" className="font-semibold underline">Test this computer&apos;s connection</a></>}</p>}
    </div>
  );
}
