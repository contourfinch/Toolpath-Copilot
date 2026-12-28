import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const viewer = new URL('../stock-accuracy/', import.meta.url);
const vendor = new URL('../setup-guide/vendor/', import.meta.url);
const metricNames = ['iou', 'scoped_iou', 'finished_part_iou', 'finished_part_excess_mm3', 'scoped_waste_mm3', 'part_outside_scope_mm3', 'excess_mm3', 'overcut_mm3', 'surface_p95_mm', 'within_tolerance', 'tolerance_mm', 'pitch_mm'];
const layerNames = ['target', 'excess', 'overcut', 'excluded', 'part_excess', 'scoped_waste'];

async function main() {
  const [input, output] = process.argv.slice(2);
  if (!input || !output || process.argv.length !== 4) {
    throw new Error('Usage: node scripts/build-stock-accuracy-overlay.mjs <geometry.json> <overlay.html>');
  }
  if (resolve(input) === resolve(output)) throw new Error('Choose a separate output HTML file');
  const data = JSON.parse((await readFile(input, 'utf8')).replace(/^\uFEFF/, ''));
  const html = await stockAccuracyOverlay(data);
  await mkdir(dirname(resolve(output)), { recursive: true });
  await writeFile(output, html);
  console.log(resolve(output));
}

export async function stockAccuracyOverlay(data) {
  const payload = JSON.stringify(packComparison(data)).replaceAll('<', '\\u003c');
  const [template, three, license, script, software] = await Promise.all([
    readFile(new URL('template.html', viewer), 'utf8'), readFile(new URL('three.min.js', vendor), 'utf8'),
    readFile(new URL('three.LICENSE', vendor), 'utf8'), readFile(new URL('viewer.js', viewer), 'utf8'),
    readFile(new URL('software-view.js', viewer), 'utf8')
  ]);
  const parts = { PAYLOAD: payload, THREE: '/*\n' + license + '\n*/\n' + three, VIEWER: script, SOFTWARE: software };
  return template.replace(/\/\* (PAYLOAD|THREE|VIEWER|SOFTWARE) \*\//g, (_, key) => parts[key]);
}

function packComparison(data) {
  if (!data || typeof data.title !== 'string' || !data.title.trim()) throw new Error('Missing comparison title');
  const scope = data.scope;
  if (!scope || typeof scope.label !== 'string' || !scope.label.trim()) throw new Error('Missing evaluated scope');
  if (scope.excluded !== undefined && (!Array.isArray(scope.excluded) || scope.excluded.some(x => typeof x !== 'string'))) {
    throw new Error('Scope exclusions must be a list of labels');
  }
  const metrics = {};
  for (const key of metricNames) {
    const value = data.metrics?.[key];
    if (value != null && (!Number.isFinite(value) || value < 0)) throw new Error('Invalid metric ' + key);
    if ((key.endsWith('iou') || key === 'within_tolerance') && value > 1) throw new Error(key + ' must be a fraction from zero to one');
    metrics[key] = value ?? null;
  }
  if (metrics.scoped_iou != null && metrics.scoped_iou !== metrics.iou) throw Error('Scoped IoU mismatch');
  for(const key of ['finished_part_basis','release_status']){
    const value=data.metrics?.[key];
    if(value!=null && (typeof value!=='string'|| !/^[a-z_]{1,60}$/.test(value)))throw Error('Invalid '+key);
    metrics[key]=value??null;
  }
  const layers = {};
  for (const name of layerNames) {
    if (data.layers?.[name]) layers[name] = packLayer(name, data.layers[name]);
  }
  if (!layers.target?.count) throw new Error('A target mesh or point set is required');
  return { title: data.title, scope: { label: scope.label, excluded: scope.excluded ?? [], note: scope.note ?? '' }, metrics, layers };
}

function packLayer(name, layer) {
  const kind = layer.kind ?? 'mesh';
  if (!['mesh', 'points'].includes(kind)) throw new Error('Unsupported layer geometry for ' + name);
  if (!Array.isArray(layer.positions) || layer.positions.length % 3 !== 0) throw new Error('Expected flat XYZ coordinates for ' + name);
  const positions = Float32Array.from(layer.positions);
  if (!positions.every(Number.isFinite) || !layer.positions.every(Number.isFinite)) throw new Error('Invalid coordinate in ' + name);
  const count = positions.length / 3;
  const packed = { kind, count, xyz: encode(positions) };
  if (kind === 'points') {
    if (count && !(Number.isFinite(layer.size_mm) && layer.size_mm > 0)) throw new Error('Point layers require positive size_mm for ' + name);
    packed.size_mm = layer.size_mm || 1;
    if (layer.displayed_count != null && layer.displayed_count !== count) throw new Error('Displayed sample count differs from XYZ coordinates for ' + name);
    if (layer.boundary_sample_count != null) {
      if (!Number.isSafeInteger(layer.boundary_sample_count) || layer.boundary_sample_count < count) throw new Error('Invalid boundary sample count for ' + name);
      packed.boundary_sample_count = layer.boundary_sample_count;
    }
    return packed;
  }
  if (layer.indices == null) {
    if (count % 3) throw new Error('An unindexed mesh needs three vertices per triangle for ' + name);
  } else {
    if (!Array.isArray(layer.indices) || layer.indices.length % 3 !== 0 ||
        !layer.indices.every(i => Number.isSafeInteger(i) && i >= 0 && i < count)) throw new Error('Invalid triangle indices in ' + name);
    packed.triangles = encode(Uint32Array.from(layer.indices));
    if (!layer.indices.length) packed.count = 0;
  }
  return packed;
}

function encode(typed) {
  return Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength).toString('base64');
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
