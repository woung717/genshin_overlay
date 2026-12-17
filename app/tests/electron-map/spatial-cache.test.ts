import {expect,it} from 'vitest';
import {SpatialCache} from '../../electron/map/spatial-cache';
it('pan/zoom reuses a padded query; region exit, layer/profile switch and mutations refresh it',()=>{
 const c=new SpatialCache<number>();let reads=0;const load=()=>[++reads];
 expect(c.get('profile:2:surface',{x0:0,y0:0,x1:100,y1:100},load)).toEqual([1]);
 for(let i=0;i<30;i++)expect(c.get('profile:2:surface',{x0:i,y0:0,x1:100+i,y1:100},load)).toEqual([1]);
 c.get('profile:2:surface',{x0:80,y0:0,x1:180,y1:100},load);expect(reads).toBe(2);
 c.get('profile:2:floor1',{x0:80,y0:0,x1:180,y1:100},load);expect(reads).toBe(3);
 c.clear();c.get('profile:2:floor1',{x0:80,y0:0,x1:180,y1:100},load);expect(reads).toBe(4);
});
