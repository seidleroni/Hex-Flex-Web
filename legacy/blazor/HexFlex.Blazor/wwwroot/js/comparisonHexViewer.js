// ComparisonHexViewer — diff-colored hex view with virtual scrolling.
// Same architecture as hexViewer.js: C# sends layout + diff data once, JS renders during scroll.
(function () {
    var C = window.hexFlexCommon;

    var DIFF_UNCHANGED = 0;
    var DIFF_MODIFIED = 1;
    var DIFF_ADDED = 2;
    var DIFF_REMOVED = 3;

    // Background color CSS per diff type (indexed by DiffType).
    var DIFF_BG = {
        1: 'rgba(250,204,21,0.3)',  // modified - yellow
        2: 'rgba(74,222,128,0.3)',  // added - green
        3: 'rgba(248,113,113,0.3)'  // removed - red
    };

    function diffTextClass(diffType) {
        switch (diffType) {
            case DIFF_MODIFIED: return 'diff-text-modified';
            case DIFF_ADDED: return 'diff-text-added';
            case DIFF_REMOVED: return 'diff-text-removed';
            default: return '';
        }
    }

    function renderVisible(state) {
        if (!state.virtualRows || state.virtualRows.length === 0) return;

        var container = state.container;
        var scrollTop = container.scrollTop;
        var viewportH = container.clientHeight;
        var rowH = C.ROW_HEIGHT;
        var bufferRows = C.BUFFER_ROWS;
        var bpr = C.BYTES_PER_ROW;

        var firstRow = Math.max(0, Math.floor(scrollTop / rowH) - bufferRows);
        var lastRow = Math.min(state.totalRowCount - 1,
            firstRow + Math.ceil(viewportH / rowH) + 2 * bufferRows);
        if (lastRow - firstRow > 200) lastRow = firstRow + 200;

        var hlAddr = state.highlightAddr;
        var html = '';

        for (var row = firstRow; row <= lastRow; row++) {
            var vr = state.virtualRows[row];
            var y = row * rowH;

            if (vr.isGap) {
                html += '<div class="hex-row hex-row-gap" style="transform:translateY(' + y +
                    'px)" data-testid="gap-row" title="Skipped addresses from 0x' +
                    C.hexAddr8(vr.gapStartAddr) + ' to 0x' + C.hexAddr8(vr.gapEndAddr) +
                    '"><span class="hex-gap-text">\u2022\u2022\u2022 GAP: ' +
                    C.formatBytes(vr.skippedBytes) +
                    ' SKIPPED \u2022\u2022\u2022</span></div>';
                continue;
            }

            var dataIdx = state.dataRowIndices[row];
            if (dataIdx < 0) continue;

            var rowAddr = vr.address;
            var addrHex = C.hexAddr8(rowAddr);
            var baseOffset = dataIdx * bpr;

            html += '<div class="hex-row" style="transform:translateY(' + y +
                'px)" data-testid="data-row" data-address="' + addrHex + '">';

            html += '<span class="hex-addr">0x' + addrHex + '</span>';

            html += '<span class="hex-bytes">';
            for (var j = 0; j < bpr; j++) {
                var idx = baseOffset + j;
                var hasData = state.validity[idx];
                var byteAddr = rowAddr + j;
                var isHl = hlAddr === byteAddr;
                var dt = state.diffTypes[idx];

                if (hasData) {
                    var byteVal = (dt === DIFF_REMOVED) ? state.bytesA[idx] : state.bytesB[idx];

                    var bgStyle = (dt > 0 && DIFF_BG[dt]) ? ' style="background:' + DIFF_BG[dt] + '"' : '';
                    var cls = 'hex-byte';
                    if (isHl) {
                        cls += ' hex-byte-hl';
                    } else {
                        var tc = diffTextClass(dt);
                        if (tc) cls += ' ' + tc;
                    }

                    html += '<span class="' + cls + '"' + bgStyle + ' data-addr="' +
                        C.hexAddr8(byteAddr) + '">' + C.HEX[byteVal] + '</span>';
                } else {
                    html += '<span class="hex-byte hex-byte-empty" data-addr="' +
                        C.hexAddr8(byteAddr) + '">--</span>';
                }
            }
            html += '</span>';

            html += '<span class="hex-ascii">';
            for (var j = 0; j < bpr; j++) {
                var idx = baseOffset + j;
                var hasData = state.validity[idx];
                var byteAddr = rowAddr + j;
                var isHl = hlAddr === byteAddr;
                var dt = state.diffTypes[idx];

                if (hasData) {
                    var byteVal = (dt === DIFF_REMOVED) ? state.bytesA[idx] : state.bytesB[idx];
                    var isPrintable = byteVal >= 32 && byteVal <= 126;
                    var bgStyle = (dt > 0 && DIFF_BG[dt]) ? ' style="background:' + DIFF_BG[dt] + '"' : '';

                    var cls = 'hex-asc';
                    if (isHl) {
                        cls += ' hex-byte-hl';
                    } else if (dt === DIFF_MODIFIED) {
                        cls += ' diff-text-modified';
                    } else if (dt === DIFF_ADDED) {
                        cls += isPrintable ? ' diff-text-added' : '';
                    } else if (dt === DIFF_REMOVED) {
                        cls += ' diff-text-removed';
                    } else if (isPrintable) {
                        cls += ' hex-asc-print';
                    }

                    var ch = isPrintable ? C.escapePrintable(byteVal) : '.';
                    html += '<span class="' + cls + '"' + bgStyle + '>' + ch + '</span>';
                } else {
                    html += '<span class="hex-asc">.</span>';
                }
            }
            html += '</span></div>';
        }

        state.scrollContent.innerHTML = html;

        // Track active segment
        if (state.virtualRows.length > 1) {
            var centerRow = Math.floor((scrollTop + viewportH / 2) / rowH);
            if (centerRow >= 0 && centerRow < state.virtualRows.length) {
                var vr = state.virtualRows[centerRow];
                var newSeg = vr.segmentIndex >= 0 ? vr.segmentIndex : 0;
                if (newSeg !== state.activeSegmentIndex) {
                    state.activeSegmentIndex = newSeg;
                    if (state._segTimer) clearTimeout(state._segTimer);
                    state._segTimer = setTimeout(function () {
                        state.dotNetRef.invokeMethodAsync('OnActiveSegmentChangedFromJs', newSeg);
                    }, 150);
                }
            }
        }

        // Report viewport-top address for region-nav disabled-state tracking.
        var topRow = Math.floor(scrollTop / rowH);
        var topAddr = viewportTopAddress(state, topRow);
        if (topAddr !== state.lastReportedTopAddr) {
            state.lastReportedTopAddr = topAddr;
            if (state._topTimer) clearTimeout(state._topTimer);
            state._topTimer = setTimeout(function () {
                state.dotNetRef.invokeMethodAsync('OnViewportTopChangedFromJs', topAddr);
            }, 150);
        }
    }

    // Returns the virtual-row address at (or nearest data row after) the given
    // row index. Skips gap rows so callers always get a real data address.
    function viewportTopAddress(state, topRow) {
        if (!state.virtualRows || state.virtualRows.length === 0) return -1;
        var idx = Math.max(0, Math.min(topRow, state.virtualRows.length - 1));
        for (var i = idx; i < state.virtualRows.length; i++) {
            var vr = state.virtualRows[i];
            if (!vr.isGap) return vr.address;
        }
        // No data row at or below — fall back to the nearest above.
        for (var i = idx - 1; i >= 0; i--) {
            var vr = state.virtualRows[i];
            if (!vr.isGap) return vr.address;
        }
        return -1;
    }

    window.hexFlexComparisonHexViewer = {
        _instances: new Map(),

        init: function (elementId, dotNetRef) {
            var container = document.getElementById(elementId);
            if (!container) return;

            var scrollContent = container.querySelector('.hex-viewer-scroll-content');

            setTimeout(function () { C.setContainerHeight(container); }, 50);

            var state = {
                container: container,
                scrollContent: scrollContent,
                dotNetRef: dotNetRef,
                rafPending: false,
                virtualRows: null,
                totalRowCount: 0,
                diffTypes: null,
                bytesB: null,
                bytesA: null,
                validity: null,
                dataRowIndices: null,
                highlightAddr: -1,
                activeSegmentIndex: -1,
                lastReportedTopAddr: -1
            };

            function onScroll() {
                if (!state.rafPending) {
                    state.rafPending = true;
                    requestAnimationFrame(function () {
                        state.rafPending = false;
                        renderVisible(state);
                    });
                }
            }

            container.addEventListener('scroll', onScroll, { passive: true });
            state.scrollHandler = onScroll;

            function onWindowResize() {
                C.setContainerHeight(container);
                renderVisible(state);
            }
            window.addEventListener('resize', onWindowResize);
            state.windowResizeHandler = onWindowResize;

            this._instances.set(elementId, state);

            requestAnimationFrame(function () {
                C.setContainerHeight(container);
                renderVisible(state);
            });
        },

        setData: function (elementId, vrAddressBytes, vrFlags, gapDataBytes, diffTypes, bytesB, bytesA, validity) {
            var state = this._instances.get(elementId);
            if (!state) return;

            var unpacked = C.unpackVirtualRows(vrAddressBytes, vrFlags, gapDataBytes);
            state.virtualRows = unpacked.virtualRows;
            state.dataRowIndices = unpacked.dataRowIndices;
            state.totalRowCount = vrFlags.length;
            state.diffTypes = diffTypes;
            state.bytesB = bytesB;
            state.bytesA = bytesA;
            state.validity = validity;

            state.scrollContent.style.height = (state.totalRowCount * C.ROW_HEIGHT) + 'px';

            state.container.scrollTop = 0;
            state.highlightAddr = -1;
            state.lastReportedTopAddr = -1;
            renderVisible(state);
        },

        getViewportTopAddress: function (elementId) {
            var state = this._instances.get(elementId);
            if (!state || !state.virtualRows) return -1;
            var topRow = Math.floor(state.container.scrollTop / C.ROW_HEIGHT);
            return viewportTopAddress(state, topRow);
        },

        scrollTo: function (elementId, scrollTop) {
            var state = this._instances.get(elementId);
            if (state && state.container) state.container.scrollTop = scrollTop;
        },

        goToAddress: function (elementId, address, persistent) {
            var state = this._instances.get(elementId);
            if (!state || !state.virtualRows) return;

            var bpr = C.BYTES_PER_ROW;
            var rowAddr = Math.floor(address / bpr) * bpr;
            var targetIndex = -1;

            for (var i = 0; i < state.virtualRows.length; i++) {
                var vr = state.virtualRows[i];
                if (!vr.isGap && vr.address === rowAddr) {
                    targetIndex = i;
                    break;
                }
            }

            if (targetIndex >= 0) {
                state.highlightAddr = address;
                state.container.scrollTop = targetIndex * C.ROW_HEIGHT;
                renderVisible(state);

                if (state._hlTimer) {
                    clearTimeout(state._hlTimer);
                    state._hlTimer = null;
                }
                if (!persistent) {
                    state._hlTimer = setTimeout(function () {
                        state.highlightAddr = -1;
                        renderVisible(state);
                    }, 2000);
                }
            }
        },

        dispose: function (elementId) {
            var state = this._instances.get(elementId);
            if (state) {
                state.container.removeEventListener('scroll', state.scrollHandler);
                if (state.windowResizeHandler) {
                    window.removeEventListener('resize', state.windowResizeHandler);
                }
                this._instances.delete(elementId);
            }
        }
    };
})();
