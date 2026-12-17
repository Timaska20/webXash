const fs = require('fs');
const vm = require('vm');
const path = require('path');
const assert = require('assert');
const crypto = require('crypto');

// Execute the current methods from the real source, with only TS annotations
// removed. unzipSync is deliberately mocked; this tests loader/FS behaviour,
// not fflate or real ZIP decoding.
const source = fs.readFileSync(path.resolve(__dirname, '../src/services/xash-loader.ts'), 'utf8');
const digest = crypto.createHash('sha256').update(source).digest('hex');
let helpers = source.slice(source.indexOf('export function isForeignClientBinary'), source.indexOf('const DYNAMIC_LIBRARIES'));
helpers = helpers.replaceAll('export function', 'function').replace('path: string): boolean', 'path)').replace('paths: string[]): string', 'paths)').replace('new Map<string, number>()', 'new Map()');
let methods = source.slice(source.indexOf('  public async processFiles('), source.indexOf('  public async loadZip', source.indexOf('  public async processZip(')));
// Keep only the two methods, up to the next public method after processZip.
methods = methods.slice(0, methods.indexOf('\n  public async ', methods.indexOf('  public async processZip(') + 1));
methods = methods.replaceAll('  public async ', '  async ')
  .replace('filesArray: FilesWithPath[]', 'filesArray').replaceAll('xash: Xash3D', 'xash')
  .replace('onProgress?: (progress: LoadProgress) => void', 'onProgress').replaceAll(': Promise<void>', '')
  .replace('zipBuffer: ArrayBuffer', 'zipBuffer').replace('new Set<string>()', 'new Set()');
const context = {Uint8Array, Set, Map, console, XASH_BASE_DIR:'/rodir/', unzipSync: bytes => {
  const input = JSON.parse(Buffer.from(bytes).toString('utf8'));
  return Object.fromEntries(Object.entries(input).map(([k,v]) => [k, Uint8Array.from(v)]));
}};
vm.createContext(context);
vm.runInContext(`${helpers}\nclass Loader {\n${methods}\n}\nglobalThis.Loader = Loader;`, context);

function fake() {
  const writes = new Map(), dirs = [], cwds = [];
  return {writes, dirs, cwds, xash: {em:{FS:{
    mkdirTree: p => dirs.push(p),
    writeFile: (p, data) => writes.set(path.posix.normalize(p), Buffer.from(data).toString('utf8')),
    chdir: p => cwds.push(p),
  }}}};
}
function zipInput(obj) { return Uint8Array.from(Buffer.from(JSON.stringify(obj))).buffer; }
function zipFixtures(prefix) {
 return {[prefix+'valve/pak0.pak']:[65], [prefix+'cstrike/maps/de_dust2.bsp']:[66],
         [prefix+'cstrike/cl_dlls/client.dll']:[88], [prefix+'cstrike/cl_dlls/client.so']:[89],
         [prefix+'cstrike/cl_dlls/client.dylib']:[90], [prefix+'valve/cl_dlls/GameUI.dll']:[71]};
}
async function main() {
  const loader = new context.Loader();
  for (const prefix of ['xash/', '']) {
    const f = fake(); await loader.processZip(zipInput(zipFixtures(prefix)), f.xash);
    assert.equal(f.writes.get('/rodir/valve/pak0.pak'), 'A');
    assert.equal(f.writes.get('/rodir/cstrike/maps/de_dust2.bsp'), 'B');
    assert.equal(f.writes.get('/rodir/valve/cl_dlls/GameUI.dll'), 'G');
    assert.equal([...f.writes.keys()].some(p => /client\.(dll|so|dylib)$/i.test(p)), false);
    assert.deepEqual(f.cwds, ['/rodir/']);
    console.log(`PASS mock ZIP ${prefix || '(root)'}: data preserved and native client skipped`);
  }
  const f = fake(), progress = [], reads = [];
  const entries = Object.entries(zipFixtures('chosen/')).map(([p, bytes]) => ({path:p,file:{arrayBuffer: async () => {
    reads.push(p); return Uint8Array.from(bytes).buffer;
  }}}));
  await loader.processFiles(entries, f.xash, p => progress.push([p.current,p.total]));
  assert.equal(f.writes.get('/rodir/cstrike/maps/de_dust2.bsp'), 'B');
  assert.equal(f.writes.get('/rodir/valve/pak0.pak'), 'A');
  assert.equal(reads.some(p => /client\.(dll|so|dylib)$/i.test(p)), false);
  assert.deepEqual(progress.at(-1), [entries.length, entries.length]);
  assert.equal(progress.length, entries.length);
  console.log('PASS folder: data preserved, native client not read, progress reaches total');
  const ambiguous = {...zipFixtures('A/'), ...zipFixtures('B/')};
  const a = fake(); await loader.processZip(zipInput(ambiguous), a.xash);
  assert.equal(a.writes.has('/rodir/valve/pak0.pak'), false);
  assert.equal(a.writes.has('/rodir/A/valve/pak0.pak'), true);
  assert.equal(a.writes.has('/rodir/B/valve/pak0.pak'), true);
  console.log('OBSERVED ambiguous ZIP: preserved under both A/ and B/, no warning, no root game paths');
  const mixed = {'XASH/valve/pak0.pak':[65], 'xash/cstrike/maps/de_dust2.bsp':[66]};
  const m = fake(); await loader.processZip(zipInput(mixed), m.xash);
  console.log('OBSERVED mixed-case wrapper:', JSON.stringify([...m.writes.keys()]));
  console.log('Source SHA256:', digest);
}
main().catch(e => {console.error(e);process.exitCode=1;});
