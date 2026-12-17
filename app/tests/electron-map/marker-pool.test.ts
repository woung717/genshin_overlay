import { expect, it } from 'vitest';
import { reconcileMarkers } from '../../src/overlay/model/markerPool';
it('camera updates preserve every GPU object and only membership changes allocate/destroy', () => {
  const pool = new Map<string, object>(); let created=0, destroyed=0;
  const keys=Array.from({length:10000},(_,i)=>String(i));
  const update=(ks:string[])=>reconcileMarkers(pool,ks,()=>({id:++created}),()=>{destroyed++;});
  update(keys); const first=pool.get('1');
  for(let i=0;i<30;i++) update(keys);
  expect(created).toBe(10000);expect(destroyed).toBe(0);expect(pool.get('1')).toBe(first);
  update(keys.slice(1).concat('new'));expect(created).toBe(10001);expect(destroyed).toBe(1);
});
