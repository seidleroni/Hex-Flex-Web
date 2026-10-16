// ComparisonMinimap — canvas minimap with diff-type coloring.
// Pixel color priority: Modified > Added > Removed > Data > Erased > Gap > Empty.
(function () {
    var C = window.hexFlexCommon;

    var DIFF_UNCHANGED = 0;
    var DIFF_MODIFIED = 1;
    var DIFF_ADDED = 2;
    var DIFF_REMOVED = 3;

    // Color codes: 0=empty, 1=data, 2=erased, 3=gap, 4=modified, 5=added, 6=removed.
    function computePixelColors(state) {
        var height = state.canvas.height;
        if (height <= 0 || !state.virtualRows || state.virtualRows.length === 0) return null;

        var colors = new Uint8Array(height);
        var totalRows = state.totalRowCount;
        var rowsPerPixel = totalRows / height;

        for (var y = 0; y < height; y++) {
            var startRow = Math.floor(y * rowsPerPixel);
            var endRow = Math.max(startRow + 1, Math.floor((y + 1) * rowsPerPixel));

            var hasModified = false, hasAdded = false, hasRemoved = false;
            var hasData = false, hasErased = false, hasGap = false;

            for (var row = startRow; row < endRow && row < totalRows; row++) {
                var vr = state.virtualRows[row];
                if (!vr) continue;

                if (vr.isGap) { hasGap = true; continue; }

                var dataIdx = state.dataRowIndices[row];
                if (dataIdx < 0) continue;

                var baseOffset = dataIdx * C.BYTES_PER_ROW;
                for (var j = 0; j < C.BYTES_PER_ROW; j++) {
                    var idx = baseOffset + j;
                    if (!state.validity[idx]) continue;

                    var dt = state.diffTypes[idx];
                    switch (dt) {
                        case DIFF_MODIFIED: hasModified = true; break;
                        case DIFF_ADDED: hasAdded = true; break;
                        case DIFF_REMOVED: hasRemoved = true; break;
                        case DIFF_UNCHANGED:
                            if (state.bytesA[idx] === 0xFF) hasErased = true;
                            else hasData = true;
                            break;
                    }
                }

                if (hasModified) break; // highest priority, stop scanning
            }

            if (hasModified) colors[y] = 4;
            else if (hasAdded) colors[y] = 5;
            else if (hasRemoved) colors[y] = 6;
            else if (hasData) colors[y] = 1;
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

        if (!state.virtualRows || state.virtualRows.length === 0) return;

        if (!state.pixelColors || state.pixelColors.length !== h) {
            state.pixelColors = computePixelColors(state);
        }
        if (!state.pixelColors) return;

        var mc = C.MINIMAP_COLORS;
        var colorMap = [mc.EMPTY, mc.DATA, mc.ERASED, mc.GAP, mc.MODIFIED, mc.ADDED, mc.REMOVED];
        C.drawMinimapColors(ctx, w, h, state.pixelColors, colorMap);
        C.drawViewportIndicator(ctx, state, w, h);
    }

    window.hexFlexComparisonMinimap = {
        _instances: new Map(),

        init: function (canvasId, scrollContainerId) {
            var canvas = document.getElementById(canvasId);
            var scrollContainer = document.getElementById(scrollContainerId);
            if (!canvas || !scrollContainer) return;

            var state = C.initMinimap(canvas, scrollContainer, drawMinimap);
            state.virtualRows = null;
            state.diffTypes = null;
            state.validity = null;
            state.bytesA = null;
            state.dataRowIndices = null;
            this._instances.set(canvasId, state);
        },

        setData: function (canvasId, vrAddressBytes, vrFlags, gapDataBytes, diffTypes, bytesA, validity) {
            var state = this._instances.get(canvasId);
            if (!state) return;

            var unpacked = C.unpackVirtualRows(vrAddressBytes, vrFlags, gapDataBytes);
            state.virtualRows = unpacked.virtualRows;
            state.dataRowIndices = unpacked.dataRowIndices;
            state.totalRowCount = vrFlags.length;
            state.diffTypes = diffTypes;
            state.bytesA = bytesA;
            state.validity = validity;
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
