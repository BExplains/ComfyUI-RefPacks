export const MAX_MEGAPIXELS = 8.0;

const pending = new WeakMap();

function rounded(value) {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function allowedMaximum(value, step) {
  const size = Number(step) > 0 ? Number(step) : 0.05;
  return Math.max(0, rounded(Math.ceil(value / size) * size));
}

export function applyMegapixelLimit(node, widget, value) {
  const max = allowedMaximum(value, widget.options?.step);
  widget.options = widget.options ?? {};
  widget.options.max = max;
  widget.max = max;
  if (widget.inputEl) widget.inputEl.max = String(max);
  if (Number(widget.value) <= max) return;
  const old = widget.value;
  widget.value = max;
  if (widget.inputEl) widget.inputEl.value = String(max);
  widget.callback?.(max, node.graph?.canvas, node);
  node.onWidgetChanged?.(widget.name, max, old, widget);
  node.setDirtyCanvas?.(true, true);
  node.graph?.change?.();
}

export function installMegapixelGuard(node) {
  const widget = node.widgets?.find(item => item.name === "reference_megapixels");
  if (!widget || widget._refpacksMegapixelGuard) return widget;
  widget._refpacksMegapixelGuard = true;
  const callback = widget.callback;
  widget.callback = function (value, ...args) {
    const max = widget.options?.max;
    const number = Number(value);
    if (Number.isFinite(number) && Number.isFinite(max) && number > max) value = max;
    if (value !== undefined) {
      widget.value = value;
      if (widget.inputEl) widget.inputEl.value = String(value);
    }
    return callback?.apply(this, [value, ...args]);
  };
  widget.inputEl?.addEventListener?.("change", () => {
    const max = widget.options?.max;
    const number = Number(widget.inputEl.value);
    if (Number.isFinite(number) && Number.isFinite(max) && number > max)
      applyMegapixelLimit(node, widget, max);
  });
  return widget;
}

export async function limitForFile(filename, api) {
  if (typeof filename !== "string" || !filename) return MAX_MEGAPIXELS;
  const response = await api.fetchApi(
    "/refpacks/inspect/megapixels?" + new URLSearchParams({ filename }));
  if (!response.ok) throw new Error(await response.text());
  const data = await response.json();
  if (!Number.isFinite(data.megapixels) || data.megapixels <= 0)
    throw new Error("Invalid reference resolution limit.");
  return data.megapixels;
}

export async function refreshMegapixelLimit(node, api) {
  const filename = node.widgets?.find(item => item.name === "filename");
  const widget = installMegapixelGuard(node);
  if (!filename || !widget) return;
  const selected = filename.value;
  const ticket = {};
  pending.set(node, ticket);
  let max = MAX_MEGAPIXELS;
  if (typeof selected === "string" && selected) {
    try {
      max = await limitForFile(selected, api);
    } catch {
      return;
    }
  }
  if (pending.get(node) !== ticket || filename.value !== selected) return;
  applyMegapixelLimit(node, widget, max);
}

export function installMegapixelLimit(proto, type, api) {
  if (type !== "BExplainsLoadRefPack") return;
  for (const hook of ["onNodeCreated", "onConfigure"]) {
    const original = proto[hook];
    proto[hook] = function (...args) {
      const result = original?.apply(this, args);
      queueMicrotask(() => refreshMegapixelLimit(this, api));
      return result;
    };
  }
  const changed = proto.onWidgetChanged;
  proto.onWidgetChanged = function (name, ...args) {
    const result = changed?.apply(this, arguments);
    if (name === "filename") queueMicrotask(() => refreshMegapixelLimit(this, api));
    return result;
  };
}
