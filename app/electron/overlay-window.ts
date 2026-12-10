import type {BrowserWindow,BrowserWindowConstructorOptions} from 'electron';
import path from 'node:path';
import {protectWindowsOverlayAsync} from './overlay-windows';

/** Electron's panel style alone does not set the WindowServer activation tag. */
export async function protectOverlayActivation(window:Pick<BrowserWindow,'getNativeWindowHandle'>,nativeDir:string,platform:NodeJS.Platform=process.platform):Promise<{ok:boolean;error?:string}> {
  if(platform==='win32')return protectWindowsOverlayAsync(window.getNativeWindowHandle(),nativeDir);
  if(platform!=='darwin')return {ok:true};
  try {
    const native=require(path.join(nativeDir,'overlay-activation.node')) as {protect:(handle:Buffer)=>boolean};
    if(native.protect(window.getNativeWindowHandle()))return {ok:true};
    return {ok:false,error:'macOS 오버레이 활성화 방지 기능을 적용할 수 없습니다. 클릭 수신을 중지했습니다.'};
  } catch {
    return {ok:false,error:'macOS 오버레이 입력 도구를 불러오지 못했습니다. npm start로 다시 실행해 주세요. 클릭 수신을 중지했습니다.'};
  }
}

/** macOS에서만 패널의 WindowServer 활성화 태그를 켜고 끈다. Windows는 focusable 토글로 충분하다. */
export async function setWindowActivationProtection(window:Pick<BrowserWindow,'getNativeWindowHandle'>,nativeDir:string,enabled:boolean,platform:NodeJS.Platform=process.platform):Promise<{ok:boolean;error?:string}> {
  if(platform!=='darwin')return {ok:true};
  try {
    const native=require(path.join(nativeDir,'overlay-activation.node')) as {setEnabled?:(handle:Buffer,enabled:boolean)=>boolean;protect?:(handle:Buffer)=>boolean};
    if(typeof native.setEnabled==='function'){
      const ok=native.setEnabled(window.getNativeWindowHandle(),enabled);
      return ok?{ok:true}:{ok:false,error:`macOS 창 활성화 보호 ${enabled?'적용':'해제'}에 실패했습니다.`};
    }
    // 구바이너리 호환: 보호 적용만 가능하고 해제는 불가능하다.
    if(enabled&&typeof native.protect==='function'&&native.protect(window.getNativeWindowHandle()))return {ok:true};
    return enabled?{ok:false,error:'macOS 오버레이 활성화 방지 기능을 적용할 수 없습니다.'}:{ok:true};
  } catch {
    return {ok:false,error:'macOS 오버레이 입력 도구를 불러오지 못했습니다.'};
  }
}

/** Nonactivating overlay configuration, independently testable without starting Electron. */
export function overlayWindowOptions(bounds:{x:number;y:number;width:number;height:number},preloadPath:string,platform:NodeJS.Platform=process.platform):BrowserWindowConstructorOptions {
  return {
    // macOS otherwise constrains a frameless window below the menu bar even
    // after setBounds({y:0}), shifting the whole overlay over fullscreen Wine.
    ...(platform==='darwin' ? {type:'panel',acceptFirstMouse:true,enableLargerThanScreen:true} : {}),
    // Start with the same DIP viewport used by projection and HUD clipping.
    // Live window metadata will replace these bounds before map display.
    x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    // Windows는 완전 투명(alpha 0) 레이어드 창 픽셀을 DWM 히트테스트에서 통과시킨다.
    // setIgnoreMouseEvents(false)만으로는 마커/패널 위 클릭이 게임으로 새므로,
    // 육안으로 구분되지 않는 alpha 1 바탕을 깔아 창 전체를 히트테스트 대상으로 만든다.
    // 클릭 수신 여부는 여전히 setIgnoreMouseEvents가 결정한다(비무장 시 전체 통과).
    backgroundColor: platform === 'win32' ? '#01000000' : '#00000000',
    fullscreenable: false, resizable: false, movable: false, minimizable: false, maximizable: false,
    focusable: false, skipTaskbar: true,
    webPreferences: {
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      preload: preloadPath,
    },
  };
}

/** Incidental app activation must never raise a normal settings window over a game. */
export function shouldRaiseSettingsOnActivation(captureRequested:boolean,overlayVisible:boolean):boolean {
  return !captureRequested && !overlayVisible;
}
