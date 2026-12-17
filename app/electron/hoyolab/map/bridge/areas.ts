// HoYoLAB 페이지 브리지: 지역(area) 컴포넌트 탐색과 현재 상태 읽기.
export const BRIDGE_AREAS_SCRIPT = String.raw`  const findAreaComponent = (root) => {
    const found = walkVueTree(root, 5000, (node) => {
      const methods = node.$options && node.$options.methods;
      return methods && typeof methods.switchArea === 'function' && Array.isArray(node.areaList) ? node : undefined;
    });
    return found === undefined ? null : found;
  };
  const currentArea = (root, component) => {
    let area = component && component.activeArea;
    if (!area) {
      const state = root && root.$store && root.$store.state;
      area = state && state.areaInfo;
    }
    if (!area) area = component && component.$store && component.$store.state && component.$store.state.areaInfo;
    if (!area || !Number.isSafeInteger(Number(area.id))) return null;
    return {
      id: Number(area.id),
      name: typeof area.name === 'string' ? area.name : null,
      map_id: Number.isSafeInteger(Number(area.map_id)) ? Number(area.map_id) : null,
    };
  };
  const areaPayload = (area) => ({
    id: Number(area.id),
    name: typeof area.name === 'string' ? area.name : null,
    map_id: Number(area.map_id),
    l_x: Number(area.l_x),
    l_y: Number(area.l_y),
    r_x: Number(area.r_x),
    r_y: Number(area.r_y),
  });
  const state = () => {
    const root = findRoot();
    if (!root) return null;
    ensurePinWatch();
    const mapId = routeMapId(root);
    const component = findMapComponent(root, mapId === null ? 0 : mapId);
    const markerComponent = findMarkerComponent(root, mapId === null ? 0 : mapId);
    const map = (markerComponent && markerComponent.map) || (component && component.map) || null;
    if (map) ensurePopupHook(map);
    disablePopupAutoPan(markerComponent);
    collapseFilterPanelOnce({ root, component, markerComponent });
    return { root, mapId, component, markerComponent, map };
  };`;
