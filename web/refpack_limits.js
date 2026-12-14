import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { installMegapixelLimit } from "./viewer/limits.mjs";

app.registerExtension({
  name: "BExplains.RefPacks.MegapixelLimits",
  beforeRegisterNodeDef(nodeType, nodeData) {
    installMegapixelLimit(nodeType.prototype, nodeData.name, api);
  },
});
