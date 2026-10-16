// HexViewer — all scroll rendering happens in JS. Zero C# interop during scrolling.
// C# sends layout + byte data once on file load. JS handles the rest.
(function () {
    var C = window.hexFlexCommon;

    function getByte(state, segIndex, offsetInSeg) {
        if (segIndex < 0 || segIndex >= state.segments.length) return null;
        var data = state.segments[segIndex];
        var valid = state.segValidity[segIndex];
        if (offsetInSeg < 0 || offsetInSeg >= data.length) return null;
        if (!valid[offsetInSeg]) return null;
        return data[offsetInSeg];
    }

    function renderVisible(state) {
        if (!state.layout || state.layout.length === 0) return;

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

        for (var globalRow = firstRow; globalRow <= lastRow; globalRow++) {
            var le = C.findLayoutEntry(state.layout, globalRow);
            var y = globalRow * rowH;

            if (le.isGap) {
                html += '<div class="hex-row hex-row-gap" style="transform:translateY(' + y +
                    'px)" data-testid="gap-row" title="Skipped addresses from 0x' +
                    C.hexAddr8(le.gapStartAddr) + ' to 0x' + C.hexAddr8(le.gapEndAddr) +
                    '"><span class="hex-gap-text">\u2022\u2022\u2022 GAP: ' +
                    C.formatBytes(le.gapEndAddr - le.gapStartAddr + 1) +
                    ' SKIPPED \u2022\u2022\u2022</span></div>';
            } else if (le.isEmpty) {
                var offsetInEmpty = globalRow - le.globalRowStart;
                var rowAddr = le.segStartAddr + offsetInEmpty * bpr;
                var addrHex = C.hexAddr8(rowAddr);

                html += '<div class="hex-row" style="transform:translateY(' + y +
                    'px)" data-testid="data-row" data-address="' + addrHex + '">';
                html += '<span class="hex-addr">0x' + addrHex + '</span>';
                html += '<span class="hex-bytes">';
                for (var j = 0; j < bpr; j++) {
                    html += '<span class="hex-byte hex-byte-empty">--</span>';
                }
                html += '</span>';
                html += '<span class="hex-ascii">';
                for (var j = 0; j < bpr; j++) {
                    html += '<span class="hex-asc">.</span>';
                }
                html += '</span></div>';
            } else {
                var offsetInSeg = globalRow - le.globalRowStart;
                var rowAddr = le.segStartAddr + offsetInSeg * bpr;
                var addrHex = C.hexAddr8(rowAddr);

                html += '<div class="hex-row" style="transform:translateY(' + y +
                    'px)" data-testid="data-row" data-address="' + addrHex + '">';

                html += '<span class="hex-addr">0x' + addrHex + '</span>';

                html += '<span class="hex-bytes">';
                var segDataOffset = offsetInSeg * bpr;
                for (var j = 0; j < bpr; j++) {
                    var byteAddr = rowAddr + j;
                    var b = getByte(state, le.segmentIndex, segDataOffset + j);
                    var isHl = hlAddr === byteAddr;

                    if (b !== null) {
                        if (isHl) {
                            html += '<span class="hex-byte hex-byte-hl" data-addr="' +
                                C.hexAddr8(byteAddr) + '">' + C.HEX[b] + '</span>';
                        } else {
                            html += '<span class="hex-byte" data-addr="' +
                                C.hexAddr8(byteAddr) + '">' + C.HEX[b] + '</span>';
                        }
                    } else {
                        html += '<span class="hex-byte hex-byte-empty" data-addr="' +
                            C.hexAddr8(byteAddr) + '">..</span>';
                    }
                }
                html += '</span>';

                html += '<span class="hex-ascii">';
                for (var j = 0; j < bpr; j++) {
                    var byteAddr = rowAddr + j;
                    var b = getByte(state, le.segmentIndex, segDataOffset + j);
                    var isHl = hlAddr === byteAddr;
                    var isPrintable = b !== null && b >= 32 && b <= 126;

                    if (isHl) html += '<span class="hex-asc hex-byte-hl">';
                    else if (isPrintable) html += '<span class="hex-asc hex-asc-print">';
                    else html += '<span class="hex-asc">';

                    html += isPrintable ? C.escapePrintable(b) : '.';
                    html += '</span>';
                }
                html += '</span></div>';
            }
        }

        state.scrollContent.innerHTML = html;

        // Track active segment — debounce notification to avoid Blazor re-render blocking scroll
        if (state.layout.length > 1) {
            var centerRow = Math.floor((scrollTop + viewportH / 2) / rowH);
            var le = C.findLayoutEntry(state.layout, centerRow);
            var newSeg = le.segmentIndex >= 0 ? le.segmentIndex : 0;
            if (newSeg !== state.activeSegmentIndex) {
                state.activeSegmentIndex = newSeg;
                if (state._segTimer) clearTimeout(state._segTimer);
                state._segTimer = setTimeout(function () {
                    state.dotNetRef.invokeMethodAsync('OnActiveSegmentChangedFromJs', newSeg);
                }, 150);
            }
        }
    }

    window.hexFlexHexViewer = {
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
                layout: null,
                segments: null,
                segValidity: null,
                totalRowCount: 0,
                highlightAddr: -1,
                activeSegmentIndex: -1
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

        setData: function (elementId, layoutJson, segmentDataArrays, segmentValidityArrays) {
            var state = this._instances.get(elementId);
            if (!state) return;

            var layout = JSON.parse(layoutJson);
            state.layout = layout.entries;
            state.totalRowCount = layout.totalRowCount;
            state.segments = segmentDataArrays;
            state.segValidity = segmentValidityArrays;

            state.scrollContent.style.height = (layout.totalRowCount * C.ROW_HEIGHT) + 'px';

            state.container.scrollTop = 0;
            renderVisible(state);
        },

        scrollTo: function (elementId, scrollTop) {
            var state = this._instances.get(elementId);
            if (state && state.container) state.container.scrollTop = scrollTop;
        },

        goToAddress: function (elementId, address) {
            var state = this._instances.get(elementId);
            if (!state || !state.layout) return;

            var bpr = C.BYTES_PER_ROW;
            var rowAddr = Math.floor(address / bpr) * bpr;
            var targetIndex = -1;

            for (var i = 0; i < state.layout.length; i++) {
                var le = state.layout[i];
                if (le.isGap) {
                    if (address >= le.gapStartAddr && address <= le.gapEndAddr) {
                        targetIndex = le.globalRowStart;
                        break;
                    }
                } else {
                    var segEnd = le.segStartAddr + (le.rowCount - 1) * bpr;
                    if (rowAddr >= le.segStartAddr && rowAddr <= segEnd) {
                        var offset = Math.floor((rowAddr - le.segStartAddr) / bpr);
                        targetIndex = le.globalRowStart + offset;
                        break;
                    }
                }
            }

            if (targetIndex >= 0) {
                state.highlightAddr = address;
                state.container.scrollTop = targetIndex * C.ROW_HEIGHT;
                renderVisible(state);

                if (state._hlTimer) clearTimeout(state._hlTimer);
                state._hlTimer = setTimeout(function () {
                    state.highlightAddr = -1;
                    renderVisible(state);
                }, 2000);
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
