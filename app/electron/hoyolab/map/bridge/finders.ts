// HoYoLAB 페이지 브리지: Vue 루트/지도/마커/필터 패널 컴포넌트 탐색.
export const BRIDGE_FINDERS_SCRIPT = String.raw`  const findRoot = () => {
    for (const selector of ['#root', '#app']) {
      const el = document.querySelector(selector);
      if (el && el.__vue__) return el.__vue__;
    }
    return null;
  };
  const routeMapId = (root) => {
    const route = Number(root && root.$router && root.$router.currentRoute && root.$router.currentRoute.params && root.$router.currentRoute.params.mapId);
    if (Number.isSafeInteger(route) && route > 0) return route;
    const found = walkVueTree(root, 4000, (node) => {
      const id = Number(node.currentMapId);
      return Number.isSafeInteger(id) && id > 0 ? id : undefined;
    });
    return found === undefined ? null : found;
  };
  const pickMapComponent = (node, mapId, wildcard, routeMatches, holder) => {
    if (!node.map || typeof node.map.setView !== 'function') return undefined;
    if (wildcard || Number(node.currentMapId) === mapId) return node;
    if (!holder.fallback && routeMatches) holder.fallback = node;
    return undefined;
  };
  const findMapComponent = (root, mapId) => {
    if (!root) return null;
    const wildcard = !Number.isSafeInteger(mapId) || mapId <= 0;
    const routeMatches = routeMapId(root) === mapId || wildcard;
    const holder = { fallback: null };
    const found = walkVueTree(root, 4000, (node) => pickMapComponent(node, mapId, wildcard, routeMatches, holder));
    return found || holder.fallback;
  };
  const markerComponentScore = (node, mapId, wildcard, route) => {
    let score = 0;
    const current = Number(node.currentMapId);
    if (wildcard && node.map) score += 100;
    else if (current === mapId) score += 100;
    else if (route === mapId && node.map) score += 20;
    score += Math.min(node.markerList.length, 8000) / 10000;
    return score;
  };
  const findMarkerComponent = (root, mapId) => {
    if (!root) return null;
    const wildcard = !Number.isSafeInteger(mapId) || mapId <= 0;
    const route = routeMapId(root);
    let best = null;
    let bestScore = -Infinity;
    walkVueTree(root, 5000, (node) => {
      if (!Array.isArray(node.markerList) || node.markerList.length <= 0) return undefined;
      const score = markerComponentScore(node, mapId, wildcard, route);
      if (score > bestScore) { best = node; bestScore = score; }
      return undefined;
    });
    return best;
  };
  const filterPanelScore = (node) => {
    let score = node.filteredMarkerTypesData.length > 0 ? 1 : 0;
    if (node.$el && node.$el.isConnected === false) score -= 10;
    return score;
  };
  const findFilterPanelComponent = (root) => {
    let best = null;
    let bestScore = -Infinity;
    walkVueTree(root, 4000, (node) => {
      if (!Array.isArray(node.filteredMarkerTypesData) || typeof node.toggleLayer !== 'function') return undefined;
      const score = filterPanelScore(node);
      if (score > bestScore) { best = node; bestScore = score; }
      return undefined;
    });
    return best;
  };
  const filterLabelName = (value) => typeof value === 'string' ? value.slice(0, 80) : null;
  const readFilterLeaf = (child) => {
    if (!child || typeof child !== 'object') return null;
    const id = Number(child.id);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    if (typeof child.layerVisible !== 'boolean') return null;
    return { label_id: id, visible: child.layerVisible, name: filterLabelName(child.name) };
  };
  const readFilterGroup = (group, labels, groups) => {
    if (!group || typeof group !== 'object') return;
    let groupVisible = null;
    let leafCount = 0;
    for (const child of Array.isArray(group.children) ? group.children : []) {
      if (labels.length >= 4000) break;
      const leaf = readFilterLeaf(child);
      if (!leaf) continue;
      labels.push(leaf);
      groupVisible = groupVisible === null ? leaf.visible : groupVisible && leaf.visible;
      leafCount += 1;
    }
    const groupId = Number(group.id);
    if (leafCount > 0 && groupVisible !== null && Number.isSafeInteger(groupId) && groupId > 0) {
      groups.push({ label_id: groupId, visible: groupVisible, name: filterLabelName(group.name) });
    }
  };
  const readFilterLabels = (component) => {
    if (!component || !Array.isArray(component.filteredMarkerTypesData)) return null;
    const labels = [];
    const groups = [];
    for (const group of component.filteredMarkerTypesData) readFilterGroup(group, labels, groups);
    return labels.length ? { labels, groups } : null;
  };`;
