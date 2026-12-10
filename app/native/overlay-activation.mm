// Electron's panel style getter does not set WindowServer's activation tag.
// Keep Electron's own window class and change only this overlay's tag.
// Private AppKit selectors are checked at runtime; unsupported systems fail closed.
#import <AppKit/AppKit.h>
#import <objc/message.h>
#include <node_api.h>
#include <cstring>

// setEnabled(buffer, bool) — true면 클릭해도 앱이 활성화되지 않는 패널로 표시한다.
// false면 일반 패널처럼 포커스를 받을 수 있다(지도 창의 로그인/검색 모드).
static napi_value Apply(napi_env env, napi_value handle, BOOL enabled) {
  bool buffer = false;
  if (napi_is_buffer(env, handle, &buffer) != napi_ok || !buffer) {
    napi_throw_type_error(env, nullptr, "Expected a native NSView handle buffer");
    return nullptr;
  }
  void* bytes = nullptr;
  size_t length = 0;
  napi_get_buffer_info(env, handle, &bytes, &length);
  if (length != sizeof(void*) || ![NSThread isMainThread]) {
    napi_throw_error(env, nullptr, "Invalid native handle or thread");
    return nullptr;
  }
  void* pointer = nullptr;
  std::memcpy(&pointer, bytes, sizeof(pointer));
  NSView* view = (__bridge NSView*)pointer;
  NSWindow* window = view.window;
  SEL setter = NSSelectorFromString(@"_setPreventsActivation:");
  SEL getter = NSSelectorFromString(@"_preventsActivation");
  // Refuse normal settings windows and verify the getter before modifying state.
  BOOL supported = window && (window.styleMask & NSWindowStyleMaskNonactivatingPanel) &&
    [window respondsToSelector:setter] && [window respondsToSelector:getter];
  BOOL protectedWindow = NO;
  if (supported) {
    ((void (*)(id, SEL, BOOL))objc_msgSend)(window, setter, enabled);
    protectedWindow = ((BOOL (*)(id, SEL))objc_msgSend)(window, getter);
  }
  napi_value result;
  napi_get_boolean(env, supported && protectedWindow == enabled, &result);
  return result;
}

static napi_value Protect(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg;
  napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr);
  if (argc != 1) {
    napi_throw_type_error(env, nullptr, "Expected one native NSView handle buffer");
    return nullptr;
  }
  return Apply(env, arg, YES);
}

static napi_value SetEnabled(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  bool enabled = false;
  if (argc != 2 || napi_get_value_bool(env, args[1], &enabled) != napi_ok) {
    napi_throw_type_error(env, nullptr, "Expected (native NSView handle buffer, boolean)");
    return nullptr;
  }
  return Apply(env, args[0], enabled ? YES : NO);
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value protectFn;
  napi_value setEnabledFn;
  napi_create_function(env, "protect", NAPI_AUTO_LENGTH, Protect, nullptr, &protectFn);
  napi_create_function(env, "setEnabled", NAPI_AUTO_LENGTH, SetEnabled, nullptr, &setEnabledFn);
  napi_set_named_property(env, exports, "protect", protectFn);
  napi_set_named_property(env, exports, "setEnabled", setEnabledFn);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
