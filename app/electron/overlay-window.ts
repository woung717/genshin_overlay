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
    backgroundColor: '#00000000',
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
