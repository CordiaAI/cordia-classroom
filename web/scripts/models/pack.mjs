// Packs the bones human.py cut into one small .glb each model: simplified (every bone's border with the next is kept, so
// no gaps open), quantized and meshopt-compressed. See README.md.
//   node pack.mjs IN_DIR/human-skeleton OUT/human-skeleton.glb
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

// The packing tools live outside the app (README.md): TOOLS is the folder they were installed in.
const need = createRequire(join(process.env.TOOLS || process.cwd(), 'index.js'));
const { Document, NodeIO } = need('@gltf-transform/core');
const { EXTMeshoptCompression, KHRMeshQuantization } = need('@gltf-transform/extensions');
const { quantize, reorder } = need('@gltf-transform/functions');
const { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } = need('meshoptimizer');

const [source, target] = process.argv.slice(2);
await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const parts = JSON.parse(readFileSync(`${source}.json`, 'utf8'));
const file = readFileSync(`${source}.bin`);
let at = 0;
const take = (Type, count) => { const out = new Type(file.buffer.slice(file.byteOffset + at, file.byteOffset + at + count * 4)); at += count * 4; return out; };

const doc = new Document();
const buffer = doc.createBuffer();
const scene = doc.createScene();
let total = 0;
for (const part of parts) {
  const position = take(Float32Array, part.vertices * 3);
  const normal = take(Float32Array, part.vertices * 3);
  const index = take(Uint32Array, part.triangles * 3);
  const scale = MeshoptSimplifier.getScale(position, 3);
  const [kept] = MeshoptSimplifier.simplifyWithAttributes(index, position, 3, normal, 3, [0.15, 0.15, 0.15], null, 0, part.target / scale, ['LockBorder']);
  // Only the vertices still used.
  const [remap, count] = MeshoptEncoder.reorderMesh(kept, true, true);
  const move = data => { const out = new Float32Array(count * 3); remap.forEach((to, from) => { if (to !== 0xffffffff) out.set(data.subarray(from * 3, from * 3 + 3), to * 3); }); return out; };
  const accessor = (type, array) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  const primitive = doc.createPrimitive()
    .setAttribute('POSITION', accessor('VEC3', move(position)))
    .setAttribute('NORMAL', accessor('VEC3', move(normal)))
    .setIndices(accessor('SCALAR', count < 65535 ? new Uint16Array(kept) : kept));
  scene.addChild(doc.createNode(part.node).setMesh(doc.createMesh(part.node).addPrimitive(primitive)));
  total += kept.length / 3;
}
doc.createExtension(KHRMeshQuantization).setRequired(true);
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
// One grid for the whole model, so bones that touch still meet exactly.
await doc.transform(reorder({ encoder: MeshoptEncoder }), quantize({ quantizePosition: 15, quantizeNormal: 8, quantizationVolume: 'scene' }));
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
writeFileSync(target, await io.writeBinary(doc));
console.log(target, parts.length, 'parts', total, 'triangles', Math.round(statSync(target).size / 1024), 'KB');
