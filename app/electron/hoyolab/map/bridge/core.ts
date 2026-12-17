// HoYoLAB 페이지(main world)에 주입되는 브리지 스크립트: 공통 초기화와 Vue 트리 탐색기.
export const BRIDGE_CORE_SCRIPT = String.raw`  const KEY = '__genshinOverlayHoyolab';
  if (window[KEY]) {
    if (window[KEY].version === 21) return true;
    // 구버전 브리지는 이벤트 리스너를 깔끔히 제거할 수 없다. 페이지를 다시
    // 읽어 새 브리지만 설치되게 한다(앱은 로드 후 다시 주입한다).
    try { location.reload(); } catch (e) {}
    return false;
  }
  const post = (payload) => {
    try { window.postMessage(Object.assign({ __genshinOverlayHoyolab: true }, payload), location.origin); } catch (e) {}
  };
  const walkVueTree = (root, budgetLimit, visit) => {
    if (!root) return undefined;
    const queue = [root];
    const seen = new Set();
    let budget = budgetLimit;
    while (queue.length && budget-- > 0) {
      const node = queue.shift();
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      const result = visit(node);
      if (result !== undefined) return result;
      for (const child of node.$children || []) queue.push(child);
    }
    return undefined;
  };`;
