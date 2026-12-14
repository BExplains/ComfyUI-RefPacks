import assert from "node:assert/strict";
import { installDefaults, suggest, savedAsset } from "../web/viewer/defaults.mjs";

const app = {};
const graph = {links: {1: {origin_id: 4}}};
const alias = {name: "alias", value: "Initial"};
const role = {name: "role", value: "item"};
const add = {comfyClass: "BExplainsAddRefPack", graph, widgets: [role, alias],
  inputs: [{name: "refpack", link: 1}], setDirtyCanvas() {}};
const source = {id: 4, comfyClass: "BExplainsLoadRefPack", graph,
  widgets: [{name: "filename", value: "a.safetensors"}], getOutputNodes: () => [add]};
graph.getNodeById = () => source;
const requests = [];
const api = {fetchApi: () => new Promise(resolve => requests.push(values => resolve({ok: true, json: () => ({values})})))};
installDefaults(add, add.comfyClass, app, api);
installDefaults(source, source.comfyClass, app, api);
app.configuringGraph = true;
add.onConnectionsChange(1, 0, true, graph.links[1]);
assert.equal(requests.length, 0);
app.configuringGraph = false;
add.onConnectionsChange(1, 0, true, graph.links[1]);
source.widgets[0].value = "b.safetensors";
source.onWidgetChanged("filename", "b.safetensors", "a.safetensors");
requests[1]({alias: "Mai", role: ""});
requests[0]({alias: "Late", role: "style"});
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual([alias.value, role.value], ["Mai", "item"]);
const pending = suggest(source, app, api);
alias.value = "Typed";
requests[2]({alias: "Ignored", role: "character"});
await pending;
assert.deepEqual([alias.value, role.value], ["Typed", "character"]);
add.inputs.push({name: "alias", link: 9});
source.comfyClass = "BExplainsSaveRefPack";
source._refpacksSaved = "actual.safetensors";
assert.equal(savedAsset(source, app), "actual.safetensors");
await suggest(source, app, api, null, {alias: "Ignored", role: "style"});
assert.deepEqual([alias.value, role.value], ["Typed", "style"]);
