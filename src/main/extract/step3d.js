// STEP / IGES -> triangle mesh via occt-import-js (OpenCascade compiled to
// WASM, no native build). Output is a binary STL buffer that the renderer's
// existing STL path can render and orbit. Loaded lazily; first call ~1s.
let occtPromise = null;
function occt() {
  if (!occtPromise) occtPromise = require("occt-import-js")();
  return occtPromise;
}

function toStl(meshes) {
  let tris = 0;
  for (const m of meshes) tris += m.index.array.length / 3;
  const buf = Buffer.alloc(84 + tris * 50);
  buf.write("ProjectVault STEP tessellation", 0, "latin1");
  buf.writeUInt32LE(tris, 80);
  let o = 84;
  for (const m of meshes) {
    const p = m.attributes.position.array;
    const n = m.attributes.normal ? m.attributes.normal.array : null;
    const idx = m.index.array;
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
      // face normal from vertex normal of first corner if present, else zero (viewer recomputes)
      buf.writeFloatLE(n ? n[a] : 0, o); buf.writeFloatLE(n ? n[a + 1] : 0, o + 4); buf.writeFloatLE(n ? n[a + 2] : 0, o + 8);
      buf.writeFloatLE(p[a], o + 12); buf.writeFloatLE(p[a + 1], o + 16); buf.writeFloatLE(p[a + 2], o + 20);
      buf.writeFloatLE(p[b], o + 24); buf.writeFloatLE(p[b + 1], o + 28); buf.writeFloatLE(p[b + 2], o + 32);
      buf.writeFloatLE(p[c], o + 36); buf.writeFloatLE(p[c + 1], o + 40); buf.writeFloatLE(p[c + 2], o + 44);
      buf.writeUInt16LE(0, o + 48);
      o += 50;
    }
  }
  return { stl: buf, triangles: tris };
}

async function tessellate(buf, ext) {
  const o = await occt();
  const params = { linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: 0.001, angularDeflection: 0.5 };
  const r = /^ig/i.test(ext) ? o.ReadIgesFile(new Uint8Array(buf), params) : o.ReadStepFile(new Uint8Array(buf), params);
  if (!r.success || !r.meshes.length) throw new Error("no geometry");
  const names = r.meshes.map((m) => m.name).filter(Boolean);
  const out = toStl(r.meshes);
  return { ...out, bodies: r.meshes.length, names: [...new Set(names)].slice(0, 30) };
}

module.exports = { tessellate };
