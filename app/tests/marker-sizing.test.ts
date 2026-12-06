import {expect,it} from 'vitest';
import {markerMetrics,minimapMarkerMetrics,MarkerZoomSizer} from '../electron/marker-sizing';
const dpi={x:1,y:1};

it('still grows after starting zoomed in, zooming out, and zooming back within the initial range',()=>{
 const s=new MarkerZoomSizer();
 const diameter=(zoom:number)=>markerMetrics(1,s.update(2,zoom,dpi)).radius*2;
 expect(diameter(3)).toBe(25);
 expect(diameter(1.5)).toBe(25);
 expect(diameter(2)).toBeCloseTo(100/3);
 expect(diameter(3)).toBe(36);
 expect(diameter(1.5)).toBe(25);
});

it('grows proportionally from the widest observed view, caps at 36 DIP, and shrinks back to 25 DIP',()=>{
 const s=new MarkerZoomSizer();
 const diameter=(zoom:number)=>markerMetrics(1,s.update(2,zoom,dpi)).radius*2;
 expect(diameter(2)).toBe(25);
 expect(diameter(2.4)).toBe(30);
 expect(diameter(4)).toBe(36);
 expect(diameter(2.2)).toBeCloseTo(27.5);
 expect(diameter(1)).toBe(25);
});

it('preserves independent map references through invalidation/reopening and resets for a new capture',()=>{
 const s=new MarkerZoomSizer();s.update(2,2,dpi);
 expect(s.update(2,2.4,dpi)).toBe(1.2);
 expect(s.update(7,.5,dpi)).toBe(1);
 expect(s.update(2,2.4,dpi)).toBe(1.2);
 s.reset();expect(s.update(2,2.4,dpi)).toBe(1);
});

it('normalizes capture DPI before sizing so Retina changes do not look like map zoom',()=>{
 const s=new MarkerZoomSizer();s.update(2,4,{x:2,y:2});
 expect(s.update(2,2,dpi)).toBe(1);
 expect(s.update(2,4,{x:4,y:1})).toBe(1);
 expect(s.update(2,2.4,dpi)).toBe(1.2);
});

it('keeps click/clipping bounds outside the visual at every manual size and zoom',()=>{
 for(const manual of [.6,1,1.4,2])for(const zoom of [1,1.001,1.2,1.44,100]){
  const {radius,hitHalf}=markerMetrics(manual,zoom);
  expect(hitHalf).toBeGreaterThanOrEqual(radius);
  expect(radius*2).toBeLessThanOrEqual(36*manual);
 }
 expect(markerMetrics(1.4,1.2).radius*2).toBe(42);
});

it('ignores invalid pose samples without contaminating the zoom reference',()=>{
 const s=new MarkerZoomSizer();expect(s.update(2,NaN,dpi)).toBe(1);
 expect(s.update(2,2,dpi)).toBe(1);
 expect(s.update(2,2.4,dpi)).toBe(1.2);
});


it('uses a smaller but recognizable minimap marker and keeps the hit area usable',()=>{
 const m=minimapMarkerMetrics(1);
 expect(m.radius*2).toBe(17);
 expect(m.hitHalf).toBeGreaterThanOrEqual(8);
 expect(m.iconFactor).toBeGreaterThan(1);
 expect(m.iconFactor*m.radius).toBeGreaterThanOrEqual(13);
 expect(minimapMarkerMetrics(100).radius*2).toBeLessThanOrEqual(26);
 expect(minimapMarkerMetrics(0.1).radius*2).toBeGreaterThanOrEqual(10);
});
