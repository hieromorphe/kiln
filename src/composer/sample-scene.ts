import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Group,
  IcosahedronGeometry,
  Mesh,
  MeshStandardMaterial,
  Vector3,
} from "three";
import { countTriangles, prepareGeometry, swatchOf } from "@/composer/materials";
import { prepareRoot } from "@/composer/transform";
import type { PlaceMode, PreparedModel } from "@/composer/types";

function hash(ix: number, iy: number, iz: number) {
  let n = ix * 374761393 + iy * 668265263 + iz * 1274126177;
  n = (n ^ (n >> 13)) * 1274126177;
  return ((n ^ (n >> 16)) >>> 0) / 4294967295;
}

function noise(x: number, y: number, z: number) {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const z0 = Math.floor(z);
  const xf = x - x0;
  const yf = y - y0;
  const zf = z - z0;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const w = zf * zf * (3 - 2 * zf);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const sample = (ix: number, iy: number, iz: number) => hash(ix, iy, iz);
  const x00 = lerp(sample(x0, y0, z0), sample(x0 + 1, y0, z0), u);
  const x10 = lerp(sample(x0, y0 + 1, z0), sample(x0 + 1, y0 + 1, z0), u);
  const x01 = lerp(sample(x0, y0, z0 + 1), sample(x0 + 1, y0, z0 + 1), u);
  const x11 = lerp(sample(x0, y0 + 1, z0 + 1), sample(x0 + 1, y0 + 1, z0 + 1), u);
  return lerp(lerp(x00, x10, v), lerp(x01, x11, v), w);
}

function fbm(x: number, y: number, z: number) {
  return noise(x * 1.7, y * 1.7, z * 1.7) * 0.65 + noise(x * 3.4, y * 3.4, z * 3.4) * 0.35;
}

function paint(geometry: BufferGeometry, base: string) {
  const position = geometry.attributes.position;
  if (!position) return;
  const colors = new Float32Array(position.count * 3);
  const color = new Color(base);
  const tint = new Color();
  for (let i = 0; i < position.count; i += 1) {
    const n = noise(position.getX(i) * 2, position.getY(i) * 2, position.getZ(i) * 2);
    tint.copy(color).offsetHSL(0, 0, (n - 0.5) * 0.18);
    colors[i * 3] = tint.r;
    colors[i * 3 + 1] = tint.g;
    colors[i * 3 + 2] = tint.b;
  }
  geometry.setAttribute("color", new BufferAttribute(colors, 3));
}

function sitOnGround(geometry: BufferGeometry) {
  geometry.computeBoundingBox();
  const minY = geometry.boundingBox?.min.y ?? 0;
  geometry.translate(0, -minY, 0);
}

function displaceRadial(geometry: BufferGeometry, amount: number) {
  const position = geometry.attributes.position;
  if (!position) return;
  const vertex = new Vector3();
  for (let i = 0; i < position.count; i += 1) {
    vertex.fromBufferAttribute(position, i);
    const length = vertex.length() || 1;
    const n = fbm(vertex.x, vertex.y, vertex.z);
    vertex.multiplyScalar((length + (n - 0.45) * amount) / length);
    position.setXYZ(i, vertex.x, vertex.y, vertex.z);
  }
  position.needsUpdate = true;
  geometry.computeVertexNormals();
}

function fragment(name: string, geometry: BufferGeometry, color: string, offset: Vector3, place: PlaceMode) {
  paint(geometry, color);
  sitOnGround(geometry);
  const mesh = new Mesh(
    geometry,
    new MeshStandardMaterial({
      name,
      color: 0xffffff,
      roughness: 0.86,
      metalness: 0,
      vertexColors: true,
      envMapIntensity: 0.55,
    }),
  );
  mesh.name = name;
  const source = new Group();
  source.add(mesh);
  prepareGeometry(source);
  const prepared = prepareRoot(source, place);
  prepared.root.position.add(offset);
  prepared.importPosition.copy(prepared.root.position);
  prepared.root.name = name;
  const model: PreparedModel = {
    name,
    folder: "Studio sample",
    fileNames: ["procedural"],
    object: prepared.root,
    triangles: countTriangles(prepared.root),
    bytes: geometry.attributes.position ? geometry.attributes.position.array.byteLength : 0,
    warnings: [],
    swatch: swatchOf(prepared.root),
    importPosition: prepared.importPosition,
  };
  return model;
}

export function createSamples(kind: "set" | "single", place: PlaceMode): PreparedModel[] {
  const rockGeo = new IcosahedronGeometry(0.68, 4);
  displaceRadial(rockGeo, 0.28);
  const rock = fragment("Limestone fragment", rockGeo, "#d9cfc2", new Vector3(kind === "set" ? -1.7 : 0, 0, 0.15), place);

  if (kind === "single") return [rock];

  const blockGeo = new BoxGeometry(1.15, 0.72, 0.84, 8, 6, 6);
  displaceRadial(blockGeo, 0.08);
  const block = fragment("Cut block", blockGeo, "#b7c6d1", new Vector3(1.45, 0, 0.35), place);

  const vesselGeo = new CylinderGeometry(0.28, 0.42, 1.05, 28, 8, true);
  displaceRadial(vesselGeo, 0.06);
  const vessel = fragment("Vessel shard", vesselGeo, "#e0c09a", new Vector3(0.15, 0, -1.35), place);

  return [rock, block, vessel];
}
