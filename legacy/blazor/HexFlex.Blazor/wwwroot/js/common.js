// Shared utilities used by hexViewer, comparisonHexViewer, minimap, and comparisonMinimap.
// Must be loaded BEFORE the viewer scripts. Constants here must stay in sync with
// Services/Constants.cs.
window.hexFlexCommon = (function () {
    var ROW_HEIGHT = 28;
    var BYTES_PER_ROW = 16;
    var BUFFER_ROWS = 15;
    var FOOTER_HEIGHT_PX = 50;

    var HEX = [];
    for (var i = 0; i < 256; i++) HEX[i] = i.toString(16).toUpperCase().padStart(2, '0');

    function hexAddr8(addr) {
        return addr.toString(16).toUpperCase().padStart(8, '0');
    }

    function formatBytes(bytes) {
        if (bytes === 0) return '0 Bytes';
        var sizes = ['Bytes', 'KB', 'MB', 'GB'];
        var idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), sizes.length - 1);
        var val = bytes / Math.pow(1024, idx);
        return val.toFixed(2) + ' ' + sizes[idx];
    }

    // HTML-safe character for ASCII column.
    function escapePrintable(byteVal) {
        if (byteVal === 60) return '&lt;';
        if (byteVal === 62) return '&gt;';
        if (byteVal === 38) return '&amp;';
        if (byteVal === 34) return '&quot;';
        return String.fromCharCode(byteVal);
    }

    // Size the scroll container to exactly fill .app-main's content area
    // from rect.top down to main's bottom, reserving space for any siblings
    // *visually below* the container (e.g., MinimapLegend in the View tab).
    // "Visually below" means the sibling's top >= container's bottom; this
    // excludes same-row flex children (minimap, DiffNavigator) beside it.
    function setContainerHeight(container) {
        var rect = container.getBoundingClientRect();
        var containerBottom = rect.bottom;
        var below = 0;
        var appMain = null;
        var node = container;
        while (node) {
            if (node.classList && node.classList.contains('app-main')) {
                appMain = node;
                break;
            }
            var sib = node.nextElementSibling;
            while (sib) {
                var sr = sib.getBoundingClientRect();
                if (sr.height > 0 && sr.top >= containerBottom - 1) {
                    var cs = window.getComputedStyle(sib);
                    below += sr.height + parseFloat(cs.marginTop || 0) + parseFloat(cs.marginBottom || 0);
                }
                sib = sib.nextElementSibling;
            }
            node = node.parentElement;
        }
        // End boundary: bottom of .app-main's content box (minus bottom padding).
        // Falling back to viewport - FOOTER_HEIGHT_PX if we never found .app-main.
        var endY;
        if (appMain) {
            var mr = appMain.getBoundingClientRect();
            var ms = window.getComputedStyle(appMain);
            endY = mr.bottom - parseFloat(ms.paddingBottom || 0);
        } else {
            endY = window.innerHeight - FOOTER_HEIGHT_PX;
        }
        var h = Math.max(200, endY - rect.top - below);
        container.style.setProperty('height', h + 'px', 'important');
    }

    function getClientY(e) {
        if (e.touches) {
            if (e.touches.length > 0) return e.touches[0].clientY;
            if (e.changedTouches && e.changedTouches.length > 0) return e.changedTouches[0].clientY;
            return null;
        }
        return e.clientY;
    }

    // ---------- Minimap infrastructure ----------
    var MINIMAP_COLORS = {
        DATA: '#22d3ee',                              // cyan-400
        EMPTY: '#374151',                             // gray-700
        ERASED: '#94a3b8',                            // slate-400
        GAP: '#8b5cf6',                               // violet-500
        MODIFIED: '#facc15',                          // yellow-400
        ADDED: '#4ade80',                             // green-400
        REMOVED: '#f87171',                           // red-400
        VIEWPORT_FILL: 'rgba(34, 211, 238, 0.5)',
        VIEWPORT_BORDER: 'rgba(207, 250, 254, 1)'
    };

    function minimapPointerScroll(state, e, startDrag) {
        var sc = state.scrollContainer;
        var totalHeight = state.totalRowCount * ROW_HEIGHT;
        var viewportHeight = sc.clientHeight;
        if (totalHeight <= viewportHeight) return;

        var clientY = getClientY(e);
        if (clientY === null) return;

        e.preventDefault();

        var canvas = state.canvas;
        var rect = canvas.getBoundingClientRect();
        var mapHeight = canvas.height;
        var clickY = (clientY - rect.top) * (canvas.height / rect.height);

        if (startDrag) {
            state.isDragging = true;
            var thumbHeight = (viewportHeight / totalHeight) * mapHeight;
            var thumbTop = (sc.scrollTop / totalHeight) * mapHeight;
            state.dragOffset = (clickY >= thumbTop && clickY <= thumbTop + thumbHeight)
                ? clickY - thumbTop
                : thumbHeight / 2;
        }

        var newScrollTopRatio = (clickY - state.dragOffset) / mapHeight;
        sc.scrollTop = Math.max(0, Math.min(newScrollTopRatio * totalHeight, totalHeight - viewportHeight));
    }

    // Installs ResizeObserver + scroll listener + mouse/touch navigation on the
    // minimap canvas. Callers pass a `drawFn(state)` that is invoked when the
    // canvas resizes or the scroll container scrolls. Returns the shared state
    // object that callers can extend with variant-specific fields.
    function initMinimap(canvas, scrollContainer, drawFn) {
        var state = {
            canvas: canvas,
            ctx: canvas.getContext('2d'),
            scrollContainer: scrollContainer,
            totalRowCount: 0,
            isDragging: false,
            dragOffset: 0,
            pixelColors: null
        };

        var ro = new ResizeObserver(function (entries) {
            for (var i = 0; i < entries.length; i++) {
                var w = Math.floor(entries[i].contentRect.width);
                var h = Math.floor(entries[i].contentRect.height);
                if (w > 0 && h > 0 && (canvas.width !== w || canvas.height !== h)) {
                    canvas.width = w;
                    canvas.height = h;
                    state.pixelColors = null;
                    drawFn(state);
                }
            }
        });
        ro.observe(canvas);
        state.resizeObserver = ro;

        function onScroll() {
            if (!state._scrollRaf) {
                state._scrollRaf = requestAnimationFrame(function () {
                    state._scrollRaf = 0;
                    drawFn(state);
                });
            }
        }
        scrollContainer.addEventListener('scroll', onScroll, { passive: true });
        state.scrollHandler = onScroll;

        function onDown(e) { minimapPointerScroll(state, e, true); }
        canvas.addEventListener('mousedown', onDown);
        canvas.addEventListener('touchstart', onDown, { passive: false });

        function onMove(e) {
            if (!state.isDragging) return;
            minimapPointerScroll(state, e, false);
        }
        function onUp() { state.isDragging = false; state.dragOffset = 0; }

        window.addEventListener('mousemove', onMove);
        window.addEventListener('touchmove', onMove, { passive: false });
        window.addEventListener('mouseup', onUp);
        window.addEventListener('touchend', onUp);
        state._globalMove = onMove;
        state._globalUp = onUp;

        return state;
    }

    function disposeMinimap(state) {
        if (!state) return;
        if (state.resizeObserver) state.resizeObserver.disconnect();
        if (state.scrollHandler) state.scrollContainer.removeEventListener('scroll', state.scrollHandler);
        if (state._globalMove) {
            window.removeEventListener('mousemove', state._globalMove);
            window.removeEventListener('touchmove', state._globalMove);
        }
        if (state._globalUp) {
            window.removeEventListener('mouseup', state._globalUp);
            window.removeEventListener('touchend', state._globalUp);
        }
    }

    // Run-length-encoded fill for the column of pixel colors.
    function drawMinimapColors(ctx, w, h, colors, colorMap) {
        var prevColor = -1;
        var runStart = 0;
        for (var y = 0; y <= h; y++) {
            var c = y < h ? colors[y] : -1;
            if (c !== prevColor) {
                if (prevColor >= 0) {
                    ctx.fillStyle = colorMap[prevColor];
                    ctx.fillRect(0, runStart, w, y - runStart);
                }
                prevColor = c;
                runStart = y;
            }
        }
    }

    // Overlay a viewport indicator rectangle scaled to the scroll container.
    function drawViewportIndicator(ctx, state, w, h) {
        var sc = state.scrollContainer;
        var totalHeight = state.totalRowCount * ROW_HEIGHT;
        var viewportHeight = sc.clientHeight;
        if (totalHeight <= 0 || viewportHeight <= 0) return;

        var vpTop = (sc.scrollTop / totalHeight) * h;
        var vpH = Math.max(2, (viewportHeight / totalHeight) * h);

        ctx.fillStyle = MINIMAP_COLORS.VIEWPORT_FILL;
        ctx.strokeStyle = MINIMAP_COLORS.VIEWPORT_BORDER;
        ctx.lineWidth = 1;
        ctx.fillRect(0.5, vpTop + 0.5, w - 1, vpH - 1);
        ctx.strokeRect(0.5, vpTop + 0.5, w - 1, vpH - 1);
    }

    // Decode the packed byte arrays from C# into a virtualRows structure.
    // Format: vrAddressBytes = uint32 LE per row, vrFlags = bit 0 isGap + bits 1-7 segmentIndex,
    //         gapDataBytes = 3 x uint32 LE per gap (start, end, skipped).
    function unpackVirtualRows(vrAddressBytes, vrFlags, gapDataBytes) {
        var addrView = new DataView(vrAddressBytes.buffer, vrAddressBytes.byteOffset, vrAddressBytes.byteLength);
        var gapView = gapDataBytes.length > 0
            ? new DataView(gapDataBytes.buffer, gapDataBytes.byteOffset, gapDataBytes.byteLength)
            : null;
        var count = vrFlags.length;
        var virtualRows = new Array(count);
        var dataRowIndices = new Array(count);
        var gapIdx = 0;
        var dataRowIndex = 0;

        for (var i = 0; i < count; i++) {
            var flag = vrFlags[i];
            var isGap = (flag & 1) === 1;
            var segmentIndex = (flag >> 1) & 0x7F;

            if (isGap) {
                virtualRows[i] = {
                    isGap: true,
                    segmentIndex: segmentIndex,
                    gapStartAddr: gapView.getUint32(gapIdx * 12, true),
                    gapEndAddr: gapView.getUint32(gapIdx * 12 + 4, true),
                    skippedBytes: gapView.getUint32(gapIdx * 12 + 8, true)
                };
                dataRowIndices[i] = -1;
                gapIdx++;
            } else {
                virtualRows[i] = {
                    isGap: false,
                    segmentIndex: segmentIndex,
                    address: addrView.getUint32(i * 4, true)
                };
                dataRowIndices[i] = dataRowIndex;
                dataRowIndex++;
            }
        }

        return { virtualRows: virtualRows, dataRowIndices: dataRowIndices };
    }

    // Binary search a layout array for the entry covering `globalRow`.
    function findLayoutEntry(layout, globalRow) {
        var lo = 0, hi = layout.length - 1;
        while (lo < hi) {
            var mid = lo + ((hi - lo + 1) >> 1);
            if (layout[mid].globalRowStart <= globalRow) lo = mid;
            else hi = mid - 1;
        }
        return layout[lo];
    }

    return {
        ROW_HEIGHT: ROW_HEIGHT,
        BYTES_PER_ROW: BYTES_PER_ROW,
        BUFFER_ROWS: BUFFER_ROWS,
        HEX: HEX,
        hexAddr8: hexAddr8,
        formatBytes: formatBytes,
        escapePrintable: escapePrintable,
        setContainerHeight: setContainerHeight,
        getClientY: getClientY,
        MINIMAP_COLORS: MINIMAP_COLORS,
        initMinimap: initMinimap,
        disposeMinimap: disposeMinimap,
        drawMinimapColors: drawMinimapColors,
        drawViewportIndicator: drawViewportIndicator,
        unpackVirtualRows: unpackVirtualRows,
        findLayoutEntry: findLayoutEntry
    };
})();
