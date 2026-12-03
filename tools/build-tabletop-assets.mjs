import { chromium } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

// The Phase 1 Canvas recipes are the source of the artwork. The original meadow,
// river, and stove recipes below need no locally supplied reference pixels.
const root = fileURLToPath(new URL('../', import.meta.url));
const packDir = join(root, 'public/assets/sceneweave-tabletop');
const browserManifest = join(root, 'src/platform/browser/content/tabletop-pack-manifest.json');
const size = (width, height = width) => ({ width, height });
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const license = {
  spdx: 'MIT',
  file: 'LICENSE.txt',
  text: `MIT License

Copyright (c) 2026 Sceneweave contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this artwork and associated documentation files (the "Artwork"), to deal
in the Artwork without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Artwork, and to permit persons to whom the Artwork is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Artwork.

THE ARTWORK IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE ARTWORK OR THE USE OR OTHER DEALINGS IN THE
ARTWORK.
`,
};

function material(key, name, tileMm, applicableSurfaces, tags) {
  const category = applicableSurfaces.includes('wall') ? '墙面' : '地板';
  return {
    id: 'tabletop-v1-material-' + key, key, kind: 'material', name, tags: [category, ...tags],
    worldSizeMm: size(tileMm), footprintMm: size(tileMm), applicableSurfaces,
    blocksMovement: false, blocksSight: false, renderLayer: 'ground', shadowClass: 'none',
    volume: { kind: 'flat', heightMm: 0 },
  };
}

function prop(key, name, worldSizeMm, category, kind, heightMm, options = {}) {
  const {
    footprintMm = worldSizeMm, blocksMovement = true, blocksSight = false,
    renderLayer = 'object', shadowClass = 'furniture', tags = [],
  } = options;
  return {
    id: 'tabletop-v1-prop-' + key, key, kind: 'prop', name, tags: [category, ...tags],
    worldSizeMm, footprintMm, blocksMovement, blocksSight, renderLayer, shadowClass,
    volume: { kind, heightMm },
  };
}

const groundSurfaces = ['room', 'terrain', 'path'];
const outdoorSurfaces = ['terrain', 'path'];
const small = { blocksMovement: false, shadowClass: 'none' };
const plants = { blocksMovement: false, renderLayer: 'ground', shadowClass: 'vegetation' };
const tree = { footprintMm: size(550), blocksSight: true, renderLayer: 'canopy', shadowClass: 'vegetation' };
const artwork = [
  material('wood-planks', '暖橡木地板', 2000, groundSurfaces, ['木材', '酒馆']),
  material('stone-flags', '中世纪石板', 2000, groundSurfaces, ['石材', '铺装']),
  material('masonry-wall', '暖砂岩砌石墙', 2000, ['wall'], ['石材', '砂岩']),
  material('cabin-timber', '林屋圆木墙', 2000, ['wall'], ['木材', '林屋']),
  material('meadow-grass', '晴日草甸', 3000, outdoorSurfaces, ['草地', '野花']),
  material('forest-moss', '林缘苔地', 3000, outdoorSurfaces, ['森林', '苔藓']),
  material('forest-loam', '林下腐殖土', 3000, outdoorSurfaces, ['森林', '落叶']),
  material('dirt-gravel', '砾石乡间土路', 2500, outdoorSurfaces, ['砾石', '道路']),
  material('river-water', '清澈溪水', 3000, ['terrain'], ['水面', '溪流']),
  material('dungeon-stone', '地下墓室古石板', 2000, groundSurfaces, ['遗迹', '石材', '地城']),
  material('cobblestone', '城镇鹅卵石路', 2000, groundSurfaces, ['石材', '道路']),
  material('volcanic-ash', '火山灰岩地', 3000, outdoorSurfaces, ['火山', '玄武岩']),
  material('lava-crust', '裂隙熔岩表层', 2500, outdoorSurfaces, ['火山', '熔岩']),
  prop('tavern-table', '酒馆长桌', size(1800, 900), '家具', 'table', 770, { tags: ['酒馆', '桌子'] }),
  prop('wooden-bench', '木质长凳', size(1600, 360), '家具', 'seat', 460, { tags: ['凳子'] }),
  prop('three-leg-stool', '三脚圆凳', size(470), '家具', 'seat', 440, { tags: ['凳子'] }),
  prop('tableware', '餐具与面包', size(700, 380), '家具', 'round', 160, { ...small, tags: ['酒馆', '餐具'] }),
  prop('kitchen-counter', '备餐料理台', size(1900, 670), '家具', 'box', 900, { tags: ['厨房'] }),
  prop('tavern-stove', '石砌铸铁炉台', size(1400), '家具', 'box', 920, { tags: ['炉灶', '厨房'] }),
  prop('straw-bed', '铺草木床', size(2000, 1100), '家具', 'box', 590, { tags: ['床铺'] }),
  prop('barrel', '铁箍酒桶', size(730), '家具', 'round', 950, { tags: ['酒馆', '木桶'] }),
  prop('open-cask', '敞口水桶', size(780), '家具', 'round', 860, { tags: ['木桶'] }),
  prop('cross-crate', '十字木箱', size(880), '家具', 'box', 710, { tags: ['储藏'] }),
  prop('grain-sack', '粮食麻袋', size(590, 680), '家具', 'round', 470, { tags: ['储藏'] }),
  prop('cauldron', '铸铁炖锅', size(660, 580), '家具', 'round', 440, { ...small, tags: ['厨房'] }),
  prop('iron-lantern', '铁框油灯', size(380), '家具', 'lamp', 430, { ...small, tags: ['灯具'] }),
  prop('tree-oak', '阔冠橡树', size(4700, 4500), '自然植被', 'tree', 5500, { ...tree, tags: ['树木', '森林'] }),
  prop('tree-oak-var2', '舒枝橡树', size(4900, 4400), '自然植被', 'tree', 5100, { ...tree, tags: ['树木', '森林'] }),
  prop('tree-pine', '层枝松树', size(3600), '自然植被', 'tree', 6200, { ...tree, footprintMm: size(460), tags: ['树木', '森林'] }),
  prop('tree-willow', '垂枝河柳', size(4400, 4600), '自然植被', 'tree', 4900, { ...tree, tags: ['树木', '河岸'] }),
  prop('shrub-bush', '浆果灌丛', size(1500, 1220), '自然植被', 'rock', 800, { ...plants, footprintMm: size(850, 700), tags: ['灌木'] }),
  prop('fern-tuft', '蕨叶丛', size(1000), '自然植被', 'rock', 400, { ...plants, footprintMm: size(350), tags: ['蕨类'] }),
  prop('grass-tuft', '野花草簇', size(850, 630), '自然植被', 'rock', 220, { ...plants, footprintMm: size(340, 270), tags: ['草地', '野花'] }),
  prop('boulder', '覆苔巨石', size(1500, 1050), '自然植被', 'rock', 880, { tags: ['岩石', '苔藓'] }),
  prop('fallen-log', '覆苔倒木', size(2100, 690), '自然植被', 'round', 470, { tags: ['木材', '森林'] }),
  prop('camp-tent', '帆布营帐', size(3200, 2350), '营地', 'tent', 1550, { footprintMm: size(2700, 1800), blocksSight: true, tags: ['帐篷'] }),
  prop('campfire', '石围营火', size(1200), '营地', 'rock', 410, { tags: ['篝火'] }),
  prop('camp-gear', '巡林补给包', size(670, 720), '营地', 'box', 420, { ...small, tags: ['行囊'] }),
  prop('rucksack', '皮革行囊', size(520, 580), '营地', 'box', 380, { ...small, tags: ['背包'] }),
  prop('bedroll', '绑带铺盖卷', size(920, 390), '营地', 'round', 300, { ...small, tags: ['铺盖'] }),
  prop('map-roll', '羊皮地图卷', size(500, 310), '营地', 'round', 85, { ...small, tags: ['地图'] }),
  prop('trail-sign', '木刻路标', size(920, 1020), '营地', 'rail', 1650, { footprintMm: size(160), tags: ['道路', '路标'] }),
  prop('stone-altar', '古老石祭坛', size(1800, 1000), '遗迹', 'table', 950, { tags: ['砂岩', '符文'] }),
  prop('sarcophagus', '石棺', size(2200, 1100), '遗迹', 'box', 900, { tags: ['石材', '地城'] }),
  prop('treasure-chest', '铁箍宝箱', size(1000, 650), '遗迹', 'box', 650, { tags: ['家具', '储藏'] }),
  prop('bookshelf', '木质书架', size(1600, 500), '家具', 'box', 1900, { blocksSight: true, tags: ['藏书'] }),
  prop('candle-cluster', '熔蜡烛台', size(600), '遗迹', 'lamp', 450, { ...small, tags: ['家具', '灯具'] }),
  prop('stone-pillar', '雕石立柱', size(900), '遗迹', 'round', 2800, { blocksSight: true, tags: ['石材', '地城'] }),
];

async function launchBrowser(scratch) {
  const options = {
    headless: true, args: ['--disable-gpu', '--force-color-profile=srgb'],
    env: { ...process.env, TEMP: scratch, TMP: scratch, TMPDIR: scratch },
  };
  const failures = [];
  for (const channel of ['chrome', 'msedge', undefined]) {
    try {
      return await chromium.launch({ ...options, channel });
    } catch (error) {
      failures.push(error);
    }
  }
  throw new AggregateError(failures, 'Could not launch Chrome, Edge, or Playwright Chromium.');
}

/** Recalibrate the entire image rectangle around the painted footprint and its transparent margins. */
function visualBounds(worldSizeMm, coverage, width, height) {
  const scaleX = worldSizeMm.width / coverage.width;
  const scaleY = worldSizeMm.height / coverage.height;
  return {
    x: -Math.round((coverage.x + coverage.width / 2) * scaleX),
    y: -Math.round((coverage.y + coverage.height / 2) * scaleY),
    width: Math.round(width * scaleX),
    height: Math.round(height * scaleY),
  };
}

/** Keep the canvas filters and straight RGBA pixels, with a smaller DEFLATE stream. */
function compactPng(png) {
  const idat = [];
  let first = 0, end = 0;
  for (let offset=8; offset<png.length;) {
    const length = png.readUInt32BE(offset);
    const next = offset+12+length;
    if (png.toString('ascii',offset+4,offset+8) === 'IDAT') {
      if (end && end !== offset) throw new Error('PNG data chunks must be consecutive.');
      first ||= offset;
      end = next;
      idat.push(png.subarray(offset+8,offset+8+length));
    }
    offset = next;
  }
  const scanlines = inflateSync(Buffer.concat(idat), { maxOutputLength: 512*(512*4+1) });
  if (scanlines.length !== 512*(512*4+1)) throw new Error('Unexpected RGBA scanline length.');
  const compressed = deflateSync(scanlines, { level: 9 });
  if (compressed.length+12 >= end-first) return png;
  const chunk = Buffer.alloc(compressed.length+12);
  chunk.writeUInt32BE(compressed.length,0);
  chunk.write('IDAT',4);
  compressed.copy(chunk,8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4,-4)),chunk.length-4);
  return Buffer.concat([png.subarray(0,first),chunk,png.subarray(end)]);
}

async function build() {
  const work = join(root, 'work');
  await mkdir(work, { recursive: true });
  const workDir = await realpath(work);
  if (dirname(workDir) !== await realpath(root)) throw new Error('The scratch directory must be inside the workspace.');
  const scratch = await realpath(await mkdtemp(join(workDir, 'tabletop-chromium-')));
  if (dirname(scratch) !== workDir) throw new Error('Invalid Chromium scratch directory.');
  const names = artwork.map(item => item.key);
  const rendered = [];
  let browser;
  try {
    browser = await launchBrowser(scratch);
    console.log('Rendering with Chromium ' + browser.version());
    const page = await browser.newPage();
    await page.evaluate(installStudio);
    for (const item of artwork) {
      const { png, width, height, coverage, seam } = await page.evaluate(
        ({ key, kind }) => window.renderTabletop(key, kind), item,
      );
      const raster = Buffer.from(png.slice('data:image/png;base64,'.length), 'base64');
      const file = item.key + '.png';
      if (raster.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
          raster.readUInt32BE(16) !== 512 || raster.readUInt32BE(20) !== 512 ||
          width !== 512 || height !== 512 || raster[24] !== 8 || raster[25] !== 6 || raster[28] !== 0) {
        throw new Error('Invalid 512 × 512 RGBA PNG: ' + file);
      }
      const data = compactPng(raster);
      const geometry = coverage ? { visualBoundsMm: visualBounds(item.worldSizeMm, coverage, width, height) } : {};
      const metadata = { ...item, ...geometry, file, sha256: sha256(data), bytes: data.length, width, height };
      rendered.push({ metadata, data });
      console.log(file + (seam ? ' | seam/neighbor RGB deltas ' + seam.join(', ') : ''));
    }
  } finally {
    try {
      await browser?.close();
    } finally {
      await rm(scratch, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
    }
  }

  const items = rendered.map(({ metadata }) => metadata);
  if (items.length !== 48 || new Set(names).size !== 48 || new Set(items.map(item => item.sha256)).size !== 48 ||
      items.filter(item => item.kind === 'material').length !== 13) throw new Error('Incomplete or duplicate tabletop pack.');
  const total = items.reduce((sum, item) => sum + item.bytes, 0);
  const manifest = JSON.stringify({ format: 'sceneweave-tabletop-assets', version: 1,
    license: { ...license, sha256: sha256(license.text) }, items }, null, 2) + '\n';

  await mkdir(packDir, { recursive: true });
  for (const { metadata, data } of rendered) {
    const path = join(packDir, metadata.file);
    await writeFile(path, data);
    const saved = await readFile(path);
    if (saved.length !== metadata.bytes || sha256(saved) !== metadata.sha256) {
      throw new Error('Written PNG differs from its manifest: ' + metadata.file);
    }
  }
  await writeFile(join(packDir, license.file), license.text);
  await writeFile(join(packDir, 'manifest.json'), manifest);
  await writeFile(browserManifest, manifest);
  console.log(`Verified ${items.length} PNGs (13 materials, 35 props), ${(total / 1e6).toFixed(2)} MB.`);
}

function installStudio() {
  const S = 512, H = 1024, TAU = Math.PI * 2;
  const ink = '#38261A', leafInk = '#223A1B', cream = '#FFF3D2';
  const canvas = (w, h = w) => Object.assign(document.createElement('canvas'), { width: w, height: h });
  const context = c => c.getContext('2d', { willReadFrequently: true });
  const mix = (a, b, k) => a + (b - a) * k;
  const clamp = (a, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, a));
  const smooth = t => { t = clamp(t); return t * t * (3 - 2 * t); };
  const mod = (a, n) => ((a % n) + n) % n;
  const rgb = hex => hex.slice(1).match(/../g).map(x => parseInt(x, 16));
  const tint = (a, b, t) => '#' + rgb(a).map((v, i) => Math.round(mix(v, rgb(b)[i], t)).toString(16).padStart(2, '0')).join('');
  let g, random, salt;
  const r = (a = 0, b = 1) => mix(a, b, random());
  const pick = a => a[Math.floor(r(0, a.length))];
  function hash(x, y, seed) {
    let n = Math.imul(x + seed, 1597334677) ^ Math.imul(y - seed, 3812015801);
    n = Math.imul(n ^ n >>> 16, 2246822519);
    return ((n ^ n >>> 13) >>> 0) / 4294967295;
  }
  function noise(x, y, period, seed = salt) {
    const i = Math.floor(x), j = Math.floor(y), u = smooth(x - i), v = smooth(y - j);
    const at = (a, b) => hash(mod(a, period), mod(b, period), seed);
    return mix(mix(at(i, j), at(i + 1, j), u), mix(at(i, j + 1), at(i + 1, j + 1), u), v);
  }
  function gradient(x, y, w, h, stops) {
    const grad = g.createLinearGradient(x, y, x + w, y + h);
    stops.forEach(([at, color]) => grad.addColorStop(at, color));
    return grad;
  }
  function radial(x, y, radius, stops) {
    const grad = g.createRadialGradient(x, y, 0, x, y, radius);
    stops.forEach(([at, color]) => grad.addColorStop(at, color));
    return grad;
  }
  function silhouette(points, round = 0.65) {
    const path = new Path2D();
    if (!round) {
      path.moveTo(...points[0]);
      points.slice(1).forEach(point => path.lineTo(...point));
    } else {
      const at = (a, b, f) => [mix(a[0], b[0], f), mix(a[1], b[1], f)];
      path.moveTo(...at(points.at(-1), points[0], 1 - round / 2));
      points.forEach((point, i) => {
        const end = at(point, points[(i + 1) % points.length], round / 2);
        path.quadraticCurveTo(...point, ...end);
        path.lineTo(...at(point, points[(i + 1) % points.length], 1 - round / 2));
      });
    }
    path.closePath();
    return path;
  }
  function ring(x, y, rx, ry, count = 15, jitter = .07) {
    return Array.from({ length: count }, (_, i) => {
      const a = i * TAU / count, k = r(1 - jitter, 1 + jitter);
      return [x + Math.cos(a) * rx * k, y + Math.sin(a) * ry * k];
    });
  }
  function line(points, color, width = 2) {
    if (points.length < 2) return;
    const outline = (reverse, sign) => {
      const edges = points.map((point, i) => {
        const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)];
        const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const w = width * (i === 0 || i === points.length - 1 ? .2 : .55 + .13 * Math.sin(i * 1.9)) * sign;
        return [point[0] - Math.sin(angle) * w, point[1] + Math.cos(angle) * w];
      });
      return reverse ? edges.reverse() : edges;
    };
    const mid = points.length === 2 ? [[...points[0]], [mix(points[0][0], points[1][0], .5), mix(points[0][1], points[1][1], .5) - width * .16], [...points[1]]] : points;
    if (mid !== points) return line(mid, color, width);
    g.fillStyle = color;
    g.fill(silhouette([...outline(false, 1), ...outline(true, -1)], .68));
  }
  function paint(path, x, y, w, h, base, options = {}) {
    const { edge = ink, weight = 3.6, facet = .8, light = cream, dark = '#3E2D34', warm = .42 } = options;
    if (weight) {
      g.strokeStyle = edge;
      g.lineWidth = weight;
      g.lineJoin = 'round';
      g.stroke(path);
    }
    g.save();
    g.clip(path);
    g.fillStyle = gradient(x, y, w * .78, h * .69, [[0, tint(base, light, warm)], [.47, base], [1, tint(base, dark, .54)]]);
    g.fillRect(x - w, y - h, 3 * w, 3 * h);
    const count = Math.min(45, Math.ceil((w + h) / 9));
    for (let i = 0; i < count; i++) {
      const bx = x + r(-.12, .98) * w, by = y + r(-.1, 1.04) * h;
      const bw = r(.10, .43) * w, bh = r(.025, .21) * h;
      const brush = silhouette([[bx-bw*.35,by+bh*.5],[bx-bw*.12,by-bh*.4],[bx+bw*.57,by-bh*.77],[bx+bw,by-bh*.3],[bx+bw*.81,by+bh*.21],[bx+bw*.09,by+bh*.68]], r(.13,.7));
      g.globalAlpha = r(.08, .33) * facet;
      g.fillStyle = tint(base, i % 3 ? light : dark, r(.25, .72));
      g.fill(brush);
    }
    g.globalAlpha = 1;
    if (weight) {
      g.strokeStyle = gradient(x,y,w*.75,h*.64,[[0,tint(base,light,.78)],[.52,tint(base,light,.18)],[1,tint(base,dark,.57)]]);
      g.lineWidth = weight * .85;
      g.stroke(path);
    }
    g.restore();
  }
  function oval(x, y, rx, ry, base, options) {
    const shape = silhouette(ring(x,y,rx,ry));
    paint(shape, x-rx, y-ry, rx*2, ry*2, base, options);
    return shape;
  }
  function board(x, y, w, h, base, detail = true) {
    const shape = silhouette([[x+3,y+2],[x+w*.28,y+r(-1,3)],[x+w*.74,y+r(-2,2)],[x+w-2,y+1],[x+w,y+h*.54],[x+w-3,y+h-2],[x+w*.65,y+h+r(-2,0)],[x+w*.23,y+h+r(-1,1)],[x+1,y+h-2],[x-1,y+h*.44]],.42);
    paint(shape,x,y,w,h,base,{weight:3.8,facet:.72,dark:'#572C22'});
    g.save(); g.clip(shape);
    for (let i=0;i<Math.max(5,h*.38);i++) {
      const yy=y+r(3,h-2), start=x+r(-.19,.8)*w, length=w*r(.1,.57);
      const points=Array.from({length:7},(_,j)=>[start+j*length/6,yy+Math.sin(j*.9+i)*r(.25,Math.min(6,h*.13))]);
      line(points,tint(base,i%3===0?'#F9D390':'#5B2C20',r(.20,.52)),r(.55,2.6));
    }
    if (detail && w>65) {
      const kx=x+w*r(.22,.82), ky=y+h*r(.34,.65), kw=Math.min(28,w*.1), kh=Math.min(6,h*.12);
      for(let i=1;i<=3;i++) {
        const points=ring(kx,ky,kw*i*.48,kh*i*.45,13,.11);
        line([...points,points[0]],tint(base,i<3?'#522C1B':'#F2C586',.58),1.7);
      }
    }
    line([[x+5,y+4],[x+w*.29,y+3],[x+w*.71,y+4],[x+w-4,y+3]],tint(base,cream,.71),2.8);
    g.restore();
  }
  function rivet(x,y,size=4) {
    oval(x,y,size,size*.91,'#797169',{weight:2,facet:0});
    line([[x-size*.63,y],[x-size*.32,y-size*.54],[x+size*.15,y-size*.52]],'#F4D8AA',1.6);
  }
  function stone(x,y,w,h,base,kind='block',{ detailAlpha = 1, ...finish } = {}) {
    const round = kind==='pebble' ? .74 : .36;
    const edge = kind==='pebble' ? '#554335' : '#3C2E23';
    const points = kind==='block' ? [[x+w*.08,y+h*.03],[x+w*.48,y],[x+w*.88,y+h*.025],[x+w,y+h*.21],[x+w*.98,y+h*.72],[x+w*.91,y+h*.96],[x+w*.41,y+h],[x+w*.095,y+h*.94],[x,y+h*.73],[x+w*.015,y+h*.26]] : ring(x+w*.5,y+h*.5,w*.5,h*.5,kind==='pebble'?10:13,.15);
    const path = silhouette(points,round);
    paint(path,x,y,w,h,base,{edge,weight:kind==='pebble'?Math.min(2.5,w*.13):4.4,facet:.9,dark:'#564B51',...finish});
    g.save();g.clip(path);
    g.globalAlpha *= detailAlpha;
    if(w>27) {
      const footprint=[[.12,.52],[.26,.23],[.51,.14],[.77,.23],[.61,.51],[.31,.66]];
      const facet=silhouette(footprint.map(([u,v])=>[x+w*(u+r(-.08,.08)),y+h*(v+r(-.09,.09))]),.24);
      g.fillStyle=gradient(x,y,w*.8,h*.65,[[0,tint(base,'#FBE7BA',.49)],[.63,tint(base,'#DFBC8B',.21)],[1,tint(base,'#77727B',.27)]]);g.fill(facet);
      line([[x+w*.04,y+h*.42],[x+w*.10,y+h*.15],[x+w*.27,y+h*.08],[x+w*.54,y+h*.055],[x+w*.81,y+h*.09]],tint(base,cream,.74),Math.min(7,w*.039));
      const crackX=x+w*r(.6,.88), crackY=y+h*r(.4,.7);
      if(r()<.73) {
        const foot=r(.68,.97), reach=r(.08,.23);
        line([[x+w*foot,y+h*.97],[crackX+w*.05,crackY+h*.14],[crackX,crackY],[crackX-w*reach,crackY-h*.12]],tint(base,'#3A2927',.68),Math.min(3.7,w*.023));
        if(r()<.32) line([[crackX,crackY],[crackX+w*.07,crackY-h*.10],[crackX+w*.09,crackY-h*.27]],tint(base,'#67594B',.65),1.8);
      }
      line([[x+w*.29,y+h*.36],[x+w*.23,y+h*.39],[x+w*.21,y+h*.47]],tint(base,'#44352A',.66),Math.min(2.7,w*.024));
    }
    g.restore();
  }
  function wrap(x,y,draw,margin=100) {
    for (const dx of [-S,0,S]) for (const dy of [-S,0,S]) {
      if (x+dx < -margin || x+dx > S+margin || y+dy < -margin || y+dy > S+margin) continue;
      g.save(); g.translate(x+dx,y+dy);
      const outer = random;
      const seed = salt + Math.round(x*191+y*317);
      random = rng(seed);
      draw();
      random = outer;
      g.restore();
    }
  }
  function rng(seed) {
    return () => {
      seed = (seed + 0x6D2B79F5) | 0;
      let z = Math.imul(seed ^ seed >>> 15, seed | 1);
      z ^= z + Math.imul(z ^ z >>> 7, z | 61);
      return ((z ^ z >>> 14) >>> 0) / 4294967296;
    };
  }

  const oakWood=['#B57A45','#986032','#C68E56','#814E27','#AD6E3A'];
  const cedar=['#7E4E29','#6A3F1F','#925E34','#744521','#87562D'];
  const flag=['#CAB89C','#B4A186','#D5C5AA','#9D9283','#C7AE8C'];
  function floorboards() {
    const rows=9, h=S/rows;
    const colors=['#B77D45','#C18A50','#AE7442','#A36A3A','#BC834C'];
    g.fillStyle='#432A19';g.fillRect(0,0,S,S);
    for(let row=0;row<rows;row++) {
      const color=pick(colors), x=mod(81+row*193+r(-33,33),S), y=mod(19+row*h,S);
      wrap(x,y,()=>{
        const shape=new Path2D();
        shape.roundRect(1.35,1.45,S-2.7,h-2.9,1.35);
        paint(shape,0,0,S,h,color,{weight:0,facet:.37,warm:.22,dark:'#814D33'});
        g.save();g.clip(shape);
        for(let i=0;i<25;i++) {
          const start=r(-70,S-20), yy=r(3,h-3), span=r(48,236), bend=r(.45,2.6);
          const points=Array.from({length:9},(_,j)=>[start+j*span/8,yy+Math.sin(j*.51+i)*bend]);
          line(points,tint(color,i%3===0?'#E5B983':'#69422D',r(.17,.38)),r(.55,1.55));
        }
        if(row%3!==1) {
          const kx=r(90,S-100), ky=r(h*.30,h*.70);
          for(let i=1;i<=3;i++) {
            const points=ring(kx,ky,8*i,1.45*i,15,.10);
            line([...points,points[0]],tint(color,i<3?'#693C26':'#EAC18F',.36),1.25);
          }
        }
        line([[4,2.6],[S*.28,2.5],[S*.71,2.9],[S-4,2.7]],tint(color,cream,.38),1.2);
        g.restore();
      },S);
    }
  }
  function timberPlanks() {
    const rows=8, h=S/rows;
    g.fillStyle='#3E2514';g.fillRect(0,0,S,S);
    for(let row=0;row<rows;row++) {
      const color=pick(cedar);
      g.save();g.translate(0,row*h);
    const path=new Path2D();
    path.moveTo(-S,3);
    for(let i=-16;i<32;i++) path.quadraticCurveTo(i*32+16,3+3*Math.sin(i*Math.PI/4),i*32+32,3);
    path.lineTo(2*S,h-3);
    for(let i=31;i>=-16;i--) path.quadraticCurveTo(i*32+16,h-3+3*Math.sin(i*Math.PI/4+.8),i*32,h-3);
    path.closePath(); g.save();g.clip(path);
    g.fillStyle=gradient(0,2,0,h-4,[
      [0,tint(color,'#E1AC73',.48)],[.14,tint(color,'#E1AC73',.23)],[.55,color],[1,tint(color,'#442617',.58)],
    ]);
    g.fillRect(-S,0,3*S,h);
    for(let i=0;i<46;i++) {
      const xx=r(0,S), yy=r(5,h-5), span=r(20,195), shade=tint(color,i%3===0?'#D6A36C':'#522D1C',r(.22,.62));
      const points=Array.from({length:8},(_,j)=>[xx+j*span/7,yy+Math.sin(j*.82+i)*r(.6,3.1)]);
      const width=r(1,2.2);
      for(const dx of [-S,0,S]) line(points.map(([px,py])=>[px+dx,py]),shade,width);
    }
    g.restore();
      g.restore();
    }
  }
  function paving(kind) {
    const wall = kind === 'wall', dungeon = kind === 'dungeon';
    const mortar = wall ? '#7A6855' : dungeon ? '#464844' : '#797264';
    const colors = {
      wall: ['#CAB494','#B8A080','#D6C3A4','#C7AB85'],
      floor: ['#C7BFAB','#B1AC9E','#D1C7B2','#AAA79F','#C7B8A2'],
      dungeon: ['#83867E','#777F7C','#96988C','#707778','#8A8D8A'],
    }[kind];
    const finish = wall
      ? { edge: mortar, weight: 2.7, facet: .48, dark: '#A38D72', warm: .28, detailAlpha: .5 }
      : { edge: mortar, weight: 3.2, facet: .73, dark: '#6A6D70', warm: .30, detailAlpha: .76 };
    g.fillStyle=mortar;g.fillRect(0,0,S,S);
    const rows=wall?6:5,h=S/rows;
    for(let j=0;j<rows;j++) {
      const cols=wall?3:(j%2?4:3);
      const bounds=Array.from({length:cols},(_,i)=>i*S/cols+(i?r(-.16,.16)*S/cols:0));
      bounds.push(S);
      const shift=wall?(j%2)*S/(2*cols):j*91;
      for(let i=0;i<cols;i++) {
        const width=bounds[i+1]-bounds[i],color=pick(colors);
        const y=j*h+(wall?0:r(-3,3));
        wrap(mod(shift+bounds[i],S),mod(y,S),()=>{
          stone(3,3,width-6,h-6,color,'block',finish);
          if (!dungeon || r() < .35) return;
          const edge = r(.22,.83)*width;
          for (let k=0;k<10;k++) {
            const x = edge+r(-23,21), y = h-r(1,8);
            line([[x-3,y],[x,y-r(1,5)],[x+6,y]],pick(['#586044','#69734D','#747A57']),r(1.8,4.8));
          }
        },width+8);
      }
    }
  }
  function blade(x,y,length,angle,width,base,edge=leafInk) {
    const path=new Path2D();
    path.moveTo(-width*.58,0);
    path.bezierCurveTo(-width*.7,-length*.39,width*.08,-length*.83,width*.65,-length);
    path.bezierCurveTo(width*.45,-length*.57,width*.94,-length*.25,width*.47,0);
    path.closePath();
    g.save();g.translate(x,y);g.rotate(angle);
    paint(path,-width,-length,width*2,length,base,{edge,weight:Math.min(1.6,width*.35),facet:.35,dark:'#1B4726'});
    g.restore();
  }
  function flower(x,y,size,color='#FDE19A') {
    for(let i=0;i<5;i++) {
      const a=i*TAU/5;
      oval(x+Math.cos(a)*size*.63,y+Math.sin(a)*size*.63,size*.48,size*.39,color,{weight:0,facet:0});
    }
    oval(x,y,size*.29,size*.25,'#D79841',{weight:0,facet:0});
  }
  function fallenLeaf(x,y,length,angle,base) {
    g.save();g.translate(x,y);g.rotate(angle);
    const path=silhouette([[-length*.49,0],[-length*.16,-length*.24],[length*.09,-length*.17],[length*.46,-length*.06],[length*.29,length*.09],[0,length*.21],[-length*.32,length*.12]],.42);
    paint(path,-length*.52,-length*.27,length,length*.54,base,{weight:Math.min(2,length*.09),facet:.22});
    line([[-length*.5,length*.12],[-length*.2,0],[length*.13,-length*.032],[length*.34,-length*.055]],tint(base,'#F7D48D',.67),1.1);
    g.restore();
  }
  function groundBase(palette) {
    const colors = palette.map(rgb);
    const frame=g.createImageData(H,H);
    for(let y=0;y<H;y++) for(let x=0;x<H;x++) {
      const u=x/H,v=y/H;
      const value=.47*noise(u*4,v*4,4)+.27*noise(u*11,v*11,11)+.18*noise(u*29,v*29,29)+.08*noise(u*72,v*72,72);
      const k=4*(y*H+x),t=clamp((value-.18)*1.56)*2;
      for(let c=0;c<3;c++) frame.data[k+c]=mix(colors[Math.floor(t)][c],colors[Math.min(2,Math.ceil(t))][c],t%1);
      frame.data[k+3]=255;
    }
    g.putImageData(frame,0,0);
  }
  function ground(kind) {
    groundBase({
      dirt: ['#B48D5B','#C8A26F','#D7BA8B'],
      moss: ['#3E672B','#54813A','#79A94B'],
      loam: ['#62472C','#7B5C3B','#AA7E4E'],
    }[kind]);
    for(let i=0;i<470;i++) {
      const x=r(0,S),y=r(0,S), w=r(1,11), h=r(1,5);
      wrap(x,y,()=>oval(0,0,w,h,pick(kind==='moss'?['#76A648','#416F33','#679748']:kind==='loam'?['#8F633C','#704C2F','#A87546']:['#C99D64','#E0BF89','#B48A55']),{weight:0,facet:.25}),14);
    }
    for(let i=0;i<(kind==='moss'?98:kind==='dirt'?73:108);i++) {
      const x=r(0,S),y=r(0,S);
      wrap(x,y,()=>{
        if(kind==='dirt' && r()<.66) {
          const a=r(2,9);stone(-a,-a*.55,a*2,a*1.12,pick(['#9E8D78','#DDD0BA','#B7A28B','#C3AA86']),'pebble');
        } else if(kind==='moss') {
          const a=r(2,6);
          for(let j=0;j<3;j++) oval(Math.cos(j*TAU/3)*a*.7,Math.sin(j*TAU/3)*a*.7,a*.76,a*.5,pick(['#79A948','#5E943B','#9EBB58']),{edge:'#345427',weight:1,facet:.35});
        } else {
          fallenLeaf(0,0,r(5,kind==='dirt'?11:20),r(0,TAU),pick(['#CA934A','#B47734','#9C5F31','#DAAC66']));
          if(kind==='loam') line([[3,-4],[7,-2],[13,2],[17,9]],'#C49B61',1.4);
        }
      },23);
    }
  }
  function meadow() {
    groundBase(['#386B4C','#62975B','#9FB77A']);
    for (let i=0;i<580;i++) {
      const x = r(0,S), y = r(0,S);
      wrap(x,y,()=>{
        const color = pick(['#6DA267','#8BAF6F','#4E8859','#448258','#A5BE7B']);
        oval(0,0,r(3,15),r(1.3,6),color,{ weight:0, facet:.42 });
      },18);
    }
    for (let i=0;i<320;i++) {
      const x = r(0,S), y = r(0,S);
      const growth = noise(x/S*8,y/S*8,8);
      wrap(x,y,()=>{
        const count = Math.round(4+5*growth);
        const height = r(6,19)*(0.5+growth);
        const colors = ['#2E6948','#3F8050','#599952','#7CAC66','#A9C783'];
        for (let j=0;j<count;j++) {
          const lean = r(-1,1), bx = r(-7,7), by = r(-2,3), h = height*r(.38,1.26);
          const tip = bx+lean*h;
          line([[bx,by],[bx+lean*h*.15,by-h*.43],[tip,by-h]],pick(colors),r(1.0,2.9));
        }
        if (r() < .17) {
          for (let j=0;j<3;j++) flower(r(-9,9),r(-7,6),r(1.5,2.8),pick(['#FFF1D1','#F3DC8E','#ECE9C3']));
        }
      },40);
    }
  }
  function water() {
    groundBase(['#26859F','#3BA6B4','#74C6C7']);
    for (let i=0;i<39;i++) {
      const x = r(0,S), y = r(0,S);
      wrap(x,y,()=>{
        g.globalAlpha = r(.12,.29);
        const w = r(11,42), h = w*r(.36,.8);
        stone(-w/2,-h/2,w,h,pick(['#77A99E','#8DBBAA','#548A89']),'pebble',
          { edge:'#438992', weight:1.4, detailAlpha:.65 });
      },28);
    }

    // Ribbons follow a periodic current, including streaks that cross the tile edges.
    const drift = y => -y*.68 + 24*Math.sin(TAU*y/S+.36) + 10*Math.sin(3*TAU*y/S-.5);
    for (let i=0;i<380;i++) {
      const x = r(0,S), y = r(0,S);
      wrap(x,y,()=>{
        const length = i<90 ? r(54,146) : r(10,69);
        const sway = r(-13,13), bend = r(-.23,.26);
        const points = Array.from({ length:9 },(_,j)=>{
          const t = j/8, dy = t*length;
          return [drift(y+dy)-drift(y)+bend*dy+sway*Math.sin(t*Math.PI),dy];
        });
        const color = i<90
          ? pick(['#287D9A42','#82D6CE57','#206D945A','#A2DFD64F'])
          : pick(['#4DB5BD90','#B7EAE1A8','#95D7D0B8','#32A2B8BB','#4DB3CC9F']);
        line(points,color,i<90 ? r(9,30) : r(1.25,5.8));
        if (i>=90 && r()<.27) {
          const [px,py] = points[4];
          for (let j=0;j<5;j++) oval(px+r(-4,4),py+r(-9,9),r(.4,1.3),r(.55,1.5),'#D8F2E3',{ weight:0, facet:0 });
        }
      },170);
    }
  }
  function cobbles() {
    groundBase(['#998363','#B6A184','#C4AD8B']);
    const rows = 9, h = S/rows;
    for (let row=0;row<rows;row++) {
      const cols = 8, step = S/cols;
      const bounds = Array.from({ length:cols },(_,i)=>i*step+(i ? r(-10,10) : 0));
      bounds.push(S);
      const shift = row*41+r(-17,17);
      for (let col=0;col<cols;col++) {
        const width = bounds[col+1]-bounds[col];
        const x = mod(shift+bounds[col],S), y = mod(12+row*h+r(-4,4),S);
        const color = pick(['#B49E82','#C4A584','#BEAE92','#A99B84','#CFB694','#9F907F']);
        wrap(x,y,()=>stone(3,2,width-6,h-r(6,10),color,'pebble',
          { edge:'#87745F', weight:2.2, facet:.61, warm:.26, detailAlpha:.55 }),width+7);
      }
    }
  }
  function ash() {
    groundBase(['#35312F','#514842','#6A5D54']);
    for (let i=0;i<560;i++) {
      const x = r(0,S), y = r(0,S);
      wrap(x,y,()=>{
        const a = r(1,7), b = a*r(.35,.83);
        const color = pick(['#75675A','#A3947F','#4B423E','#63584F','#827669']);
        const shape = silhouette([[-a,b*.4],[-a*.37,-b],[a*.38,-b*.74],[a,b*.46],[a*.1,b]],.14);
        paint(shape,-a,-b,2*a,2*b,color,{ weight:0, facet:.54, warm:.18, light:'#CFBCA0' });
        if (a>5) line([[-a*.63,b*.1],[-a*.34,-b*.65],[a*.3,-b*.48]],'#B7A58E76',r(.55,1.65));
      },10);
    }
  }
  function lava() {
    const cells = 6, step = S/cells;
    groundBase(['#A24427','#E4742A','#F4AB4D']);
    function site(col,row) {
      const a = mod(col,cells), b = mod(row,cells);
      return [(col+.4+mod(row,2)*.17)*step+52*(hash(a,b,salt)-.5),
        (row+.5)*step+55*(hash(a,b,salt+7)-.5)];
    }
    function boundary(col,row,center) {
      let points = [[-2*step,-2*step],[2*step,-2*step],[2*step,2*step],[-2*step,2*step]];
      for (let oy=-2;oy<=2;oy++) for (let ox=-2;ox<=2;ox++) {
        if (!ox && !oy) continue;
        const [x,y] = site(col+ox,row+oy);
        const dx = x-center[0], dy = y-center[1], midpoint = (dx*dx+dy*dy)/2;
        const side = ([a,b]) => a*dx+b*dy-midpoint;
        points = points.flatMap((point,i)=>{
          const previous = points[(i+points.length-1)%points.length];
          const a = side(previous), b = side(point);
          if ((a<=0) === (b<=0)) return b<=0 ? [point] : [];
          const t = a/(a-b);
          const crossing = [mix(previous[0],point[0],t),mix(previous[1],point[1],t)];
          return b<=0 ? [crossing,point] : [crossing];
        });
      }
      return points;
    }
    const plates = [];
    for (let row=0;row<cells;row++) for (let col=0;col<cells;col++) {
      const center = site(col,row);
      plates.push({ center, corners:boundary(col,row,center) });
    }
    for (const { center:[x,y], corners } of plates) {
      wrap(x,y,()=>{
        for (let i=0;i<corners.length;i++) {
          const [ax,ay] = corners[i], [bx,by] = corners[(i+1)%corners.length];
          if (ax>bx) continue;
          line([[ax,ay],[mix(ax,bx,.3),mix(ay,by,.3)],[mix(ax,bx,.73),mix(ay,by,.73)],[bx,by]],
            pick(['#FF9229','#FFD16F','#FFAA45']),r(2.5,6.6));
        }
      });
    }
    for (const { center:[x,y], corners } of plates) {
      wrap(x,y,()=>{
        const outline = corners.flatMap(([ax,ay],i)=>{
          const [bx,by] = corners[(i+1)%corners.length];
          const inset = r(.865,.945);
          return [r(.03,.12),r(.40,.59),r(.91,.98)].map(t=>[mix(ax,bx,t)*inset,mix(ay,by,t)*inset]);
        });
        const color = pick(['#3B3233','#4E3D38','#544139','#2D2B30','#4B4143','#63473D']);
        const plate = silhouette(outline,.13);
        paint(plate,-step*.62,-step*.62,step*1.24,step*1.24,color,
          { edge:'#733F31', weight:5.9, facet:1.15, warm:.22, light:'#C68057', dark:'#24202B' });
        g.save();
        g.clip(plate);
        line(outline.slice(0,4),'#B468409E',4.1);
        const fault = [[16,-28],[9,-9],[-5,-3],[-12,17],[-32,23]];
        line(fault,'#2D2829',r(2.9,5.4));
        if (r()<.47) line(fault.slice(1,4),'#AC6040',r(1.3,2.7));
        g.restore();
      });
    }
  }
  function pigment(surface) {
    const frame=g.getImageData(0,0,H,H), d=frame.data;
    for(let y=0;y<H;y++) for(let x=0;x<H;x++) {
      const k=(y*H+x)*4;
      if(!d[k+3]) continue;
      const u=x/H,v=y/H;
      const grit=surface ? 8 : 24;
      const value=14*(noise(u*12,v*12,12)-.5)+12*(noise(u*39,v*39,39,salt+1)-.5)+11*(noise(u*121,v*121,121,salt+2)-.5)+grit*(hash(x,y,salt+3)-.5);
      for(let c=0;c<3;c++) d[k+c]+=value*(1-c*.18);
    }
    g.putImageData(frame,0,0);
  }

  function leafClusterShape(x,y,rx,ry,swell) {
    const phase=r(0,TAU), lobules=Math.floor(r(5,9));
    const pts=ring(x,y,rx,ry,lobules*5,.04).map(([xx,yy],i)=>{
      const scallop=1+swell*Math.cos(i*TAU/5+phase)+.035*Math.sin(i*1.7);
      return [x+(xx-x)*scallop,y+(yy-y)*scallop];
    });
    return silhouette(pts,.80);
  }
  function leafCluster(x,y,rx,ry,base,rich=true,soft=false) {
    const shape=leafClusterShape(x,y,rx,ry,soft?.085:.14);
    paint(shape,x-rx,y-ry,rx*2,ry*2,base,{
      edge:soft?'#2E542552':leafInk,weight:soft?2.5:Math.min(4.6,rx*.13),
      facet:.64,light:'#D9EE91',dark:'#163E32',warm:soft?.26:.41,
    });
    g.save();g.clip(shape);
    for(let i=0;i<(rich?15:7);i++) {
      const a=r(0,TAU),rad=r(.16,.86), px=x+Math.cos(a)*rx*rad, py=y+Math.sin(a)*ry*rad;
      const size=r(.055,.22)*rx;
      const hue=tint(base,px+py<x+y?'#E0E986':'#143B23',r(.21,.58));
      line([[px-size,py+size*.17],[px-size*.64,py-size*.45],[px+size*.12,py-size*.56],[px+size*.80,py-size*.27],[px+size,py+size*.17]],hue,r(1.1,Math.min(5,rx*.14)));
      if(i%3===0) for(let j=0;j<3;j++) {
        const lx=px+j*size*.47,ly=py+Math.sin(j*1.7)*size*.6;
        oval(lx,ly,size*.36,size*.21,tint(base,j%2?'#B6D36E':'#E0E78D',r(.31,.63)),{weight:0,facet:0});
      }
    }
    g.restore();
  }
  function oak(variant) {
    const lobes=variant?
      [[156,183,98,88],[238,141,102,91],[337,172,104,92],[354,267,104,99],[263,342,116,93],[155,291,103,96]]:
      [[157,170,104,89],[252,150,108,99],[351,203,99,96],[333,310,117,103],[224,340,106,96],[151,273,101,101]];
    const crown=new Path2D();
    crown.ellipse(254,252,93,90,0,0,TAU);
    crown.closePath();
    for(const [x,y,rx,ry] of lobes) crown.addPath(leafClusterShape(x,y,rx,ry,.075));
    g.strokeStyle='#213819';g.lineWidth=7;g.lineJoin='round';g.stroke(crown);
    paint(crown,43,43,425,408,variant?'#527C37':'#477636',{
      weight:0,facet:.8,light:'#A6D258',dark:'#123C32',warm:.52,
    });
    g.save();g.clip(crown);
    const masses=variant?
      [[350,322,112,73],[252,365,101,60],[163,316,105,75],[370,223,95,70],[281,265,104,75],[166,235,105,73],[314,158,89,69],[232,180,106,77],[154,147,90,66],[232,112,79,56]]:
      [[339,343,115,73],[198,357,109,70],[363,260,103,75],[267,290,111,74],[149,281,101,76],[321,190,105,75],[222,217,116,81],[126,207,81,62],[253,136,109,71],[146,132,89,59]];
    for(const [x,y,rx,ry] of masses) {
      const light=clamp((590-x-y)/335);
      const base=light>.55?tint('#508D3F','#A6D258',smooth((light-.55)/.45)):
        tint('#1D513C','#508D3F',smooth(light/.55));
      leafCluster(x,y,rx,ry,base,true,true);
      for(let i=0;i<3;i++) {
        const size=r(13,33);
        const shade=i===0?'#A6D258':'#285B3E';
        leafCluster(x+r(-.56,.56)*rx,y+r(-.53,.38)*ry,size,size*r(.52,.78),
          tint(base,shade,i===0?.29:.13),false,true);
      }
    }
    g.restore();
  }
  function shrub() {
    const lobes=[[193,252,91],[279,232,84],[322,279,77],[237,301,87]];
    const palette=['#417435','#528837','#679C41','#80AC47','#9BBF54'];
    lobes.forEach(([x,y,rx])=>leafCluster(x,y,rx,rx*r(.78,1.01),'#295125'));
    const clusters=[];
    lobes.forEach(([x,y,rx])=>{
      const count=11;
      for(let i=0;i<count;i++) {
        const a=i*2.399+r(-.3,.3), d=Math.sqrt((i+.35)/count)*rx*.79;
        clusters.push([x+Math.cos(a)*d,y+Math.sin(a)*d*.91,r(rx*.19,rx*.41),x,y]);
      }
    });
    clusters.sort((a,b)=>(b[0]+b[1])-(a[0]+a[1]));
    clusters.forEach(([x,y,w])=>{
      const pos=(x+y-220)/560;
      const base=palette[Math.floor(clamp(r(.1,1)-pos*.38,0,.99)*palette.length)];
      leafCluster(x,y,w,w*r(.61,.93),base);
    });
    for(const [x,y,rx] of lobes) leafCluster(x-rx*.15,y-rx*.35,rx*.29,rx*.20,'#90B94E');
    for(const [x,y,c] of [[154,241,'#C35432'],[163,249,'#B54934'],[285,218,'#E3A539'],[307,268,'#CB5840'],[318,262,'#DE7943']]) oval(x,y,6,5.6,c,{edge:'#643C24',weight:2});
  }
  function bough(x,y,length,angle,width,base) {
    g.save();g.translate(x,y);g.rotate(angle);
    const pts=[[0,5]];
    for(let i=1;i<=13;i++) {
      const f=i/14,w=Math.sin(f*Math.PI)*width*(1.06-f*.48);
      pts.push([-w*r(.57,.81),-length*f],[-w*r(.90,1.20),-length*(f+.06)]);
    }
    pts.push([r(-5,6),-length]);
    for(let i=13;i>=1;i--) {
      const f=i/14,w=Math.sin(f*Math.PI)*width*(1.09-f*.48);
      pts.push([w*r(.90,1.20),-length*(f+.06)],[w*r(.55,.81),-length*f]);
    }
    const shape=silhouette(pts,.48);
    paint(shape,-width,-length,width*2,length,base,{edge:'#1B3829',weight:3.3,dark:'#163A31',light:'#D5E8A0',warm:.41});
    g.save();g.clip(shape);
    line([[1,0],[2,-length*.32],[-3,-length*.56],[1,-length*.91]],tint(base,'#BCCF88',.5),2.6);
    for(let i=0;i<22;i++) {
      const t=r(.11,.87),sign=i%2?1:-1,w=Math.sin(t*Math.PI)*width*r(.28,.89);
      line([[0,-length*t+7],[sign*w*.55,-length*t-3],[sign*w,-length*t-13]],tint(base,i%3?'#AED17D':'#18382D',r(.34,.68)),r(.9,2.8));
    }
    g.restore();g.restore();
  }
  function pine() {
    for(const [tier,count,length,width,offset] of [[0,14,206,62,.09],[1,12,156,51,.32],[2,10,109,41,.17],[3,8,66,30,.42]]) {
      for(let j=0;j<count;j++) {
        const a=j*TAU/count+offset;
        const base=tint(['#305E3F','#3C7549','#4F8653','#679B5B'][tier],Math.cos(a+.65)>.1?'#96BC72':'#214A35',r(.07,.42));
        bough(256-tier*6,259-tier*7,length*r(.82,1.04),a,width*r(.81,1.1),base);
      }
    }
    leafCluster(232,231,19,17,'#79A85E',false);
  }
  function willow() {
    const lobes=[[155,188,83],[242,142,95],[336,192,87],[333,282,95],[245,321,99],[156,276,91]];
    const crown=new Path2D();
    crown.ellipse(246,239,91,88,0,0,TAU);
    crown.closePath();
    for(const [x,y,a] of lobes) crown.addPath(leafClusterShape(x,y,a,a*.87,.058));
    paint(crown,63,43,369,363,'#56843B',{
      edge:'#213819',weight:6,facet:.8,light:'#A6CE5A',dark:'#214B32',warm:.52,
    });
    const sprays=[];
    for(const [x,y,a] of lobes) for(let j=0;j<15;j++) {
      const side=r(-.83,.83), drop=r(-.64,.58);
      sprays.push([x+side*a,y+drop*a,r(44,85),side*r(.18,.48),drop>.11||Math.abs(side)>.55]);
    }
    for(const [x,y,len,bend] of [[128,146,51,-.35],[157,125,63,-.26],[185,112,65,-.27],
      [211,93,58,-.24],[234,79,59,-.22],[259,82,66,.12],[282,93,62,.22],[312,116,58,.29],[352,138,58,.31]]) {
      sprays.push([x,y,len,bend,true]);
    }
    sprays.sort((a,b)=>b[1]-a[1]);
    for(const [x,y,len,bend,outer] of sprays) {
      g.save();g.translate(x,y);
      const hue=pick(['#4B7738','#64923E','#79A549','#8AB451']);
      const drift=len*bend, at=t=>[drift*Math.sin(t*Math.PI*.65),len*t];
      line(Array.from({length:9},(_,i)=>at(i/8)),'#35542A',1.8);
      for(let i=9;i>=1;i--) {
        const t=i/10,[xx,yy]=at(t);
        const length=len*(.14+.23*Math.sin(t*Math.PI*.87))*(1-t*.68);
        const base=tint(hue,'#A6CE5A',smooth(t)*(outer?.94:.56));
        for(const side of [-1,1]) blade(xx,yy,length*r(.81,1.19),Math.PI+side*r(.38,.91)-bend,
          Math.max(1.65,length*.2),base,'#2E54257A');
      }
      const [tipX,tipY]=at(.91);
      blade(tipX,tipY,len*.15,Math.PI-bend,2.45,outer?'#A6CE5A':tint(hue,'#A6CE5A',.6),'#2E54257A');
      g.restore();
    }
  }
  function fern() {
    const fronds=Array.from({length:9},(_,i)=>[i*TAU/9+r(-.18,.18),r(119,211)]);
    for(const [angle,len] of fronds) {
      g.save();g.translate(254,258);g.rotate(angle);
      const bend=r(-.45,.45),at=t=>[Math.sin(t*Math.PI*.75)*len*bend,-len*t];
      line(Array.from({length:12},(_,j)=>at(j/11)),'#243D1B',5);
      for(let i=1;i<=12;i++) {
        const t=i/13,[x,y]=at(t),size=len*(.08+.24*Math.pow(Math.sin(t*Math.PI),.83))*(1-t*.55);
        for(const side of [-1,1]) blade(x,y,size*r(.77,1.1),side*r(.61,1.27)+bend,Math.max(2,size*.14),pick(['#467A34','#5D9640','#77AC4A','#8CB956']));
      }
      line(Array.from({length:8},(_,j)=>at(j/8)),'#B9CE70',2);
      g.restore();
    }
  }
  function grass() {
    for(let i=0;i<62;i++) {
      const x=r(92,423),y=r(223,381),a=(x-255)*.004+r(-.62,.58);
      blade(x,y,r(32,151)*(1-Math.abs(x-250)/570),a,r(5,13),pick(['#355B2A','#517B30','#699541','#8CB44D','#ADCA62']));
    }
    for(const [x,y] of [[134,349],[349,377],[267,360],[187,395],[400,325]]) for(let k=0;k<3;k++) {
      const a=k*TAU/3;
      oval(x+Math.cos(a)*13,y+Math.sin(a)*12,12,9,'#7BA648',{edge:leafInk,weight:2.2});
    }
    for(const [x,y] of [[176,218],[324,165]]) {
      line([[x-7,y+91],[x+3,y+52],[x-3,y+20],[x,y]],'#496731',3.8);
      flower(x,y,13,'#FDE5A9');
    }
  }
  function mossPatch(x,y,size) {
    for(let i=0;i<24;i++) {
      const t=r(0,TAU), d=r(0,size), xx=x+Math.cos(t)*d,yy=y+Math.sin(t)*d*.48;
      oval(xx,yy,r(4,12),r(3,7),pick(['#647C37','#83A54A','#709943','#9DB45B']),{edge:'#4F5A32',weight:r(.5,1.7),facet:.5});
    }
  }
  function rock() {
    const shape=silhouette([[49,270],[72,196],[135,127],[245,109],[349,132],[407,188],[461,290],[431,360],[322,395],[191,379],[86,349]],.32);
    paint(shape,49,109,412,286,'#8D867C',{weight:8,facet:1.2,dark:'#424047'});
    const faces=[[[73,211],[138,145],[243,119],[332,140],[302,195],[208,243],[114,262]],[[119,271],[209,247],[307,196],[361,176],[411,217],[420,270],[323,309],[213,321]],[[72,278],[109,263],[208,326],[208,371],[97,342]],[[214,330],[325,316],[430,265],[452,289],[424,345],[334,380],[218,369]]];
    faces.forEach((pts,i)=>{
      const xs=pts.map(a=>a[0]),ys=pts.map(a=>a[1]);
      paint(silhouette(pts,.16),Math.min(...xs),Math.min(...ys),Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys),['#BCB3A2','#A69D8B','#79716B','#625D57'][i],{weight:0,facet:1.3});
    });
    line([[84,210],[138,147],[237,121],[302,135]],'#E9DCC1',6);
    line([[121,268],[161,262],[209,241],[229,224],[250,217],[300,190]],'#665A4E',4);
    line([[329,373],[347,338],[356,322],[349,305],[372,288]],'#4F403A',5);
    mossPatch(140,175,59);mossPatch(344,180,51);mossPatch(124,306,33);
  }
  function log(x,y,w,h,burnt=false) {
    const bark=burnt?'#593427':'#87502D';
    const shape=silhouette([[x+12,y+h*.13],[x+w*.29,y+3],[x+w*.48,y+h*.07],[x+w*.71,y+2],[x+w-13,y+h*.05],[x+w,y+h*.3],[x+w-2,y+h*.79],[x+w-16,y+h*.96],[x+w*.56,y+h*.88],[x+w*.32,y+h],[x+8,y+h*.89],[x,y+h*.53]],.38);
    paint(shape,x,y,w,h,bark,{weight:5.4,facet:1.1});
    g.save();g.clip(shape);
    for(let i=0;i<24;i++) {
      const xx=x+r(-.13,.82)*w,yy=y+r(0,h),length=r(.12,.46)*w;
      line(Array.from({length:8},(_,j)=>[xx+length*j/7,yy+Math.sin(i+j*.92)*r(1,h*.11)]),tint(bark,i%4?'#392923':'#DB9B55',r(.42,.78)),r(1,6));
    }
    g.restore();
    const ex=x+w-17,ey=y+h*.51;
    oval(ex,ey,26,h*.46,burnt?'#71422A':'#C78D50',{weight:5});
    for(let i=0;i<4;i++) {
      const points=ring(ex,ey,22-i*4,(h*.39)*(1-i*.18),14,.15);
      line([...points,points[0]],burnt?'#392824':'#7B4A27',2.2);
    }
    oval(ex+3,ey+1,6,h*.11,'#463025',{weight:1});
  }
  function fallenLog() {
    log(54,196,402,120);
    mossPatch(184,225,78);mossPatch(124,241,39);
    for(const [x,y,s] of [[132,277,17],[151,274,13],[143,291,12],[291,281,15]]) {
      oval(x,y+5,s,s*.46,'#DDAB63',{weight:2.6});oval(x-2,y,s,s*.43,'#BF732F',{weight:2.8});
    }
  }
  function rotated(x,y,angle,draw) {g.save();g.translate(x,y);g.rotate(angle);draw();g.restore();}
  function tent() {
    const warm='#EADBC0', shade='#C6B292';
    for(const [x,y,dx,dy] of [[79,136,-26,-33],[435,136,23,-31],[74,366,-23,38],[435,373,24,35]]) {
      line([[x,y],[x+dx*.53,y+dy*.69],[x+dx,y+dy]],ink,5);
      line([[x,y],[x+dx*.5,y+dy*.65],[x+dx,y+dy]],'#CFAC73',2.7);
      oval(x+dx,y+dy,8,6,'#966041',{weight:3});
    }
    const upper=[[77,138],[168,150],[352,146],[437,136],[404,252],[95,250]], lower=[[95,250],[404,252],[440,372],[330,359],[177,370],[73,365]];
    paint(silhouette(upper,.28),75,134,364,119,warm,{weight:6,facet:1.1});
    paint(silhouette(lower,.27),71,249,369,123,shade,{weight:6,facet:1.2});
    for(let j=0;j<28;j++) {
      const x=88+j*12.1;
      for(const y of [150+Math.sin(j*.13)*8,356+Math.sin(j*.27)*4]) line([[x,y],[x+5,y+r(-2,2)]],'#8B7454',2);
    }
    for(const [x,y,xx,yy] of [[84,148,151,228],[421,146,389,218],[80,359,146,285],[428,362,387,280],[220,362,231,297],[319,361,298,321]]) {
      line([[x,y],[mix(x,xx,.43)+9,mix(y,yy,.43)],[xx,yy]],'#9D876B',3.6);
      line([[x+3,y],[mix(x,xx,.43)+13,mix(y,yy,.43)],[xx+4,yy]],'#EFE1C5',2.8);
    }
    board(68,244,375,16,'#97643D',false);
    for(const x of [86,415]) for(let i=0;i<4;i++) line([[x+i*4,243],[x+i*4+2,252],[x+i*4-1,261]],i%2?'#B38952':'#E6C987',2.8);
  }
  function fire() {
    const ashes=oval(256,255,154,144,'#624533',{weight:5,dark:'#362524'});
    g.save();g.clip(ashes);
    g.fillStyle=radial(237,241,130,[[0,'#FAAA4F'],[.51,'#CB612A'],[1,'#533024']]);g.fillRect(78,77,360,360);
    for(let i=0;i<64;i++) {const a=r(0,TAU),d=r(15,131);oval(255+Math.cos(a)*d,253+Math.sin(a)*d,r(3,12),r(2,8),pick(['#FBBD5F','#E76F2C','#A54D34','#552D25']),{weight:1.4});}
    rotated(250,251,-.64,()=>log(-113,-19,225,40,true));
    rotated(249,251,.71,()=>log(-102,-19,196,39,true));
    for(let i=0;i<48;i++) {
      const a=r(0,TAU),d=r(5,103),x=248+Math.cos(a)*d,y=250+Math.sin(a)*d;
      oval(x,y,r(1.3,5),r(1.1,4),pick(['#FF9B30','#FFD56B','#FFAA52']),{weight:0,facet:0});
    }
    g.restore();
    for(let i=0;i<14;i++) {
      const a=i*TAU/14+xJitter(),x=256+Math.cos(a)*153,y=255+Math.sin(a)*146;
      rotated(x,y,a+Math.PI/2,()=>stone(-34,-27,r(60,74),r(48,64),pick(flag),'rock'));
    }
    function xJitter(){return r(-.038,.038);}
  }

  function iron(x,y,w,h) {
    paint(silhouette([[x+4,y],[x+w-2,y+2],[x+w,y+h*.51],[x+w-4,y+h],[x+1,y+h-3],[x-2,y+h*.48]],.28),x,y,w,h,'#625953',{weight:3.6,facet:1.18,light:'#D3B99A',dark:'#312728'});
  }
  function tabletop(x,y,w,h,rows=4,brackets=true) {
    board(x-4,y-3,w+8,h+6,'#784624');
    for(let j=0;j<rows;j++) board(x,y+j*h/rows,w,h/rows,pick(['#B87841','#C38B54','#B57945','#AC703D']));
    for(const a of [x+9,x+w-38]) for(const b of [y+6,y+h-28]) {
      if(brackets) {iron(a,b,28,20);rivet(a+8,b+9,3.9);rivet(a+20,b+11,3.7);}
      else rivet(a+11,b+8,4.3);
    }
  }
  function table() {tabletop(46,150,420,211);}
  function bench() {tabletop(39,210,434,94,2,false);}
  function stool() {
    for(let i=0;i<3;i++) rotated(256,256,i*TAU/3+.3,()=>board(-24,92,48,85,'#804C2A'));
    const mask=oval(256,250,150,148,'#8B512C',{weight:7});
    g.save();g.clip(mask);
    for(let i=0;i<5;i++) board(100,104+i*59,312,60,pick(oakWood));
    g.restore();
    const rim=ring(256,250,140,138,24,.025);
    line(rim.slice(10,19),'#F2C087',7);
    line(rim.slice(0,10),'#694128',5);
    for(let i=0;i<3;i++){const a=i*TAU/3; rivet(256+Math.cos(a)*107,250+Math.sin(a)*107,6);}
  }
  function stew(x,y,a,handles=false) {
    if(handles) for(const sign of [-1,1]) {
      oval(x+a*sign,y,a*.27,a*.33,'#706356',{weight:4.8});
      oval(x+a*sign*1.09,y,a*.13,a*.18,'#392F2D',{weight:2});
    }
    oval(x,y,a,a*.96,handles?'#4D4541':'#835D3D',{weight:Math.max(2.8,a*.067),facet:1.1});
    const inner=oval(x,y,a*.80,a*.77,'#A44C24',{weight:Math.max(2.2,a*.045),dark:'#6B352A',light:'#FCCD76'});
    g.save();g.clip(inner);
    g.fillStyle=radial(x-a*.30,y-a*.34,a*1.14,[[0,'#E39443'],[.51,'#BA5C2C'],[1,'#83391D']]);
    g.fillRect(x-a,y-a,a*2,a*2);
    for(let i=0;i<Math.max(14,a*.49);i++) {
      const theta=r(0,TAU), radius=r(.08,.70)*a,xx=x+Math.cos(theta)*radius,yy=y+Math.sin(theta)*radius;
      const color=pick(['#D9994E','#E6B768','#AD602C','#B67D42','#809150','#CC6B38']);
      oval(xx,yy,r(.028,.10)*a,r(.021,.068)*a,color,{weight:r(.8,2.7),facet:.35});
    }
    for(let i=0;i<9;i++) {
      const t=r(0,TAU),d=r(.2,.69)*a;
      const xx=x+Math.cos(t)*d,yy=y+Math.sin(t)*d;
      line([[xx-3,yy],[xx-1,yy-4],[xx+3,yy-3]],'#EFAC62',1.8);
    }
    g.restore();
    line([[x-a*.86,y-a*.18],[x-a*.69,y-a*.59],[x-a*.44,y-a*.78],[x-a*.12,y-a*.89],[x+a*.24,y-a*.83]],'#C9AF8D',Math.max(2,a*.045));
  }
  function basin(x,y,a,ry,wood=false) {
    oval(x,y,a,ry,wood?'#524943':'#9A9182',{weight:5,facet:1.15});
    oval(x,y,a*.91,ry*.89,wood?'#B57740':'#B6AA94',{weight:3.4,dark:'#55535A'});
    for(let j=0;j<18;j++) if(wood) {
      const t=j*TAU/18;
      line([[x+Math.cos(t)*a*.74,y+Math.sin(t)*ry*.73],[x+Math.cos(t+.006)*a*.82,y+Math.sin(t+.006)*ry*.81],[x+Math.cos(t)*a*.90,y+Math.sin(t)*ry*.87]],'#613922',2.3);
      if(j%3===0) rivet(x+Math.cos(t)*a*.965,y+Math.sin(t)*ry*.953,3.3);
    }
    const water=oval(x,y,a*.76,ry*.74,'#4E9BB0',{weight:4.1,light:'#BCE9D4',dark:'#235A73'});
    g.save();g.clip(water);
    for(let i=0;i<24;i++) {
      const q=r(-.85,.85),yy=y+q*ry,xx=x+r(-.8,.65)*a,l=r(.12,.59)*a;
      line([[xx,yy],[xx+l*.21,yy-ry*.068],[xx+l*.49,yy-ry*.01],[xx+l*.77,yy+ry*.017],[xx+l,yy-ry*.026]],pick(['#80C1BD','#AFE6D9','#43859D','#65ADC0']),r(1.1,3.9));
    }
    g.restore();
  }
  function loaf(x,y,w,h,sliced=false) {
    oval(x,y,w*.52,h*.54,'#A6592C',{weight:4});
    oval(x-2,y-4,w*.48,h*.47,'#CD8537',{weight:1.9,dark:'#A95228'});
    for(let i=0;i<4;i++) {
      const xx=x+(i-1.5)*w*.19;
      line([[xx-w*.07,y-h*.28],[xx-w*.03,y-h*.10],[xx+w*.025,y+h*.04],[xx+w*.06,y+h*.20]],'#854627',5.2);
      line([[xx-w*.065,y-h*.31],[xx-w*.02,y-h*.12],[xx+w*.047,y+h*.035]],'#F4C476',3.9);
    }
    if(sliced) for(let i=0;i<3;i++) {
      oval(x+w*.37+i*8,y+h*.15+i*8,w*.16,h*.36,'#AB6333',{weight:2.6});
      oval(x+w*.37+i*8,y+h*.12+i*8,w*.128,h*.28,'#ECCC90',{weight:1.7});
    }
  }
  function fabric(x,y,w,h,color) {
    const pts=[[x+3,y+4],[x+w*.31,y+1],[x+w*.65,y+4],[x+w-4,y],[x+w,y+h*.24],[x+w-4,y+h*.72],[x+w,y+h-1],[x+w*.64,y+h-3],[x+w*.38,y+h],[x+1,y+h-4],[x+5,y+h*.59],[x,y+h*.21]];
    paint(silhouette(pts,.39),x,y,w,h,color,{weight:4.3,facet:.7,dark:'#565052'});
    for(let j=0;j<8;j++) {
      const a=r(.10,.88),b=r(.12,.87),xx=x+a*w,yy=y+b*h,k=r(.08,.27)*w;
      line([[xx-k*.30,yy+2],[xx,yy-3],[xx+k*.38,yy-1],[xx+k*.58,yy+3]],tint(color,j%2?'#F7E8C0':'#625647',.55),r(1.3,4.3));
    }
  }
  function plate(x,y,a,color) {
    oval(x,y,a,a*.92,color,{weight:4.2});
    oval(x,y,a*.71,a*.65,tint(color,'#E5D4B1',.52),{weight:2,edge:'#806A55'});
    for(let i=0;i<13;i++) {const t=i*TAU/13;oval(x+Math.cos(t)*a*.84,y+Math.sin(t)*a*.76,2.6,2,'#8D6550',{weight:0,facet:0});}
  }
  function feast() {
    rotated(150,269,-.12,()=>fabric(-93,-60,151,102,'#D7C8A3'));
    board(249,227,216,92,'#A7713C');
    plate(127,245,76,'#BAA786');plate(137,239,60,'#D1B897');
    stew(241,249,65);
    loaf(371,283,139,60);
    oval(389,189,47,40,'#AC783C',{weight:3});
    oval(408,175,18,14,'#BA8A48',{weight:3});
    oval(387,186,35,32,'#D2A052',{weight:4});
    oval(385,185,26,24,'#7F482A',{weight:2.7});
    line([[370,184],[376,175],[386,173],[397,180]],'#FFE1A5',5.6);
    for(let i=0;i<3;i++) line([[213+i*22,212],[207+i*23,201],[216+i*22,190],[217+i*23,178]],'#E5D4A4AA',4.6);
  }
  function counter() {
    tabletop(38,180,435,153,3,false);
    basin(130,254,71,59);
    rotated(304,252,-.055,()=>{board(-78,-52,151,104,'#A97641');loaf(-7,5,90,53,true);for(let i=0;i<8;i++) fallenLeaf(r(-61,-37),r(-39,-22),r(9,16),r(0,TAU),pick(['#678748','#8C9C51','#526E37']));});
    rotated(421,254,.10,()=>{
      fabric(-24,-41,47,83,'#D1C099');
      oval(0,-38,24,13,'#E6D5B4',{weight:3.5});
      oval(0,-39,13,7,'#A48C6A',{weight:2.3});
    });
  }
  function linenPillow() {
    const shape=new Path2D();
    shape.moveTo(-35,-59);
    shape.bezierCurveTo(-12,-63,13,-61,31,-66);
    shape.quadraticCurveTo(40,-69,40,-52);
    shape.bezierCurveTo(45,-22,37,20,43,49);
    shape.quadraticCurveTo(46,63,32,62);
    shape.bezierCurveTo(8,60,-12,65,-32,61);
    shape.quadraticCurveTo(-45,61,-43,48);
    shape.bezierCurveTo(-38,15,-48,-17,-45,-44);
    shape.quadraticCurveTo(-45,-58,-35,-59);
    shape.closePath();
    paint(shape,-45,-63,90,126,'#EEE2C6',{
      weight:4,facet:.24,light:'#FFF6DE',dark:'#9E825F',warm:.76,
    });
    line([[-39,-19],[-34,-13],[-30,-5],[-27,5]],'#A79070',1.9);
    line([[-37,23],[-32,19],[-25,17],[-19,17]],'#9E8969',2.0);
    line([[-33,28],[-28,25],[-22,23],[-16,23]],'#F9EED5',2.2);
    line([[38,31],[32,34],[26,40],[22,49]],'#9E8969',2.2);
    line([[36,28],[30,31],[25,36],[21,42]],'#F6EBD2',2.1);
  }
  function bed() {
    tabletop(42,137,426,234,5,false);
    board(47,149,414,211,'#805232');
    fabric(62,153,378,203,'#D4BF9E');
    fabric(60,153,272,204,'#6B8353');
    for(let j=0;j<5;j++) {
      const yy=164+j*43;
      line([[63,yy],[102,yy+4],[158,yy-1],[206,yy+2],[275,yy-1],[326,yy+2]],'#566846',4.3);
      line([[64,yy+3],[101,yy+8],[153,yy+2],[205,yy+6],[270,yy+4],[326,yy+7]],'#A1A675',3.2);
    }
    for(let i=0;i<5;i++) {
      const x=99+i*51;
      line([[x,154],[x+3,199],[x-3,247],[x+1,295],[x-2,354]],'#4E6341',3.6);
    }
    fabric(64,154,29,201,'#AD674E');
    for(let j=0;j<19;j++) line([[70,164+j*10],[78,163+j*10]],'#E0A478',1.7);
    rotated(388,247,-.06,linenPillow);
    board(441,144,27,220,'#905629',false);
    for(const y of [156,352]) rivet(454,y,8);
  }
  function barrel() {
    oval(256,256,173,170,'#615750',{weight:7.8,facet:1.1});
    const mask=oval(256,256,149,146,'#93623A',{weight:4.7});
    g.save();g.clip(mask);
    for(let j=0;j<6;j++) board(100,109+j*49,312,50,pick(oakWood));
    g.restore();
    const pts=ring(256,256,160,157,34,.018);
    line(pts.slice(16,27),'#D4B48D',5);
    for(let j=0;j<10;j++){const t=j*TAU/10;rivet(256+Math.cos(t)*159,256+Math.sin(t)*156,5);}
    oval(280,249,25,23,'#80502B',{weight:4});oval(278,245,15,13,'#BA8250',{weight:2.8});
  }
  function crate() {
    const w=344,x=84,y=83;
    tabletop(x,y,w,w,6,false);
    const sy=w-15;
    for(const yy of [y+3,y+w-26]) board(x+2,yy,w-4,24,'#B17B47');
    for(const xx of [x+25,x+w-2]) rotated(xx,y+7,Math.PI/2,()=>board(0,0,sy,24,'#A66D39'));
    rotated(256,256,Math.PI/4,()=>board(-225,-19,450,38,'#BA824E'));
    rotated(256,256,-Math.PI/4,()=>board(-224,-18,448,36,'#C08C55'));
    for(const xx of [102,409]) for(const yy of [103,409]) {iron(xx-12,yy-12,24,24);rivet(xx,yy,5);}
  }
  function sack() {
    const pts=[[148,104],[197,89],[236,114],[274,110],[325,85],[364,110],[341,159],[345,188],[402,263],[407,346],[370,406],[255,426],[148,406],[108,350],[116,272],[170,185],[172,160]];
    const path=silhouette(pts,.56);
    paint(path,108,85,299,341,'#BC9865',{weight:7,facet:1.15,light:'#F5D8A2'});
    g.save();g.clip(path);
    for(let j=0;j<36;j++) {
      const x=r(108,388),y=r(95,408),c=j%2?'#CDAA79':'#9A764F';
      line([[x,y],[x+7,y+2],[x+15,y+1]],c,1.8);
      line([[x+8,y-5],[x+7,y],[x+9,y+7]],c,1.4);
    }
    for(let i=0;i<12;i++) {
      const x=158+i*17,xx=206+i*9,yy=207+Math.sin(i*.29)*65;
      line([[xx,169],[xx+(x-xx)*.45,195],[x,yy],[x-r(-6,6),yy+40]],i%2?'#E0BE8B':'#946A45',r(2.3,6.1));
    }
    for(let i=0;i<24;i++){const y=208+i*7.2,x=361+Math.sin(i*.14)*20;line([[x-3,y+3],[x+5,y-1]],'#805B3D',2.7);}
    g.restore();
    for(let j=0;j<6;j++) line([[175,155+j*2.6],[221,165+j*3],[294,165+j*3],[342,154+j*2.6]],j%2?'#DFC48B':'#725034',4.2);
    const knot=ring(261,168,25,10,13,.14);
    line([...knot,knot[0]],'#E4C58D',4.6);
    line([[264,171],[253,192],[231,210]],'#E4C58D',4.4);
  }
  function lantern() {
    for(const angle of [0,Math.PI/2,Math.PI,Math.PI*1.5]) rotated(256,256,angle,()=>{
      oval(0,-159,41,45,'#61503B',{weight:6});
      oval(0,-171,22,18,'#402D27',{weight:4});
    });
    oval(256,256,164,164,'#80603F',{weight:8,light:'#F4C980'});
    oval(256,256,142,140,'#AD7038',{weight:6});
    const glass=oval(256,256,119,116,'#A95B2C',{weight:4});
    g.save();g.clip(glass);
    g.fillStyle=radial(244,242,129,[[0,'#FFF3BF'],[.29,'#FFD97A'],[.62,'#FF9E38'],[1,'#713825']]);g.fillRect(120,120,275,275);
    const flame=silhouette([[253,184],[275,226],[285,262],[268,298],[232,301],[219,276],[231,240],[246,224]],.77);
    paint(flame,219,184,67,118,'#FDD874',{edge:'#DB8B3A',weight:3.5,light:'#FFF8E0'});
    oval(248,271,13,22,'#FFF3C5',{weight:0,facet:0});
    g.restore();
    for(let i=0;i<4;i++){
      const t=Math.PI/4+i*Math.PI/2;
      rotated(256,256,t,()=>{iron(-7,-147,14,80);rivet(0,-132,5);line([[-3,-136],[-5,-114],[-3,-78]],'#CC9E62',3);});
    }
    const arc=ring(256,256,148,147,28,.014);
    line(arc.slice(13,22),'#DBB375',7);
  }
  function roll(x,y,w,h,color='#637849') {
    fabric(x,y,w,h,color);
    for(let i=0;i<9;i++){const yy=y+8+i*(h-14)/8;line([[x+7,yy],[x+w*.29,yy-1],[x+w*.68,yy+2],[x+w-6,yy]],tint(color,i%2?'#E4D4A3':'#423D2C',.4),r(2,3.8));}
    oval(x+w-7,y+h*.5,h*.24,h*.49,color,{weight:4.7});
    const points=Array.from({length:31},(_,i)=>{const a=i*.49,k=1-i/34;return [x+w-7+Math.cos(a)*h*.185*k,y+h*.5+Math.sin(a)*h*.419*k];});
    line(points,tint(color,'#3C3428',.59),3.2);
    for(const at of [.23,.67]) {
      const xx=x+w*at;
      fabric(xx,y-5,w*.065,h+10,'#815234');
      rivet(xx+w*.031,y+h*.7,3.5);
    }
  }
  function pack(withRoll) {
    const pts=[[181,163],[233,143],[287,147],[343,165],[371,224],[388,337],[350,401],[255,421],[173,403],[125,358],[135,240]];
    for(const x of [174,314]) {
      oval(x,274,55,143,'#74472E',{weight:6});
      oval(x,273,31,115,'#453126',{weight:4});
    }
    paint(silhouette(pts,.63),125,143,263,279,'#9A653D',{weight:7,facet:1.15});
    fabric(171,249,171,137,'#AE7545');
    fabric(149,175,214,110,'#B88351');
    for(let i=0;i<16;i++) line([[163+i*12,263],[168+i*12,262]],'#E0B87F',2);
    for(const x of [185,294]) {
      fabric(x,183,28,154,'#774A32');
      oval(x+14,280,22,20,'#CAA05C',{weight:4});
      oval(x+14,280,13,11,'#61412D',{weight:2.6});
      line([[x+13,270],[x+13,278],[x+15,291]],'#E1B97B',3.3);
      for(let i=0;i<3;i++) oval(x+14,306+i*8,2,2,'#452D24',{weight:0,facet:0});
    }
    if(withRoll) roll(108,102,281,94);
  }
  function mapRoll() {
    rotated(255,256,-.29,()=>{
      const parchment='#E7CCA0';
      fabric(-163,-66,329,132,parchment);
      oval(-153,0,27,66,'#C8A57A',{weight:4.6});
      oval(155,0,30,66,'#D8B685',{weight:4.3});
      oval(155,0,19,48,'#AA8055',{weight:3.3});oval(155,0,10,29,parchment,{weight:2.3});
      for(let i=0;i<5;i++) line([[-9+i*3,-69],[-16+i*3,-23],[-12+i*3,22],[-15+i*3,68]],i%2?'#D6B382':'#805C39',3.2);
      for(const side of [-1,1]){const pts=ring(-13+side*17,-6,18,10,13,.08);line([...pts,pts[0]],'#936B43',3.4);}
      line([[-13,-7],[3,14],[26,30]],'#936B43',3.3);
    });
  }
  function sign() {
    rotated(255,256,.12,()=>{
      rotated(17,0,Math.PI/2,()=>board(-180,-20,360,40,'#855332'));
      const pts=[[-159,-94],[70,-96],[103,-105],[167,-54],[106,0],[77,-7],[-155,-11],[-162,-48]];
      const path=silhouette(pts,.2);
      paint(path,-161,-106,329,109,'#B78047',{weight:6});
      g.save();g.clip(path);
      for(let i=0;i<14;i++){const y=r(-102,-6);line([[-165,y],[-70,y+3],[26,y-1],[96,y+2],[161,y-4]],i%3?'#92582E':'#D6A971',r(1,3.4));}
      g.restore();
      line([[-138,-86],[-52,-92],[61,-90],[102,-97]],'#F0C27E',5);
      line([[-61,-51],[-19,-48],[24,-48],[75,-51]],'#734D33',7);
      line([[53,-71],[61,-64],[77,-51],[64,-42],[54,-31]],'#734D33',6.2);
      for(const y of [-78,-27])rivet(9,y,5.6);
    });
  }

  function stove() {
    stone(47,47,418,418,'#807365');
    for (const [x,y,w,h] of [
      [49,48,95,82],[145,48,103,81],[250,48,121,80],[372,48,91,83],
      [49,131,78,125],[49,258,78,124],[384,132,79,116],[384,250,79,134],
      [49,383,110,79],[160,383,98,80],[259,384,104,79],[365,385,98,78],
    ]) stone(x,y,w,h,pick(['#B29F84','#A89681','#C1AD91','#AA9B89']));

    const hob = silhouette([[125,129],[252,125],[379,129],[388,244],[384,380],[248,386],[124,380],[121,243]],.19);
    paint(hob,121,126,268,260,'#5F5550',{ weight:7, facet:1.14, dark:'#302825', light:'#AE947D' });
    line([[131,373],[128,249],[132,138],[246,134],[376,138]],'#A58A6B',3.6);
    for (const [x,y] of [[136,140],[253,137],[374,142],[134,263],[374,251],[136,371],[249,373],[374,373]]) rivet(x,y,4.5);

    const grate = oval(190,303,49,49,'#70402C',{ weight:5, light:'#D29C66' });
    g.save();
    g.clip(grate);
    g.fillStyle = radial(186,300,55,[[0,'#FFF0B3'],[.46,'#FFAE53'],[.78,'#C35C32'],[1,'#643829']]);
    g.fillRect(138,250,105,105);
    for (let i=0;i<28;i++) {
      oval(r(148,229),r(261,345),r(2,7),r(1.5,5),pick(['#E8853E','#FFD986','#A2553B']),{ weight:0, facet:.35 });
    }
    for (const x of [165,190,215]) iron(x-3,254,7,97);
    iron(140,299,97,7);
    g.restore();
    const rim = ring(190,303,50,49,28,.012);
    line(rim.slice(13,24),'#D0A679',4.4);

    oval(188,190,41,39,'#7E6E5E',{ weight:5 });
    oval(188,190,32,31,'#564B43',{ weight:3.4 });
    oval(188,190,21,20,'#4A3E36',{ weight:2.2 });
    stew(304,194,49,true);
    rotated(306,306,.75,()=>{
      iron(39,-7,52,14);
      oval(85,0,5,3,'#342A26',{ weight:1.6 });
      oval(0,0,49,45,'#5F5550',{ weight:5.6, light:'#CAB19B' });
      oval(0,0,37,32,'#544B43',{ weight:3.4, dark:'#413633' });
      line([[-29,1],[-22,-13],[-3,-19],[16,-16]],'#9D8674',3.2);
    });
  }

  function altar() {
    stone(54,146,404,227,'#988272','block',{ weight:6.4, light:'#DDC598' });
    stone(66,151,380,205,'#BAA180','block',{ weight:5, light:'#E2CCA4' });
    stone(78,163,356,177,'#CBB292','block',{ weight:3.8, warm:.34, detailAlpha:.55 });
    line([[89,185],[92,180],[175,176],[335,178],[421,183]],'#F1D9AA',4.7);
    line([[87,321],[184,328],[331,327],[419,320]],'#8F7159',6.8);
    const runes = [
      [[-6,6],[0,-7],[6,6],[0,1],[-6,6]],
      [[0,7],[0,-7],[-6,-1],[0,3],[6,-3]],
      [[-5,-6],[5,-6],[-1,0],[5,6],[-5,6]],
    ];
    for (const y of [191,309]) for (const x of [103,123,145,167,344,367,388,409]) {
      const rune = pick(runes);
      line(rune.map(([a,b])=>[x+a+1,y+b+1]),'#DFC298',2.4);
      line(rune.map(([a,b])=>[x+a,y+b]),'#836652',2.2);
    }
    fabric(201,145,111,211,'#A35647');
    for (const x of [211,301]) line([[x,151],[x+2,201],[x-1,254],[x+1,349]],'#D9A86D',3.7);
    for (const y of [158,341]) {
      line([[209,y],[241,y+2],[272,y-1],[305,y]],'#E3BC80',4.4);
      for (let i=0;i<19;i++) line([[207+i*5.3,y+7],[208+i*5.3,y+10]],'#784139',2.2);
    }
    const diamond = [[256,222],[277,250],[256,277],[234,250],[256,222]];
    line(diamond,'#82483B',6.2);
    line(diamond,'#D4A36B',3.5);
    oval(256,250,5,5,'#EAD098',{ edge:'#914D3A', weight:1.7 });
  }

  function sarcophagus() {
    const outer = [[49,204],[93,155],[286,150],[434,162],[466,193],[466,317],[429,350],[285,361],[90,356],[47,312]];
    paint(silhouette(outer,.21),47,150,419,211,'#918778',{ weight:7, dark:'#615A53' });
    const bevel = [[60,212],[98,165],[282,157],[425,170],[454,196],[452,309],[422,338],[283,347],[97,344],[60,305]];
    paint(silhouette(bevel,.20),60,158,394,189,'#B2A796',{ weight:4.4, light:'#E1D3B5' });
    const lid = [[81,217],[112,181],[285,175],[408,184],[432,205],[431,303],[408,324],[284,330],[111,326],[81,300]];
    paint(silhouette(lid,.16),81,175,351,155,'#C7BBA5',{ weight:4.7, light:'#F6E2BB', dark:'#8F877E' });
    line([[88,219],[114,185],[285,180],[402,189]],'#E9DCC0',5.4);
    line([[90,300],[116,321],[273,325],[404,319]],'#9C8873',4.3);
    const cross = [[151,235],[201,236],[201,209],[223,208],[224,236],[380,235],
      [382,262],[224,263],[223,290],[201,292],[201,264],[149,264]];
    paint(silhouette(cross,.22),149,208,233,84,'#B2A28C',{ edge:'#917C66', weight:4.6, light:'#E7DDC0', facet:.51 });
    line([[154,239],[205,240],[205,212],[220,212]],'#E8D9BB',3.1);
    line([[225,241],[283,240],[375,239]],'#E5D6B6',3.1);
    line([[411,185],[396,202],[399,213],[388,225]],'#837868',3.1);
    line([[113,318],[125,306],[125,296],[144,289]],'#87786A',3.4);
    line([[347,313],[360,310],[370,315]],'#A39682',3);
  }

  function chest() {
    const shell = silhouette([[69,177],[110,134],[250,123],[399,134],[445,166],[455,272],
      [444,353],[406,379],[101,379],[61,346],[57,255]],.42);
    paint(shell,57,123,398,256,'#A26B40',{ weight:7.2, light:'#F1C77F', dark:'#55372B' });
    g.save();
    g.clip(shell);
    for (let i=0;i<8;i++) board(60,127+i*31,391,32,pick(oakWood),i%3===1);
    g.fillStyle = gradient(0,131,0,231,[[0,'#502A225C'],[.24,'#EBB86A54'],[.47,'#F4C57831'],[1,'#40261986']]);
    g.fill(shell);
    line([[61,314],[146,323],[251,327],[372,324],[450,313]],'#45302A',9);
    for (const x of [130,373]) {
      const strap = [[x-14,133],[x+10,130],[x+24,196],[x+25,294],[x+14,376],
        [x-15,379],[x-6,294],[x-6,201]];
      paint(silhouette(strap,.24),x-15,129,40,250,'#857465',
        { weight:5.1, light:'#E5C482', dark:'#403333', facet:1.08 });
      line([[x-11,139],[x-2,201],[x-2,295],[x-11,369]],'#CAB182',4.2);
      for (const y of [153,202,301,352]) rivet(x+(y>190&&y<320 ? 8 : 0),y,4.6);
    }
    g.restore();
    const clasp = silhouette([[227,297],[281,298],[288,319],[283,351],[256,364],[230,350],[223,320]],.33);
    paint(clasp,224,296,64,68,'#BE9657',{ weight:5.8, light:'#FFE1A1', dark:'#553922' });
    oval(256,325,7,8,'#4A3327',{ weight:2.1 });
    line([[255,327],[254,337],[251,342]],'#4A3327',5.2);
    for (const x of [235,277]) rivet(x,310,3.8);
  }

  function bookshelf() {
    const top = silhouette([[43,193],[107,189],[389,190],[466,193],[469,311],[426,320],[97,318],[42,314]],.13);
    paint(top,42,188,427,132,'#785131',{ weight:6.7, light:'#C5955F', dark:'#4E3025' });
    board(49,200,414,112,'#62412E');
    const colors = ['#874E47','#9D6444','#5A6E55','#4C6769','#B08A50','#72536B'];
    for (const [left,right] of [[64,179],[195,315],[331,452]]) {
      let x = left;
      while (x < right-7) {
        const w = Math.min(r(10,21),right-x), h = r(49,73), y = 291-h;
        const color = pick(colors);
        const cover = silhouette([[x,y+1],[x+w-1,y],[x+w,y+h-2],[x+1,y+h]],.07);
        paint(cover,x,y,w,h,color,{ edge:'#362820', weight:2.5, facet:.6, warm:.42 });
        line([[x+2,y+3],[x+2,y+h*.4],[x+2,y+h-3]],tint(color,cream,.5),1.7);
        for (const band of [y+9,y+14,281,286]) {
          line([[x+1,band],[x+w*.52,band-1],[x+w-1,band]],tint(color,'#E5B778',.68),2.3);
        }
        const label = silhouette([[x+3,y+24],[x+w-3,y+24],[x+w-3,y+32],[x+3,y+32]],.08);
        g.fillStyle = tint(color,'#E1C98A',.62);
        g.fill(label);
        line([[x+4,y+28],[x+w*.51,y+29],[x+w-4,y+28]],tint(color,'#493828',.71),1.5);
        x += w+r(1.5,4);
      }
    }
    board(46,191,422,21,'#BB8553',false);
    board(45,294,423,22,'#99663D',false);
    for (const x of [44,181,318,454]) {
      rotated(x+7,246,Math.PI/2,()=>board(-50,-6,112,14,'#A56E42',false));
      rivet(x+6,205,4.5);
      rivet(x+6,303,4.2);
    }
  }

  function candles() {
    const dish = oval(257,264,170,164,'#967140',{ weight:7.2, light:'#E4BC72', dark:'#5B3F32' });
    oval(257,264,151,145,'#B99656',{ weight:5, dark:'#715239' });
    const rim = ring(257,264,159,152,34,.023);
    line(rim.slice(15,28),'#E6C588',5.6);
    g.save();
    g.clip(dish);
    for (const [x,y,radius,shift] of [[205,223,43,-4],[301,202,32,-1],[278,296,50,6],[174,292,25,3],[343,278,23,5]]) {
      g.fillStyle = radial(x,y,radius*1.75,[[0,'#FFE5A5B3'],[.48,'#F5C56C62'],[1,'#E9AA5600']]);
      g.fillRect(x-radius*1.8,y-radius*1.8,radius*3.6,radius*3.6);
      oval(x+4,y+6,radius*.9,radius*.69,'#9A703D',{ edge:'#6E4A34', weight:3.3 });
      const wax = silhouette(ring(x,y,radius,radius*.88,16,.19),.78);
      paint(wax,x-radius,y-radius,2*radius,2*radius,'#EAD59C',
        { edge:'#AD814A', weight:4.5, light:'#FFF5CC', dark:'#A5834D', warm:.58 });
      oval(x,y,radius*.47,radius*.39,'#D8B26E',{ edge:'#C39B58', weight:2 });
      line([[x-3,y+5],[x+1,y-2],[x+shift,y-7]],'#61412C',4);
      const flame = silhouette([[x+shift,y-radius*.65],[x+10,y-13],[x+10,y],[x+1,y+5],[x-9,y],[x-10,y-9]],.62);
      paint(flame,x-11,y-radius*.65,22,radius*.65+5,'#FFBF52',
        { edge:'#D7873D', weight:2.4, light:'#FFF6C0', dark:'#DB963D', facet:.25 });
      oval(x+shift*.5,y-4,4,7,'#FFF4B7',{ weight:0, facet:0 });
    }
    g.restore();
  }

  function pillar() {
    const cap = (rx,ry) => [
      [256-rx*.44,256-ry],[256+rx*.44,256-ry],[256+rx,256-ry*.42],
      [256+rx,256+ry*.42],[256+rx*.44,256+ry],[256-rx*.44,256+ry],
      [256-rx,256+ry*.42],[256-rx,256-ry*.42],
    ];
    const skirting = cap(181,174), lip = cap(166,158), top = cap(131,124);
    paint(silhouette(skirting,.14),75,82,362,348,'#91816D',{ weight:8.1, dark:'#64574F' });
    for (let i=0;i<lip.length;i++) {
      const next = (i+1)%lip.length;
      const color = ['#C3B29A','#A19584','#887A6B','#9C8974','#A59584','#BAA789','#BFAB8F','#D3C3A4'][i];
      paint(silhouette([lip[i],lip[next],top[next],top[i]],.05),89,96,334,320,color,{ weight:3.2, facet:.52 });
    }
    paint(silhouette(top,.13),125,131,262,248,'#C8BAA2',{ weight:4.4, light:'#E9DFC0', dark:'#8D8279' });
    const ringCut = cap(103,96);
    line([...ringCut,ringCut[0]],'#9B8C7A',4.9);
    line([...ringCut,ringCut[0]].map(([x,y])=>[x+1,y+3]),'#DFD0B3',3.4);
    for (const [x,y] of [[173,146],[346,172],[371,293],[291,363],[160,322]]) {
      line([[x+11,y-12],[x+5,y-4],[x+1,y],[x+2,y+13],[x-8,y+20]],'#8C7C6D',3.4);
    }
    for (let i=0;i<25;i++) {
      const x = r(184,332), y = r(183,329);
      line([[x-2,y],[x+1,y-1],[x+r(2,6),y+r(-1,3)]],pick(['#A99B87','#DBCFB6','#9D917D']),r(.85,2.5));
    }
  }

  const recipes = {
    'meadow-grass':meadow,'river-water':water,'wood-planks':floorboards,
    'cabin-timber':timberPlanks,'stone-flags':()=>paving('floor'),'masonry-wall':()=>paving('wall'),
    'dirt-gravel':()=>ground('dirt'),'forest-moss':()=>ground('moss'),'forest-loam':()=>ground('loam'),
    'dungeon-stone':()=>paving('dungeon'),cobblestone:cobbles,'volcanic-ash':ash,'lava-crust':lava,
    'tavern-stove':stove,'tree-oak':()=>oak(false),'tree-oak-var2':()=>oak(true),'tree-pine':pine,'tree-willow':willow,
    'shrub-bush':shrub,'fern-tuft':fern,'grass-tuft':grass,boulder:rock,'fallen-log':fallenLog,'camp-tent':tent,campfire:fire,
    'tavern-table':table,'wooden-bench':bench,'three-leg-stool':stool,tableware:feast,'kitchen-counter':counter,'straw-bed':bed,
    barrel,'open-cask':()=>basin(256,256,175,170,true),'cross-crate':crate,'grain-sack':sack,cauldron:()=>stew(256,256,166,true),
    'iron-lantern':lantern,'camp-gear':()=>pack(true),rucksack:()=>pack(false),bedroll:()=>roll(66,183,375,146),
    'map-roll':mapRoll,'trail-sign':sign,
    'stone-altar':altar,sarcophagus,'treasure-chest':chest,bookshelf,'candle-cluster':candles,'stone-pillar':pillar,
  };
  function inspect(c,surface,name) {
    const px=context(c).getImageData(0,0,S,S).data;
    let clear=0, opaque=0, partial=0;
    for(let i=3;i<px.length;i+=4) {
      if(px[i]===0) clear++;
      else if(px[i]===255) opaque++;
      else partial++;
    }
    const channels=(x,y)=>4*(y*S+x);
    if(!surface) {
      if(!clear || !opaque || !partial) throw Error('Invalid alpha distribution on '+name);
      for(let a=0;a<S;a++) for(const i of [channels(a,0),channels(a,S-1),channels(0,a),channels(S-1,a)]) {
        if(px[i+3]) throw Error('Clipped silhouette on '+name);
      }
      let left=S, top=S, right=0, bottom=0;
      for(let y=0;y<S;y++) for(let x=0;x<S;x++) {
        if (px[channels(x,y)+3]<42) continue;
        left = Math.min(left,x); right = Math.max(right,x);
        top = Math.min(top,y); bottom = Math.max(bottom,y);
      }
      return { coverage: { x:left, y:top, width:right-left+1, height:bottom-top+1 } };
    }
    if(opaque!==S*S) throw Error('Surface alpha on '+name);
    const delta = (a,b) => (Math.abs(px[a]-px[b])+Math.abs(px[a+1]-px[b+1])+Math.abs(px[a+2]-px[b+2]))/3;
    let seamX=0,seamY=0,interiorX=0,interiorY=0;
    for(let y=0;y<S;y++) for(let x=0;x<S;x++) {
      const a=channels(x,y);
      if(x===S-1) seamX+=delta(a,channels(0,y));
      else interiorX+=delta(a,channels(x+1,y));
      if(y===S-1) seamY+=delta(a,channels(x,0));
      else interiorY+=delta(a,channels(x,y+1));
    }
    const seams = [seamX/S,seamY/S], neighbors = [interiorX/(S*(S-1)),interiorY/(S*(S-1))];
    if (seams.some((value,i)=>value>Math.max(4,neighbors[i]*2))) throw Error('Visible tile boundary on '+name);
    return { seam:[seams[0],neighbors[0],seams[1],neighbors[1]].map(x=>x.toFixed(2)) };
  }
  window.renderTabletop = (name, kind) => {
    const source=canvas(H);
    g=context(source);g.scale(2,2);
    salt=[...name].reduce((a,b)=>Math.imul(a^b.charCodeAt(0),16777619),2166136261);
    random=rng(salt);
    recipes[name]();
    const surface = kind === 'material';
    pigment(surface);
    const c=canvas(S), cg=context(c);
    cg.imageSmoothingEnabled=true;cg.imageSmoothingQuality='high';cg.drawImage(source,0,0,S,S);
    return { width:c.width, height:c.height, png:c.toDataURL('image/png'), ...inspect(c,surface,name) };
  };
}

await build();
