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
  const first = captureFeedback(ready());
  expect(first.title).toBe('캡처 실행 중');
  expect(first.hint).toBe('');
  const waiting = captureFeedback({...ready(),lastFrameAt:1000,frames:1},1100);
  expect(waiting.title).toBe('캡처 실행 중');
  expect(waiting.hint).toBe('');
});
it('shows only rough running status while keeping actionable details for errors',()=>{
  expect(captureFeedback({...ready(),window:{visible:true,minimized:false,active:false,reason:'inactive'}}).title).toBe('캡처 실행 중');
  expect(captureFeedback({...ready(),window:{visible:true,minimized:false,active:false,reason:'inactive'}}).hint).toBe('');
  expect(captureFeedback({...ready(),window:{visible:false,minimized:false,active:false,reason:'not_visible'}}).title).toBe('캡처 실행 중');
  expect(captureFeedback({...ready(),window:{visible:false,minimized:false,active:false,reason:'not_visible'}}).hint).toBe('');
  expect(captureFeedback({...ready(),window:{visible:false,minimized:false,reason:'window_lost'}}).title).toBe('캡처 오류');
  expect(captureFeedback({...ready(),window:{visible:false,minimized:false,reason:'window_lost'}}).hint).toContain('다시 선택');
  expect(captureFeedback({...ready(),window:{visible:true,minimized:false,reason:'screen_recording_permission_required'}}).title).toBe('캡처 오류');
  expect(captureFeedback({...ready(),window:{visible:true,minimized:false,reason:'screen_recording_permission_required'}}).hint).toContain('시스템 설정');
  expect(captureFeedback({...ready(),lastFrameAt:1000},5000).title).toBe('캡처 실행 중');
  expect(captureFeedback({...ready(),lastFrameAt:1000},5000).hint).toBe('');
  expect(captureFeedback({...ready(),lastFrameAt:1000,mapOpen:true},1100).title).toBe('캡처 실행 중');
  expect(captureFeedback({...ready(),lastFrameAt:1000,mapOpen:true},1100).hint).toBe('');
});
it('stopped capture and overlay test are not reported as map recognition success',()=>{
  expect(captureFeedback({...ready(),requested:false}).title).toBe('캡처 중지');
  expect(captureFeedback({...ready(),testUntil:6000},1000).title).toContain('표시 테스트');
  expect(captureFeedback({...ready(),lastFrameAt:1000,mapOpen:true,located:true,overlayVisible:true,markers:0},1100).title).toBe('캡처 실행 중');
  expect(captureFeedback({...ready(),lastFrameAt:1000,mapOpen:true,located:true,overlayVisible:true,markers:0},1100).hint).toBe('');
});

it('explains location confirmation while the map moves and the 20ms settling rule',()=>{
 const f=captureFeedback({...ready(),lastFrameAt:1000,mapOpen:true,detail:'지도 이동·확대축소 중 · 기존 마커 유지'},1100);
 expect(f.title).toBe('캡처 실행 중');expect(f.hint).toBe('');expect(f.tone).toBe('wait');
});
