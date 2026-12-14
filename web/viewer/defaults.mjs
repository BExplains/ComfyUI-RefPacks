// Suggestions are applied only at an editing event, never during execution.
export function savedAsset(node, app) {
  if (node?.comfyClass === "BExplainsSaveRefPack")
    return node._refpacksSaved ?? app.nodeOutputs?.[node.id]?.refpacks_saved?.[0];
  if (node?.comfyClass !== "BExplainsLoadRefPack") return;
  if (node.inputs?.some(i => i.name === "filename" && i.link != null)) return;
  return node.widgets?.find(w => w.name === "filename")?.value;
}

const pending = new WeakMap();

export async function suggest(source, app, api, only, change) {
  const filename = savedAsset(source, app);
  if (!filename || app.configuringGraph) return;
  const targets = [];
  const graph = source.graph;
  for (const node of source.getOutputNodes?.(0) ?? []) {
    if (node.comfyClass !== "BExplainsAddRefPack" || (only && node !== only)) continue;
    const input = node.inputs.find(i => i.name === "refpack");
    if (!input || graph.links[input.link]?.origin_id !== source.id) continue;
    const ticket = {link: input.link, node, widgets: new Map(node.widgets.map(w => [w, w.value]))};
    pending.set(node, ticket);
    targets.push(ticket);
  }
  if (!targets.length) return;
  try {
    let values = change;
    if (!values) {
      const response = await api.fetchApi("/refpacks/inspect/defaults?" + new URLSearchParams({filename}));
      if (!response.ok) throw new Error(await response.text());
      values = (await response.json()).values;
    }
    for (const ticket of targets) {
      const {node, link, widgets} = ticket;
      if (pending.get(node) !== ticket || node.graph !== graph || app.configuringGraph ||
          graph.links[link]?.origin_id !== source.id || savedAsset(source, app) !== filename ||
          !node.inputs.some(i => i.name === "refpack" && i.link === link)) continue;
      for (const [widget, before] of widgets) {
        const name = widget.name;
        if (!["role", "alias"].includes(name) || !values[name] || widget.value !== before ||
            node.inputs.some(i => i.name === name && i.link != null)) continue;
        widget.value = values[name];
        widget.callback?.(widget.value, app.canvas, node);
        node.onWidgetChanged?.(name, widget.value, before, widget);
        node.setDirtyCanvas(true, true);
        graph.change?.();
      }
    }
  } catch (error) {
    console.warn("Could not read RefPack defaults", error);
  }
}

export function installDefaults(proto, type, app, api) {
  if (type === "BExplainsLoadRefPack") {
    const previous = proto.onWidgetChanged;
    proto.onWidgetChanged = function(name, value, old, ...args) {
      const result = previous?.call(this, name, value, old, ...args);
      if (name === "filename" && value !== old && !app.configuringGraph) suggest(this, app, api);
      return result;
    };
  }
  if (type === "BExplainsAddRefPack") {
    const previous = proto.onConnectionsChange;
    proto.onConnectionsChange = function(side, index, connected, link, ...args) {
      const result = previous?.call(this, side, index, connected, link, ...args);
      if (side === 1 && connected && link && !app.configuringGraph && this.inputs[index]?.name === "refpack") {
        const source = this.graph.getNodeById(link.origin_id);
        if (source) suggest(source, app, api, this);
      }
      return result;
    };
  }
}
