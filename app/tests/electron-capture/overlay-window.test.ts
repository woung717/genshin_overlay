import {describe,it,expect} from 'vitest';
import {overlayWindowOptions,protectOverlayActivation,shouldRaiseSettingsOnActivation,windowsOverlayChromiumFlags} from '../../electron/capture/overlay-window';
const bounds={x:100,y:80,width:1280,height:720};
describe('overlay window activation policy',()=>{
 it('disables native window occlusion only on Windows so overlay views keep painting over fullscreen games',()=>{
  expect(windowsOverlayChromiumFlags('win32')).toEqual([{name:'disable-features',value:'CalculateNativeWinOcclusion'}]);
  expect(windowsOverlayChromiumFlags('darwin')).toEqual([]);
  expect(windowsOverlayChromiumFlags('linux')).toEqual([]);
 });
 it('configures the macOS panel style and first-mouse delivery (native activation protection is tested separately)',()=>{
  const options=overlayWindowOptions(bounds,'/probe/preload','darwin');
  expect(options.type).toBe('panel');expect(options.acceptFirstMouse).toBe(true);
  expect(options.enableLargerThanScreen).toBe(true);
  expect(options.focusable).toBe(false);expect(options.show).toBe(false);
  expect(options.webPreferences?.contextIsolation).toBe(true);
  expect(options.webPreferences?.nodeIntegration).toBe(false);
 });
 it('retains the Windows normal-window policy and projection bounds',()=>{
  const options=overlayWindowOptions(bounds,'/probe/preload','win32');
  expect(options.type).toBeUndefined();expect(options.acceptFirstMouse).toBeUndefined();
  expect(options.enableLargerThanScreen).toBeUndefined();
  expect(options.focusable).toBe(false);
  // 완전 투명(alpha 0)이면 DWM이 클릭을 통과시켜 setIgnoreMouseEvents(false)가 무효가 된다.
  expect(options.backgroundColor).toBe('#01000000');
  expect({x:options.x,y:options.y,width:options.width,height:options.height}).toEqual(bounds);
 });
 it('keeps the fully transparent macOS background',()=>{
  expect(overlayWindowOptions(bounds,'/probe/preload','darwin').backgroundColor).toBe('#00000000');
 });
 it('never raises settings on incidental activation during capture or overlay interaction',()=>{
  expect(shouldRaiseSettingsOnActivation(true,true)).toBe(false);
  expect(shouldRaiseSettingsOnActivation(true,false)).toBe(false);
  expect(shouldRaiseSettingsOnActivation(false,true)).toBe(false);
  expect(shouldRaiseSettingsOnActivation(false,false)).toBe(true);
 });
 it('fails closed on Windows when the overlay helper is missing',async()=>{
  const zeroHandle=await protectOverlayActivation({getNativeWindowHandle:()=>Buffer.alloc(8)},'/definitely-missing-native-dir','win32');
  expect(zeroHandle.ok).toBe(false);
  const handle=Buffer.alloc(8);handle.writeBigUInt64LE(0x1234n);
  const missing=await protectOverlayActivation({getNativeWindowHandle:()=>handle},'/definitely-missing-native-dir','win32');
  expect(missing.ok).toBe(false);
  expect(missing.error).toContain('overlay-windows.ps1');
 });
 it('treats platforms without an activation helper as protected',async()=>{
  const result=await protectOverlayActivation({getNativeWindowHandle:()=>Buffer.alloc(8)},'/definitely-missing-native-dir','linux');
  expect(result).toEqual({ok:true});
 });
});
