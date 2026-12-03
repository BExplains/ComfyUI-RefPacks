import { app } from "../../scripts/app.js";

const labels = {
  use_only_referenced: "Use Only Referenced Packs",
  reference_megapixels: "Reference Megapixels",
  reference_map_and_prompt: "Reference Map and Prompt",
  original_images_or_frames: "Original Images or Frames",
  refpack: "RefPack",
  refpacks_result: "Result",
  images: "Images",
  filename: "File Name",
  fps: "FPS",
  vae: "VAE",
  audio_vae: "Audio VAE",
  clip: "CLIP",
};

function readable(name) {
  if (labels[name]) return labels[name];
  return String(name)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .replace(/\b\w/g, c => c.toUpperCase());
}

function applyLabels(node, nodeId) {
  for (const item of [...(node.inputs ?? []), ...(node.outputs ?? []), ...(node.widgets ?? [])]) {
    const label = nodeId === "BExplainsH3EncodeImages" && item.name === "images"
      ? "Image" : readable(item.name);
    item.label = label;
    // Multiline STRING widgets display their placeholder instead of a label.
    if (item.inputEl) item.inputEl.placeholder = label;
  }
  node.setDirtyCanvas?.(true, true);
}

app.registerExtension({
  name: "BExplains.RefPacks.DisplayLabels",
  beforeRegisterNodeDef(nodeType, nodeData) {
    if (!nodeData.category?.startsWith("BExplains/RefPacks")) return;
    for (const hook of ["onNodeCreated", "onConfigure", "onConnectionsChange", "onExecuted", "addInput", "addOutput"]) {
      const original = nodeType.prototype[hook];
      nodeType.prototype[hook] = function (...args) {
        const result = original?.apply(this, args);
        if (!this._refpackLabelsPending) {
          this._refpackLabelsPending = true;
          queueMicrotask(() => {
            this._refpackLabelsPending = false;
            applyLabels(this, nodeData.name);
          });
        }
        return result;
      };
    }
  },
});
