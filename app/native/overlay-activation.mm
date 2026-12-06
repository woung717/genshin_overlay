// Electron's panel style getter does not set WindowServer's activation tag.
// Keep Electron's own window class and change only this overlay's tag.
// Private AppKit selectors are checked at runtime; unsupported systems fail closed.
#import <AppKit/AppKit.h>
#import <objc/message.h>
#include <node_api.h>
#include <cstring>

static napi_value Protect(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg;
  napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr);
  bool buffer = false;
  if (argc != 1 || napi_is_buffer(env, arg, &buffer) != napi_ok || !buffer) {
    napi_throw_type_error(env, nullptr, "Expected a native NSView handle buffer");
    return nullptr;
  }
  void* bytes = nullptr;
  size_t length = 0;
  napi_get_buffer_info(env, arg, &bytes, &length);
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
  BOOL supported = window && !window.canBecomeKeyWindow &&
    (window.styleMask & NSWindowStyleMaskNonactivatingPanel) &&
    [window respondsToSelector:setter] && [window respondsToSelector:getter];
  BOOL protectedWindow = NO;
  if (supported) {
    ((void (*)(id, SEL, BOOL))objc_msgSend)(window, setter, YES);
    protectedWindow = ((BOOL (*)(id, SEL))objc_msgSend)(window, getter);
  }
  napi_value result;
  napi_get_boolean(env, protectedWindow, &result);
  return result;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value fn;
  napi_create_function(env, "protect", NAPI_AUTO_LENGTH, Protect, nullptr, &fn);
  napi_set_named_property(env, exports, "protect", fn);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
