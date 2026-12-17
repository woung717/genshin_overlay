// HoYoLAB 지도 브리지: collapse-ui 섹션.
export const BRIDGE_COLLAPSE_UI_SCRIPT = String.raw`  // 오버레이 지도 창 위쪽의 반투명 접기/펼치기 버튼. 창은 위쪽 가장자리를
  // 유지한 채 높이만 접히고 페이지 뷰는 펼친 크기를 유지하므로, 이 버튼은
  // 접힌 동안에도 화면 맨 위에 남아 다시 펼칠 수 있다.
  let collapseState = { collapsed: false, hidden: false };
  let collapseButton = null;
  const installCollapseButton = () => {
    try {
      if (!document.getElementById('genshin-overlay-map-collapse-style')) {
        const style = document.createElement('style');
        style.id = 'genshin-overlay-map-collapse-style';
        // 접힌 동안에는 페이지(지도/패널/배경)를 완전히 숨기고 맨 위 버튼만 남긴다.
        // visibility만 바꿔 레이아웃/지도 상태는 유지한다(펼칠 때 재계산 없음).
        // body 자체를 hidden으로 두면 shadow DOM·중첩 루트까지 한 번에 가려진다.
        style.textContent = ''
          + 'html.genshin-overlay-map-collapsed,html.genshin-overlay-map-collapsed body{background:transparent!important;}'
          + 'html.genshin-overlay-map-collapsed body{visibility:hidden!important;}'
          + 'html.genshin-overlay-map-collapsed body::before,html.genshin-overlay-map-collapsed body::after{visibility:hidden!important;content:none!important;}'
          // visibility는 자손이 visible로 덮어쓸 수 있으므로, 루트 컴포넌트 전체를
          // opacity:0으로도 확실히 가린다(자손 opacity로는 되돌릴 수 없다).
          + 'html.genshin-overlay-map-collapsed body>*:not(#genshin-overlay-map-collapse){visibility:hidden!important;opacity:0!important;pointer-events:none!important;}'
          // 펼친 창에서는 왼쪽 가장자리 정중앙의 세로 탭으로 붙어 있고, 접힌
          // 셸에서도 같은 세로 탭이 유지되게 한다. 셸 위아래에 투명 여백(14px)을
          // 두어 창 모서리 둥글림이 버튼 테두리를 자르지 않게 하고, 버튼 자체는
          // 왼쪽이 평평하고 오른쪽 모서리만 둥글게 유지한다.
          + 'html.genshin-overlay-map-collapsed>body>#genshin-overlay-map-collapse,html.genshin-overlay-map-collapsed #genshin-overlay-map-collapse{visibility:visible!important;opacity:1!important;pointer-events:auto!important;top:14px!important;transform:none!important;border-left:0!important;border-right:1px solid rgba(125,238,192,.45)!important;border-radius:0 7px 7px 0!important;}';
        (document.head || document.documentElement).appendChild(style);
      }
      if (collapseButton && collapseButton.isConnected !== false) return collapseButton;
      const id = 'genshin-overlay-map-collapse';
      let el = document.getElementById(id);
      if (!el) {
        el = document.createElement('button');
        el.id = id;
        el.type = 'button';
        el.style.cssText = 'position:fixed;top:50%;left:0;transform:translateY(-50%);z-index:2147483645;display:flex;align-items:center;justify-content:center;box-sizing:border-box;width:18px;height:44px;padding:0;border:1px solid rgba(125,238,192,.45);border-left:0;border-radius:0 7px 7px 0;background:rgba(15,18,22,.5);color:#e7f2ee;font:10px/1 system-ui;cursor:pointer;backdrop-filter:blur(4px);opacity:.8;';
        el.setAttribute('aria-label', '지도 창 접기');
        el.title = '지도 창 접기';
        el.textContent = '◀';
        if (typeof el.addEventListener === 'function') {
          el.addEventListener('click', (event) => {
            try { event.preventDefault(); event.stopPropagation(); } catch (e) {}
            if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
            post({ type: 'collapse_toggle' });
          });
          el.addEventListener('pointerdown', (event) => {
            try { event.stopPropagation(); } catch (e) {}
          });
        }
        (document.body || document.documentElement).appendChild(el);
      }
      collapseButton = el;
      return el;
    } catch (e) { return null; }
  };
  const applyCollapseState = (next) => {
    try {
      if (next && typeof next === 'object') {
        collapseState = {
          collapsed: next.collapsed === true,
          hidden: next.hidden === true,
        };
      }
      const el = installCollapseButton();
      if (!el) return;
      const collapsed = collapseState.collapsed && !collapseState.hidden;
      el.style.display = collapseState.hidden ? 'none' : 'flex';
      el.textContent = collapsed ? '▶' : '◀';
      const label = collapsed ? '지도 창 펼치기' : '지도 창 접기';
      el.setAttribute('aria-label', label);
      el.title = label;
      const root = document.documentElement;
      if (root && root.classList) {
        if (collapsed) root.classList.add('genshin-overlay-map-collapsed');
        else root.classList.remove('genshin-overlay-map-collapsed');
      }
    } catch (e) {}
  };`;
