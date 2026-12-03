// Prevent @openuidev/react-lang from auto-mounting remote CDN devtools in dev,
// which injects React 18 `inert` warnings and intercepts capture-phase Escape keys.
(globalThis as Record<symbol, unknown>)[Symbol.for("openui.devtools.autoMount")] = true;
