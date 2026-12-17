import {describe,it,expect} from 'vitest';
import {gameHudExclusions,markerFloorVisible,markerVisible,panelExclusionFromCapture} from '../../electron/map/marker-visibility';
const view={width:1728,height:1117};
describe('game HUD marker clipping',()=>{
 it('keeps the actual upper-center map point visible, without a blanket top band',()=>{
  expect(markerVisible({x:617.82,y:47.63},view,gameHudExclusions(view),13)).toBe(true);
  expect(markerVisible({x:750,y:110},view,gameHudExclusions(view),13)).toBe(true);
 });
 it('excludes notifications, resources, zoom control, bottom buttons and region/UID',()=>{
  const zones=gameHudExclusions(view);
  for(const p of [{x:120,y:50},{x:180,y:270},{x:1400,y:40},{x:40,y:530},{x:40,y:1070},{x:864,y:1070},{x:1640,y:1070}])
   expect(markerVisible(p,view,zones,13),JSON.stringify(p)).toBe(false);
  expect(markerVisible({x:800,y:500},view,zones,13)).toBe(true);
 });
 it('clips the whole icon/hit area, including when only its edge overlaps a UI rectangle',()=>{
  expect(markerVisible({x:89,y:150},view,[{x:100,y:100,width:100,height:100}],13)).toBe(false);
  expect(markerVisible({x:80,y:150},view,[{x:100,y:100,width:100,height:100}],13)).toBe(true);
  expect(markerVisible({x:800,y:4},view,[],13)).toBe(false);
 });
 it('scales anchors with height and supports floor controls and the app panel',()=>{
  const wide={width:2560,height:1080};
  expect(markerVisible({x:900,y:40},wide,gameHudExclusions(wide),13)).toBe(true);
  expect(markerVisible({x:2510,y:500},wide,gameHudExclusions(wide,true),13)).toBe(false);
  expect(markerVisible({x:2510,y:500},wide,gameHudExclusions(wide,false),13)).toBe(true);
  expect(markerVisible({x:1500,y:500},view,[{x:1388,y:0,width:340,height:1117}],13)).toBe(false);
 });
 it('rejects invalid projections and invalid bounds',()=>{
  expect(markerVisible({x:NaN,y:10},view,[],13)).toBe(false);
  expect(markerVisible({x:10,y:10},{width:0,height:0},[],1)).toBe(false);
 });
 it('floor gate: surface pose shows same-rect floor-tagged markers only',()=>{
   const rects=new Map([[78,[9107,6833,10406,8352]] as const]);
   const player={x:9700,y:7700};
   expect(markerFloorVisible(null,null,player,{x:9750,y:7750},rects)).toBe(true);
   // 엘튼 해구: 플레이어와 모라상자가 모두 호수 층(78) rect 안 → 지표에서도 표시
   expect(markerFloorVisible(78,null,player,{x:9750,y:7750},rects)).toBe(true);
   expect(markerFloorVisible(78,null,{x:100,y:100},{x:9750,y:7750},rects)).toBe(false);
   expect(markerFloorVisible(78,null,player,{x:100,y:100},rects)).toBe(false);
   expect(markerFloorVisible(78,null,null,{x:9750,y:7750},rects)).toBe(false);
   expect(markerFloorVisible(999,null,player,{x:9750,y:7750},rects)).toBe(false);
   // 층 포즈가 있으면 정확히 그 층만
   expect(markerFloorVisible(78,78,player,{x:100,y:100},rects)).toBe(true);
   expect(markerFloorVisible(55,78,player,{x:9750,y:7750},rects)).toBe(false);
   expect(markerFloorVisible(null,78,player,{x:9750,y:7750},rects)).toBe(true);
 });
 it('converts only a full-height detail panel into a capture-scaled exclusion',()=>{
  const capture={width:3456,height:2234};
  const panel=panelExclusionFromCapture({x:2573,y:0,width:883,height:2234},capture,{x:2,y:2});
  expect(panel).toEqual({x:1286.5,y:0,width:441.5,height:1117});
  expect(panelExclusionFromCapture({x:60,y:100,width:60,height:60},capture,{x:2,y:2})).toBeNull();
  expect(panelExclusionFromCapture({x:2573,y:0,width:883,height:2234},capture,{x:0,y:2})).toBeNull();
  expect(panelExclusionFromCapture(null,capture,{x:2,y:2})).toBeNull();
 });
});
