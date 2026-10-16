// Minimap — canvas-based memory overview with click-to-navigate and viewport indicator.
// Uses the same layout as HexViewer (which expands small gaps into empty rows),
// so the minimap and hex viewer share the same coordinate space.
(function () {
    var C = window.hexFlexCommon;

    // Color code for each pixel row: 0=empty, 1=data, 2=erased, 3=gap.
    function computePixelColors(state) {
        var height = state.canvas.height;
        if (height <= 0 || !state.layout || state.layout.length === 0) return null;

        var colors = new Uint8Array(height);
        var totalRows = state.totalRowCount;
        var rowsPerPixel = totalRows / height;

        for (var y = 0; y < height; y++) {
            var startRow = Math.floor(y * rowsPerPixel);
            var endRow = Math.max(startRow + 1, Math.floor((y + 1) * rowsPerPixel));

            var hasData = false, hasErased = false, hasGap = false;

            for (var row = startRow; row < endRow && row < totalRows; row++) {
                var le = C.findLayoutEntry(state.layout, row);
                if (!le) continue;

                if (le.isGap) { hasGap = true; continue; }
                if (le.isEmpty) continue;

                var segIdx = le.segmentIndex;
                if (segIdx < 0 || segIdx >= state.segments.length) continue;

                var offsetInSeg = (row - le.globalRowStart) * C.BYTES_PER_ROW;
                var data = state.segments[segIdx];
                var valid = state.segValidity[segIdx];

                var rowHasData = false, rowHasErased = false;
                for (var j = 0; j < C.BYTES_PER_ROW; j++) {
                    var idx = offsetInSeg + j;
                    if (idx >= 0 && idx < data.length && valid[idx]) {
                        if (data[idx] === 0xFF) {
                            rowHasErased = true;
                        } else {
                            rowHasData = true;
                            break;
                        }
                    }
                }

                if (rowHasData) hasData = true;
                else if (rowHasErased) hasErased = true;
            }

            if (hasData) colors[y] = 1;
            else if (hasErased) colors[y] = 2;
            else if (hasGap) colors[y] = 3;
        }

        return colors;
    }

    function drawMinimap(state) {
        var ctx = state.ctx;
        var canvas = state.canvas;
        if (!ctx || canvas.width <= 0 || canvas.height <= 0) return;

        var w = canvas.width;
        var h = canvas.height;
        ctx.clearRect(0, 0, w, h);

        if (!state.layout || state.layout.length === 0) return;

        if (!state.pixelColors || state.pixelColors.length !== h) {
            state.pixelColors = computePixelColors(state);
        }
        if (!state.pixelColors) return;

        var mc = C.MINIMAP_COLORS;
        var colorMap = [mc.EMPTY, mc.DATA, mc.ERASED, mc.GAP];
        C.drawMinimapColors(ctx, w, h, state.pixelColors, colorMap);
        C.drawViewportIndicator(ctx, state, w, h);
    }

    window.hexFlexMinimap = {
        _instances: new Map(),

        init: function (canvasId, scrollContainerId) {
            var canvas = document.getElementById(canvasId);
            var scrollContainer = document.getElementById(scrollContainerId);
            if (!canvas || !scrollContainer) return;

            var state = C.initMinimap(canvas, scrollContainer, drawMinimap);
            state.layout = null;
            state.segments = null;
            state.segValidity = null;
            this._instances.set(canvasId, state);
        },

        setData: function (canvasId, layoutJson, segmentDataArrays, segmentValidityArrays) {
            var state = this._instances.get(canvasId);
            if (!state) return;

            var layout = JSON.parse(layoutJson);
            state.layout = layout.entries;
            state.totalRowCount = layout.totalRowCount;
            state.segments = segmentDataArrays;
            state.segValidity = segmentValidityArrays;
            state.pixelColors = null;
            drawMinimap(state);
        },

        dispose: function (canvasId) {
            var state = this._instances.get(canvasId);
            if (!state) return;
            C.disposeMinimap(state);
            this._instances.delete(canvasId);
        }
    };
})();
