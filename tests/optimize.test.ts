import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { detectPanels } from "@/lib/scene/panels";
import { ShadingEngine } from "@/lib/scene/shading";
import { sunState, SIM_YEAR } from "@/lib/scene/sun";
import { istDate } from "@/lib/time";
import { optimizeGlb, isOptimized } from "@/lib/processing/optimize";

const LAT = 22.6213, LNG = 88.4231;

function parse(buf: Uint8Array): Promise<THREE.Object3D> {
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const l = new GLTFLoader();
  l.setMeshoptDecoder(MeshoptDecoder);
  return new Promise((res, rej) => l.parse(ab, "", (g) => res(g.scene), rej));
}

test("the compressed model gives the same panels and the same shade", async () => {
  const raw = new Uint8Array(readFileSync("public/samples/sample-rooftop.glb"));
  assert.equal(isOptimized(raw), false);
  const r = await optimizeGlb(raw);
  assert.ok(isOptimized(r.glb), "marked as optimised");
  assert.ok(r.after < r.before, `smaller: ${r.note}`);
  const [a, b] = [await parse(raw), await parse(r.glb)];
  a.updateMatrixWorld(true); b.updateMatrixWorld(true);
  const [pa, pb] = [detectPanels(a), detectPanels(b)];
  assert.equal(pb.length, pa.length);
  for (let i = 0; i < pa.length; i++) {
    assert.ok(pa[i].center.distanceTo(pb[i].center) < 0.002, `panel ${i} moved ${pa[i].center.distanceTo(pb[i].center)} m`);
    assert.ok(Math.abs(pa[i].area - pb[i].area) < 0.01);
  }
  // the viewer keeps the panels found in the original model (panels.json); only the shading geometry is compressed
  const [ea, eb] = [new ShadingEngine(a, pa), new ShadingEngine(b, pa)];
  for (const [m, h] of [[12, 15], [12, 9], [6, 16], [3, 16]] as const) {
    const d = sunState(istDate(SIM_YEAR, m, 21, h), LAT, LNG).direction;
    const x = ea.areaShadedPct(ea.panelShading(d)), y = eb.areaShadedPct(eb.panelShading(d));
    assert.ok(Math.abs(x - y) < 0.3, `${m}/${h}: ${x} vs ${y}`);
  }
});

test("big textures become WebP of at most 2048 px", async () => {
  const { Document, NodeIO } = await import("@gltf-transform/core");
  const sharp = (await import("sharp")).default;
  const png = await sharp({ create: { width: 4096, height: 4096, channels: 3, background: "#808080", noise: { type: "gaussian", mean: 128, sigma: 40 } } }).png().toBuffer();
  const doc = new Document();
  const buf = doc.createBuffer();
  const pos = doc.createAccessor().setType("VEC3").setBuffer(buf).setArray(new Float32Array([0, 0, 0, 10, 0, 0, 0, 0, 10]));
  const uv = doc.createAccessor().setType("VEC2").setBuffer(buf).setArray(new Float32Array([0, 0, 1, 0, 0, 1]));
  const tex = doc.createTexture("photo").setImage(new Uint8Array(png)).setMimeType("image/png");
  const mat = doc.createMaterial("m").setBaseColorTexture(tex);
  const mesh = doc.createMesh("roof").addPrimitive(doc.createPrimitive().setAttribute("POSITION", pos).setAttribute("TEXCOORD_0", uv).setMaterial(mat));
  doc.createScene().addChild(doc.createNode("roof").setMesh(mesh));
  const io = new NodeIO();
  const glb = await io.writeBinary(doc);
  const r = await optimizeGlb(glb);
  assert.ok(r.after < r.before / 3, r.note);
  const { ALL_EXTENSIONS } = await import("@gltf-transform/extensions");
  const { MeshoptDecoder: D } = await import("meshoptimizer");
  await D.ready;
  const back = await new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": D }).readBinary(r.glb);
  const t = back.getRoot().listTextures()[0];
  assert.equal(t.getMimeType(), "image/webp");
  const meta = await sharp(Buffer.from(t.getImage()!)).metadata();
  assert.ok(meta.width! <= 2048 && meta.height! <= 2048, `${meta.width}×${meta.height}`);
});
