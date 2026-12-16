"use client";
// What draws the 3D in this browser. On many office Windows PCs the browser's "hardware acceleration" is off or the
// graphics driver is blocked: the 3D is then drawn by the processor ("SwiftShader" / "Microsoft Basic Render
// Driver"), many times slower — the same model that opens at once on a Mac can take minutes there.

export interface GpuInfo {
  webgl: boolean;
  renderer: string;
  /** Drawn by the processor, not the graphics card. */
  software: boolean;
  maxTexture: number;
}

let memo: GpuInfo | null = null;

export function gpuInfo(): GpuInfo {
  if (memo) return memo;
  let info: GpuInfo = { webgl: false, renderer: "", software: false, maxTexture: 0 };
  try {
    const c = document.createElement("canvas");
    const gl = (c.getContext("webgl2") ?? c.getContext("webgl")) as WebGLRenderingContext | null;
    if (gl) {
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      const renderer = String((ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || "");
      info = {
        webgl: true,
        renderer: renderer.slice(0, 200),
        software: /swiftshader|basic render|llvmpipe|softpipe|software|microsoft basic/i.test(renderer),
        maxTexture: Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0,
      };
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch { /* no WebGL */ }
  memo = info;
  return info;
}

/** Short browser + system label for the load log, e.g. "Chrome 131 · Windows". */
export function browserLabel(ua = typeof navigator !== "undefined" ? navigator.userAgent : "") {
  const b = /Edg\/(\d+)/.exec(ua) ? `Edge ${/Edg\/(\d+)/.exec(ua)![1]}`
    : /Firefox\/(\d+)/.exec(ua) ? `Firefox ${/Firefox\/(\d+)/.exec(ua)![1]}`
    : /Chrome\/(\d+)/.exec(ua) ? `Chrome ${/Chrome\/(\d+)/.exec(ua)![1]}`
    : /Version\/(\d+).*Safari/.exec(ua) ? `Safari ${/Version\/(\d+)/.exec(ua)![1]}` : "Other browser";
  const os = /Windows NT 10/.test(ua) ? "Windows 10/11" : /Windows NT 6\.1/.test(ua) ? "Windows 7" : /Windows/.test(ua) ? "Windows"
    : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS X/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "Other";
  return `${b} · ${os}`;
}
