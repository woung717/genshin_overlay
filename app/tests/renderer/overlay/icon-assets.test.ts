import {it,expect,vi} from 'vitest';
import {readFileSync,existsSync} from 'node:fs';
import path from 'node:path';
import manifest from '../../../assets/marker-icons.json';
import {IconTextureCache,markerIconPath} from '../../../src/overlay/iconAssets';
import {HOYOLAB_MAP_IDS} from '../../../electron/hoyolab/browser-focus';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const CACHE_CALL_COUNT=1000;

it('has an official bundled icon for every existing label that supplies one',()=>{
 const expected=new Map<number,string>();
 for(const name of ['label_tree_map2.json','points_map2.json','points_map7.json','points_map9.json','points_map34.json','points_map36.json','points_map37.json','points_map40.json']){
  const data=JSON.parse(readFileSync(path.resolve('assets',name),'utf8'));
  for(const label of Object.values(data.labels??{}) as Array<{id:number;icon?:string}>)if(label.icon)expected.set(label.id,label.icon);
 }
 expect(expected.size).toBeGreaterThan(800);
 for(const [id,source] of expected){expect(markerIconPath(id)).toBeDefined();expect((manifest.icons as Record<string,{source:string}>)[id]?.source).toBe(source);}
});

it('bundles marker maps, region catalog and icons for every supported HoYoLAB map',()=>{
 const regions=JSON.parse(readFileSync(path.resolve('engine','map_regions.json'),'utf8')) as {regions:Array<{map_id:number;rect:number[]}>};
 const names=JSON.parse(readFileSync(path.resolve('assets','regions.json'),'utf8')) as Array<{map_id:number;area_id:number;name:string}>;
 expect(regions.regions.map(r=>r.map_id)).toEqual(HOYOLAB_MAP_IDS);
 for(const mid of HOYOLAB_MAP_IDS){
  const filename=path.resolve('assets',`points_map${mid}.json`);expect(existsSync(filename)).toBe(true);
  const data=JSON.parse(readFileSync(filename,'utf8')) as {map_id:number;points:Array<{area_id:number}>};
  expect(data.map_id).toBe(mid);expect(data.points.length).toBeGreaterThan(0);
  for(const area of new Set(data.points.map(p=>p.area_id)))if(area!==0)expect(names.some(n=>n.map_id===mid&&n.area_id===area)).toBe(true);
 }
});

it('bundles bounded official images without renderer network access',()=>{
 for(const [id,entry] of Object.entries(manifest.icons)){
  const relative=markerIconPath(Number(id));expect(relative).toBe(`./marker-icons/${entry.file}`);
  const filename=path.resolve('public/marker-icons',entry.file);expect(existsSync(filename)).toBe(true);
  const png=readFileSync(filename);
  expect(png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))).toBe(true);
  expect(Math.max(png.readUInt32BE(16),png.readUInt32BE(20))).toBeLessThanOrEqual(128);
 }
 expect(markerIconPath(-1)).toBeUndefined();
});

it('shares textures between markers and destroys each texture once',async()=>{
 const texture={id:1},load=vi.fn(async()=>texture),destroy=vi.fn(),ready=vi.fn();
 const cache=new IconTextureCache(load,destroy,ready);
 for(let i=0;i<CACHE_CALL_COUNT;i++)cache.get('same');
 await tick();expect(load).toHaveBeenCalledTimes(1);expect(cache.get('same')).toBe(texture);
 cache.close();cache.close();expect(destroy).toHaveBeenCalledTimes(1);expect(ready).toHaveBeenCalledTimes(1);
});

it('releases late image loads after unmount without triggering a redraw',async()=>{
 let resolve!:(value:object)=>void;
 const destroy=vi.fn(),ready=vi.fn(),texture={};
 const cache=new IconTextureCache(()=>new Promise<object>(r=>resolve=r),destroy,ready);
 cache.get('late');await tick();cache.close();resolve(texture);await tick();
 expect(destroy).toHaveBeenCalledWith(texture);expect(ready).not.toHaveBeenCalled();
});

it('keeps missing images on the fallback instead of retrying every camera update',async()=>{
 const load=vi.fn(async()=>{throw Error('missing')});
 const cache=new IconTextureCache(load,()=>{},()=>{});
 cache.get('missing');await tick();for(let i=0;i<100;i++)cache.get('missing');
 await tick();expect(load).toHaveBeenCalledTimes(1);cache.close();
});
