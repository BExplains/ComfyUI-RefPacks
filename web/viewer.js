import { savedAsset, suggest, installDefaults } from "./viewer/defaults.mjs";
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { prepareRefPack } from "./viewer/prepare.mjs";

let dialog;
let toolbarButton;
const viewerIcon = new Image();
viewerIcon.src = new URL("./brand/refpacks-icon-color.svg", import.meta.url).href;
viewerIcon.addEventListener("load", () => app.graph?.setDirtyCanvas(true, true));

function brandIcon() {
  const icon = document.createElement("img");
  icon.src = viewerIcon.src;
  icon.alt = "";
  icon.width = icon.height = 22;
  icon.draggable = false;
  icon.style.flexShrink = "0";
  return icon;
}

function dialogControls(modal, bar, frame) {
  const clamp = (value, low, high) => Math.max(low, Math.min(value, high));
  function bounds(left, top, width, height) {
    const maxWidth = Math.max(1, window.innerWidth - 16);
    const maxHeight = Math.max(1, window.innerHeight - 16);
    width = clamp(width, Math.min(560, maxWidth), maxWidth);
    height = clamp(height, Math.min(320, maxHeight), maxHeight);
    Object.assign(modal.style, { width: `${width}px`, height: `${height}px`,
      left: `${clamp(left, 8, window.innerWidth - width - 8)}px`,
      top: `${clamp(top, 8, window.innerHeight - height - 8)}px` });
  }
  const width = Math.min(1500, window.innerWidth * .92);
  const height = window.innerHeight * .88;
  bounds((window.innerWidth - width) / 2, (window.innerHeight - height) / 2, width, height);
  const fit = () => {
    const rect = modal.getBoundingClientRect();
    bounds(rect.left, rect.top, rect.width, rect.height);
  };
  window.addEventListener("resize", fit);
  let gesture;
  const resize = document.createElement("button");
  resize.type = "button";
  resize.textContent = "◢";
  resize.ariaLabel = "Resize RefPack Viewer";
  resize.title = "Drag to resize, or use arrow keys";
  resize.style.cssText = "position:absolute;right:0;bottom:0;width:26px;height:26px;min-height:26px;padding:0;border:0;border-radius:8px 0 0 0;background:#253939;color:#a4f5d8;cursor:nwse-resize;touch-action:none;z-index:1";
  modal.append(resize);
  function finish() {
    gesture = undefined;
    frame.style.pointerEvents = "";
    bar.style.cursor = "grab";
  }
  for (const [control, resizing] of [[bar, false], [resize, true]]) {
    control.addEventListener("pointerdown", event => {
      if (event.button !== 0 || (!resizing && event.target.closest("button,select,input"))) return;
      event.preventDefault();
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, rect: modal.getBoundingClientRect(), resizing };
      control.setPointerCapture(event.pointerId);
      frame.style.pointerEvents = "none";
      if (!resizing) bar.style.cursor = "grabbing";
    });
    control.addEventListener("pointermove", event => {
      if (!gesture || gesture.id !== event.pointerId) return;
      const { rect, x, y, resizing } = gesture;
      const dx = event.clientX - x, dy = event.clientY - y;
      if (resizing) bounds(rect.left, rect.top,
        Math.min(rect.width + dx, window.innerWidth - rect.left - 8),
        Math.min(rect.height + dy, window.innerHeight - rect.top - 8));
      else bounds(rect.left + dx, rect.top + dy, rect.width, rect.height);
    });
    control.addEventListener("pointerup", finish);
    control.addEventListener("pointercancel", finish);
    control.addEventListener("lostpointercapture", finish);
  }
  resize.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const rect = modal.getBoundingClientRect(), step = event.shiftKey ? 40 : 10;
    bounds(rect.left, rect.top,
      Math.min(rect.width + (event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0), window.innerWidth - rect.left - 8),
      Math.min(rect.height + (event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0), window.innerHeight - rect.top - 8));
  });
  const outside = event => {
    const rect = modal.getBoundingClientRect();
    return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
  };
  let outsideDown = false;
  modal.addEventListener("pointerdown", event => { outsideDown = event.target === modal && outside(event); });
  modal.addEventListener("click", event => {
    if (outsideDown && event.target === modal && outside(event)) modal.close();
    outsideDown = false;
  });
  return () => { finish(); window.removeEventListener("resize", fit); };
}

function nodeSnapshots(node) {
  return node._refpacksViewer ?? app.nodeOutputs?.[node.id]?.refpacks_viewer ?? [];
}

function chainRecipe(node, kind = "bundle", ancestors = new Set()) {
  if (!node || ancestors.has(node)) throw new Error("The reference chain is disconnected or contains a cycle.");
  const path = new Set(ancestors).add(node);
  const input = name => {
    const slot = node.inputs?.find(slot => slot.name === name);
    const link = slot?.link == null ? null : node.graph?.links?.[slot.link];
    return link ? node.graph.getNodeById(link.origin_id) : null;
  };
  const widget = (name, fallback) => {
    if (input(name)) throw new Error(`Execute ${node.title} first: ${name} is supplied by another node.`);
    return node.widgets?.find(widget => widget.name === name)?.value ?? fallback;
  };
  const type = node.comfyClass;
  if (type === "Reroute") return chainRecipe(input(node.inputs?.[0]?.name), kind, path);
  if (["BExplainsLoadRefPack", "BExplainsLoadRefPacksReferences"].includes(type)) {
    if (type === "BExplainsLoadRefPack" && !widget("enabled", true)) return { op: "empty" };
    return { op: "file", kind: type === "BExplainsLoadRefPack" ? "asset" : "bundle", filename: widget("filename", "") };
  }
  if (type === "BExplainsAddRefPack") {
    const previous = input("references");
    return { op: "add", pack: chainRecipe(input("refpack"), "asset", path),
      references: previous ? chainRecipe(previous, "bundle", path) : null,
      role: widget("role", "subject"), alias: widget("alias", "") };
  }
  if (type === "BExplainsMergeRefPackBundles") {
    const slots = (node.inputs ?? []).filter(slot => /^bundle_\d+$/.test(slot.name) && slot.link != null)
      .sort((a, b) => Number(a.name.slice(7)) - Number(b.name.slice(7)));
    return { op: "merge", bundles: slots.map(slot => chainRecipe(input(slot.name), "bundle", path)) };
  }
  const item = nodeSnapshots(node).find(item => item.direction !== "Input" && (!item.kind || item.kind === kind));
  if (item) return { op: "snapshot", token: item.token };
  const error = new Error(`Prepare ${node.title} first so its unsaved RefPack is available.`);
  if (node._refpacksCanPrepare) error.prepareNode = node;
  throw error;
}

function addToolbarLauncher() {
  const anchor = app.menu?.settingsGroup?.element;
  if (!anchor) return;
  if (!toolbarButton) {
    toolbarButton = document.createElement("button");
    toolbarButton.type = "button";
    toolbarButton.className = "comfyui-button comfyui-menu-mobile-collapse";
    const icon = document.createElement("span");
    const iconUrl = new URL("./brand/refpacks-icon-white.svg", import.meta.url).href;
    icon.ariaHidden = "true";
    icon.style.cssText = "display:block;width:24px;height:24px;background:currentColor";
    icon.style.mask = icon.style.webkitMask = `url("${iconUrl}") center / contain no-repeat`;
    toolbarButton.append(icon);
    toolbarButton.title = "RefPacks";
    toolbarButton.ariaLabel = "RefPacks menu";
    toolbarButton.ariaHasPopup = "menu";
    toolbarButton.ariaExpanded = "false";
    toolbarButton.style.marginRight = "8px";
    toolbarButton.style.display = "inline-flex";
    toolbarButton.style.alignItems = "center";
    toolbarButton.style.justifyContent = "center";
    toolbarButton.style.minWidth = "40px";
    const menu = document.createElement("div");
    menu.id = "refpacks-toolbar-menu";
    menu.popover = "auto";
    menu.role = "menu";
    menu.ariaLabel = "RefPacks";
    menu.style.cssText = "position:fixed;margin:0;min-width:180px;padding:4px;border:1px solid var(--border-color,#444);border-radius:6px;background:var(--comfy-menu-bg,#202020);color:var(--fg-color,#eee);box-shadow:0 6px 20px #0005";
    toolbarButton.ariaControls = menu.id;
    const viewer = document.createElement("button");
    viewer.type = "button";
    viewer.role = "menuitem";
    viewer.textContent = "Viewer";
    viewer.className = "comfyui-button";
    viewer.style.cssText = "display:block;width:100%;text-align:left;padding:8px 12px;border:0;border-radius:3px";
    viewer.onclick = () => { menu.hidePopover(); showViewer(); };
    menu.append(viewer);
    menu.addEventListener("toggle", event => { toolbarButton.ariaExpanded = String(event.newState === "open"); });
    toolbarButton.onclick = () => {
      if (menu.matches(":popover-open")) { menu.hidePopover(); return; }
      if (!menu.isConnected) document.body.append(menu);
      const rect = toolbarButton.getBoundingClientRect();
      menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 196))}px`;
      menu.style.top = `${rect.bottom + 4}px`;
      menu.showPopover();
      viewer.focus();
    };
    toolbarButton.addEventListener("keydown", event => {
      if (event.key === "ArrowDown") { event.preventDefault(); if (!menu.matches(":popover-open")) toolbarButton.onclick(); else viewer.focus(); }
    });
  }
  anchor.before(toolbarButton);
}

function showViewer(node, file, prepare = false) {
  dialog?.close();
  const modal = document.createElement("dialog");
  dialog = modal;
  modal.ariaLabel = "RefPack Viewer";
  modal.style.cssText = "position:fixed;margin:0;padding:0;box-sizing:border-box;border:1px solid #52716d;border-radius:12px;background:#0e1416;color:#f1f6f5;overflow:hidden;display:flex;flex-direction:column;max-width:none;max-height:none";
  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;align-items:center;flex-shrink:0;flex-wrap:wrap;gap:12px;padding:8px 14px;background:#151e21;cursor:grab;user-select:none;touch-action:none";
  bar.title = "Drag to move RefPack Viewer";
  const title = document.createElement("span");
  title.style.flex = "1";
  title.textContent = node ? `RefPack Viewer · ${node.title} · last executed data` : "RefPack Viewer · local files";
  const close = document.createElement("button");
  close.textContent = "Close";
  close.onclick = () => modal.close();
  bar.append(brandIcon(), title);
  const frame = document.createElement("iframe");
  frame.title = "RefPack Viewer";
  frame.style.cssText = "display:block;width:100%;flex:1;min-height:0;border:0";
  const base = api.apiURL("/refpacks/viewer/index.html");
  const open = (query = "") => { frame.src = base + (query ? `?${query}` : ""); };
  const filename = savedAsset(node, app) ?? (node?.comfyClass === "BExplainsLoadRefPacksReferences" ? node.widgets?.find(w => w.name === "filename")?.value : null);
  const type = node?.comfyClass;
  let chainStatus;
  function preparationButton(target) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Prepare RefPack";
    button.title = "Run this encoder and its required upstream inputs. Downstream nodes are not queued.";
    button.onclick = async () => {
      button.disabled = true;
      button.textContent = "Preparing…";
      title.textContent = `RefPack Viewer · preparing ${target.title} and its required inputs…`;
      try {
        await prepareRefPack(target, app, api);
        if (modal.isConnected) showViewer(node);
      } catch (error) {
        title.textContent = `RefPack preparation failed · ${error.message}`;
        button.disabled = false;
        button.textContent = "Retry preparation";
      }
    };
    return button;
  }
  if (["BExplainsAddRefPack", "BExplainsMergeRefPackBundles"].includes(type)) {
    title.textContent = `RefPack Viewer · reference chain · ${node.title}`;
    frame.hidden = true;
    frame.style.display = "none";
    const status = document.createElement("p");
    chainStatus = status;
    status.style.cssText = "padding:24px;white-space:pre-wrap";
    status.textContent = "Reading connected RefPacks…";
    Promise.resolve().then(async () => {
      const recipe = chainRecipe(node);
      const response = await api.fetchApi("/refpacks/inspect/chain", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(recipe),
      });
      if (response.status === 404 || response.status === 405) {
        throw new Error("Restart ComfyUI to load the RefPack Viewer chain service, then refresh this page. Saved-file chains can be viewed without running the workflow.");
      }
      if (!response.ok) throw new Error(await response.text());
      const chain = await response.json();
      if (!modal.isConnected) return;
      const query = new URLSearchParams({ token: chain.token, context: "chain" });
      if (type === "BExplainsAddRefPack" && recipe.pack.op !== "empty") query.set("added", chain.groups);
      open(query);
      status.remove();
      frame.hidden = false;
      frame.style.display = "block";
    }).catch(error => {
      status.textContent = `Reference chain unavailable\n\n${error.message}`;
      if (error.prepareNode) status.append(preparationButton(error.prepareNode));
    });
  } else if (["BExplainsSaveRefPack", "BExplainsLoadRefPack", "BExplainsLoadRefPacksReferences"].includes(type) && typeof filename === "string" && filename) {
    title.textContent = `RefPack Viewer · ${filename}`;
    open(new URLSearchParams({ kind: type === "BExplainsLoadRefPacksReferences" ? "bundle" : "asset", filename }));
    const edited = event => {
      const data = event.data;
      if (event.origin !== location.origin || event.source !== frame.contentWindow ||
          data?.type !== "refpacks-default" || data.filename !== filename ||
          savedAsset(node, app) !== filename || !["alias", "role"].includes(data.field)) return;
      suggest(node, app, api, null, { [data.field]: data.value });
    };
    window.addEventListener("message", edited);
    modal.addEventListener("close", () => window.removeEventListener("message", edited), {once: true});
  } else if (node && nodeSnapshots(node).length) {
    const select = document.createElement("select");
    for (const item of nodeSnapshots(node)) {
      const option = document.createElement("option");
      option.value = item.token;
      option.textContent = item.label;
      select.append(option);
    }
    select.onchange = () => open(new URLSearchParams({ token: select.value }));
    bar.append(select);
    open(new URLSearchParams({ token: select.value }));
  } else {
    if (node) title.textContent = `RefPack Viewer · prepare ${node.title} first, or drop a file below`;
    open();
  }
  const prepareButton = node?._refpacksCanPrepare ? preparationButton(node) : null;
  if (prepareButton) bar.append(prepareButton);
  bar.append(close);
  modal.append(bar);
  if (chainStatus) modal.append(chainStatus);
  modal.append(frame);
  const cleanup = dialogControls(modal, bar, frame);
  modal.addEventListener("close", () => { cleanup(); modal.remove(); }, { once: true });
  // Escape must also work while focus is inside the embedded viewer.
  frame.addEventListener("load", () => {
    frame.contentDocument.addEventListener("keydown", event => {
      if (event.key === "Escape") modal.close();
    });
    if (file) frame.contentWindow.postMessage({ type: "refpacks-open-file", file }, location.origin);
  });
  document.body.append(modal);
  modal.showModal();
  if (prepare && prepareButton) prepareButton.onclick();
}

app.registerExtension({
  name: "BExplains.RefPacks.Viewer",
  commands: [{ id: "BExplains.RefPacks.OpenViewer", label: "Open RefPack Viewer", function: () => showViewer() }],
  menuCommands: [{ path: ["BExplains"], commands: ["BExplains.RefPacks.OpenViewer"] }],
  setup() {
    addToolbarLauncher();
    document.addEventListener("dragover", event => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    });
    document.addEventListener("drop", event => {
      const files = [...(event.dataTransfer?.files ?? [])];
      if (files.length !== 1 || !files[0].name.toLowerCase().endsWith(".safetensors")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      showViewer(undefined, files[0]);
    }, true);
  },
  beforeRegisterNodeDef(nodeType, data) {
    if (!data.input?.hidden?.refpacks_viewer_id) return;
    installDefaults(nodeType.prototype, data.name, app, api);
    nodeType.prototype._refpacksCanPrepare = Boolean(data.output?.includes("BEXPLAINS_REFPACK") &&
      !data.output_node && data.name !== "BExplainsLoadRefPack");
    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function() {
      const result = created?.apply(this, arguments);
      if (this.addTitleButton) {
        const button = this.addTitleButton({ name: "refpacks_viewer", text: "ⓘ", fontSize: 18, xOffset: -4 });
        const draw = button.draw;
        button.getWidth = () => 24;
        button.draw = function(ctx, x, y) {
          const ready = viewerIcon.complete && viewerIcon.naturalWidth > 0;
          ctx.save();
          if (ready) ctx.globalAlpha = 0;
          draw.call(this, ctx, x, y);
          ctx.restore();
          if (ready && this.visible) ctx.drawImage(viewerIcon, x + this.xOffset + 2, y + this.yOffset + (this.height - 20) / 2, 20, 20);
        };
        this._refpacksTitleButton = true;
      }
      return result;
    };
    const titleClick = nodeType.prototype.onTitleButtonClick;
    nodeType.prototype.onTitleButtonClick = function(button) {
      if (button.name === "refpacks_viewer") return showViewer(this);
      return titleClick?.apply(this, arguments);
    };
    const draw = nodeType.prototype.onDrawForeground;
    nodeType.prototype.onDrawForeground = function(ctx) {
      draw?.apply(this, arguments);
      if (this.flags?.collapsed || this._refpacksTitleButton) return;
      ctx.save();
      if (viewerIcon.complete && viewerIcon.naturalWidth > 0) ctx.drawImage(viewerIcon, this.size[0] - 26, -24, 20, 20);
      else {
        ctx.fillStyle = "#a4f5d8";
        ctx.font = "bold 17px sans-serif";
        ctx.fillText("ⓘ", this.size[0] - 24, -8);
      }
      ctx.restore();
    };
    const mouse = nodeType.prototype.onMouseDown;
    nodeType.prototype.onMouseDown = function(event, position) {
      if (!this._refpacksTitleButton && !this.flags?.collapsed && position[1] < 0 && position[1] >= -30 && position[0] >= this.size[0] - 30 && position[0] <= this.size[0] && event.button === 0) {
        showViewer(this);
        return true;
      }
      return mouse?.apply(this, arguments);
    };
    const executed = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function(message) {
      executed?.apply(this, arguments);
      this._refpacksViewer = message.refpacks_viewer ?? [];
      this._refpacksSaved = message.refpacks_saved?.[0];
    };
    const menu = nodeType.prototype.getExtraMenuOptions;
    nodeType.prototype.getExtraMenuOptions = function(_, options) {
      const result = menu?.apply(this, arguments);
      options.push({ content: "Open RefPack Viewer…", callback: () => showViewer(this) });
      if (this._refpacksCanPrepare) options.push({ content: "Prepare RefPack", callback: () => showViewer(this, undefined, true) });
      return result;
    };
  },
});
