import {expect,it} from 'vitest';
import {
 DEFAULT_MARKER_ZOOM_REFERENCE_DIP_PER_ATLAS,
 MarkerZoomSizer,
 markerMetrics,
 minimapMarkerMetrics,
} from '../../electron/map/marker-sizing';
const dpi={x:1,y:1};

it('첫 프레임부터 현재 절대 배율로 크기를 정하고, 더 넓게 본 뒤 다시 확대하면 그 기준으로 키운다',()=>{
 const s=new MarkerZoomSizer();
 const diameter=(zoom:number)=>markerMetrics(1,s.update(2,zoom,dpi)).radius*2;
 const ref=DEFAULT_MARKER_ZOOM_REFERENCE_DIP_PER_ATLAS;
 // 지도가 이미 확대된 채 열려도 최소 크기로 고정되지 않는다.
 expect(diameter(ref)).toBeCloseTo(25);
 expect(diameter(ref*1.2)).toBeCloseTo(30);
 expect(diameter(ref*1.44)).toBe(36);
 // 더 넓게 보면 그 배율이 새 기준이 되어 25 DIP로 돌아가고, 다시 확대하면 커진다.
 expect(diameter(ref*.5)).toBe(25);
 expect(diameter(ref*.6)).toBeCloseTo(30);
});

it('still grows after starting zoomed in, zooming out, and zooming back within the initial range',()=>{
 const s=new MarkerZoomSizer();
 const diameter=(zoom:number)=>markerMetrics(1,s.update(2,zoom,dpi)).radius*2;
 const ref=DEFAULT_MARKER_ZOOM_REFERENCE_DIP_PER_ATLAS;
 expect(diameter(ref*3)).toBeCloseTo(36);
 expect(diameter(ref*.5)).toBeCloseTo(25);
 expect(diameter(ref*.6)).toBeCloseTo(30);
 expect(diameter(ref*3)).toBeCloseTo(36);
 expect(diameter(ref*.6)).toBeCloseTo(30);
});

it('grows proportionally from the widest observed view, caps at 36 DIP, and shrinks back to 25 DIP',()=>{
 const s=new MarkerZoomSizer();
 const diameter=(zoom:number)=>markerMetrics(1,s.update(2,zoom,dpi)).radius*2;
 const ref=DEFAULT_MARKER_ZOOM_REFERENCE_DIP_PER_ATLAS;
 expect(diameter(ref)).toBeCloseTo(25);
 expect(diameter(ref*1.2)).toBeCloseTo(30);
 expect(diameter(ref*1.44)).toBeCloseTo(36);
 expect(diameter(ref*1.1)).toBeCloseTo(27.5);
 expect(diameter(ref*.5)).toBeCloseTo(25);
});

it('preserves independent map references through invalidation/reopening and resets for a new capture',()=>{
 const s=new MarkerZoomSizer();
 const ref=DEFAULT_MARKER_ZOOM_REFERENCE_DIP_PER_ATLAS;
 s.update(2,ref,dpi);
 expect(s.update(2,ref*1.2,dpi)).toBeCloseTo(1.2);
 expect(s.update(7,ref*.25,dpi)).toBe(1);
 expect(s.update(2,ref*1.2,dpi)).toBeCloseTo(1.2);
 s.reset();expect(s.update(2,ref*1.2,dpi)).toBeCloseTo(1.2);
});

it('normalizes capture DPI before sizing so Retina changes do not look like map zoom',()=>{
 const s=new MarkerZoomSizer();
 const ref=DEFAULT_MARKER_ZOOM_REFERENCE_DIP_PER_ATLAS;
 expect(s.update(2,ref*2,{x:2,y:2})).toBeCloseTo(1);
 expect(s.update(2,ref,dpi)).toBeCloseTo(1);
 expect(s.update(2,ref*2,{x:2,y:2})).toBeCloseTo(1);
 expect(s.update(2,ref*1.2,dpi)).toBeCloseTo(1.2);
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
 const s=new MarkerZoomSizer();
 const ref=DEFAULT_MARKER_ZOOM_REFERENCE_DIP_PER_ATLAS;
 expect(s.update(2,NaN,dpi)).toBe(1);
 expect(s.update(2,ref,dpi)).toBe(1);
 expect(s.update(2,ref*1.2,dpi)).toBeCloseTo(1.2);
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
