import {it,expect,vi} from 'vitest';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
vi.mock('../../src/bridge',()=>({bridge:{invoke:vi.fn()}}));
import ControlApp from '../../src/control/ControlApp.tsx';
import {useApp} from '../../src/store';
it('shows capture status before filters so the user can tell whether capture is running',()=>{
  useApp.setState({gameWindows:[],engine:{state:'idle',detail:''}});
  const html=renderToStaticMarkup(React.createElement(ControlApp));
  expect(html).toContain('캡처 상태');
  expect(html.indexOf('캡처 상태')).toBeLessThan(html.indexOf('마커 종류 필터'));
  expect(html).toContain('선택된 창');
  expect(html).toContain('캡처 중지');
});

import {CAPTURE_SELECTIONS,captureFeedback,emptyCaptureDiagnostics} from '../../electron/capture/capture-status';

it('exports the canonical capture selection list',()=>{
  expect(CAPTURE_SELECTIONS).toEqual(['none','pending','confirmed','failed']);
});
const ready=()=>({...emptyCaptureDiagnostics(),engineReady:true,engineState:'idle',selection:'confirmed' as const,selected:{pid:4242,window_id:'w1',title:'원신'},requested:true});
it('never calls a start request successful capture until an actual frame arrives',()=>{
  expect(captureFeedback(ready()).title).toBe('첫 프레임 대기');
  expect(captureFeedback({...ready(),lastFrameAt:1000,frames:1},1100).title).toContain('큰 지도 인식 대기');
});
it('distinguishes inactive, offscreen, lost window, permission, stale frames and localization',()=>{
  expect(captureFeedback({...ready(),window:{visible:true,minimized:false,active:false,reason:'inactive'}}).title).toContain('게임으로 돌아가세요');
  expect(captureFeedback({...ready(),window:{visible:false,minimized:false,active:false,reason:'not_visible'}}).title).toContain('화면에 보이지 않음');
  expect(captureFeedback({...ready(),window:{visible:false,minimized:false,reason:'window_lost'}}).hint).toContain('다시 선택');
  expect(captureFeedback({...ready(),window:{visible:true,minimized:false,reason:'screen_recording_permission_required'}}).title).toContain('권한 필요');
  expect(captureFeedback({...ready(),lastFrameAt:1000},5000).title).toContain('새 프레임 대기');
  expect(captureFeedback({...ready(),lastFrameAt:1000,mapOpen:true},1100).title).toContain('위치 / 층');
});
it('stopped capture and overlay test are not reported as map recognition success',()=>{
  expect(captureFeedback({...ready(),requested:false}).title).toBe('캡처 중지');
  expect(captureFeedback({...ready(),testUntil:6000},1000).title).toContain('표시 테스트');
  expect(captureFeedback({...ready(),lastFrameAt:1000,mapOpen:true,located:true,overlayVisible:true,markers:0},1100).hint).toContain('필터');
});

it('explains intentional marker hiding while the map moves and the 20ms settling rule',()=>{
 const f=captureFeedback({...ready(),lastFrameAt:1000,mapOpen:true,detail:'지도 이동·확대축소 중 · 마커 숨김'},1100);
 expect(f.title).toContain('마커 숨김');expect(f.hint).toContain('20ms');expect(f.tone).toBe('wait');
});
